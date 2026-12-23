#![deny(clippy::all)]

//! First-party bsdiff patch producer for better-update.
//!
//! Wraps the `qbsdiff` crate (classic bsdiff-4.x / BSDIFF40 producer) behind a
//! minimal N-API surface. N-API is ABI-stable and loads under bun, replacing the
//! legacy NAN/V8 `bsdiff-node` addon that segfaults under bun.
//!
//! `diff` returns a promise: the work runs on the runtime's worker pool, so
//! concurrent diffs overlap and the event loop stays free for the uploads that
//! run beside them at publish time.

use std::any::Any;
use std::fs;
use std::io::Cursor;
use std::panic::catch_unwind;

use napi::bindgen_prelude::{AsyncTask, Error, Result, Status};
use napi::{Env, Task};
use napi_derive::napi;
use qbsdiff::Bsdiff;

/// Run qbsdiff over `(old, new)` and return the BSDIFF40 patch bytes.
///
/// qbsdiff does not reproduce bsdiff-4.3 byte-for-byte, but the patch *format*
/// is compatible: 8-byte `BSDIFF40` magic, 32-byte header, three bzip2 streams
/// (control/diff/extra) — exactly what expo-updates 56's bspatch.c applies.
///
/// qbsdiff panics on input it cannot index (2 GiB or more). napi calls this from an
/// `extern "C"` worker callback, where a panic that unwinds aborts the whole process, so
/// it is caught here and rejects the promise like any other failure.
fn diff_bytes(old: &[u8], new: &[u8]) -> Result<Vec<u8>> {
  let failed = |reason: &str| {
    Error::new(Status::GenericFailure, format!("bsdiff failed to compute a patch: {reason}"))
  };
  catch_unwind(|| {
    let mut patch = Vec::new();
    Bsdiff::new(old, new).compare(Cursor::new(&mut patch))?;
    Ok(patch)
  })
  .map_err(|panic| failed(panic_message(&*panic)))?
  .map_err(|cause: std::io::Error| failed(&cause.to_string()))
}

/// What `panic!` was given: a string literal, or a formatted `String`.
fn panic_message(panic: &(dyn Any + Send)) -> &str {
  panic
    .downcast_ref::<&str>()
    .copied()
    .or_else(|| panic.downcast_ref::<String>().map(String::as_str))
    .unwrap_or("the diff panicked")
}

/// One diff, run off the JS thread. The paths are owned because `compute` runs
/// after the call that queued it has returned.
pub struct DiffTask {
  old_path: String,
  new_path: String,
  out_path: String,
}

// `#[napi]` here is what types the export as `Promise<void>`; without it the
// generated declaration is `Promise<unknown>`. It also registers a `DiffTask`
// class on the addon, which has no constructor and is not in `index.d.ts`.
#[napi]
impl Task for DiffTask {
  type Output = ();
  type JsValue = ();

  fn compute(&mut self) -> Result<()> {
    let Self { old_path, new_path, out_path } = self;
    let old = fs::read(&*old_path).map_err(|cause| {
      Error::new(Status::GenericFailure, format!("failed to read old file {old_path}: {cause}"))
    })?;
    let new = fs::read(&*new_path).map_err(|cause| {
      Error::new(Status::GenericFailure, format!("failed to read new file {new_path}: {cause}"))
    })?;

    let patch = diff_bytes(&old, &new)?;

    fs::write(&*out_path, &patch).map_err(|cause| {
      Error::new(Status::GenericFailure, format!("failed to write patch {out_path}: {cause}"))
    })
  }

  fn resolve(&mut self, _env: Env, _output: ()) -> Result<()> {
    Ok(())
  }
}

/// Read `oldPath` and `newPath`, produce a BSDIFF40 patch, write it to `outPath`.
///
/// Resolves once the patch is on disk; rejects if a file cannot be read or
/// written, or no patch can be computed.
#[napi]
pub fn diff(old_path: String, new_path: String, out_path: String) -> AsyncTask<DiffTask> {
  AsyncTask::new(DiffTask { old_path, new_path, out_path })
}
