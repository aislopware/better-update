# @better-update/bsdiff

First-party bsdiff patch **producer** for better-update, written in Rust and
exposed via napi-rs (N-API v3). Wraps the [`qbsdiff`](https://crates.io/crates/qbsdiff)
crate (v1.4.4) to emit classic bsdiff-4.x (`BSDIFF40`) patches: an 8-byte magic,
a 32-byte header, and three bzip2 streams (control/diff/extra) — exactly the
format expo-updates 56's vendored `bspatch.c` applies on device.

It replaces `bsdiff-node@2.5.0`, a legacy NAN/V8 addon that **segfaults under bun**
(exit 133 — JSC is not V8). N-API is ABI-stable and loads under bun.

## API

```ts
// Native binding (auto-generated index.js / index.d.ts from `napi build`):
diff(oldPath: string, newPath: string, outPath: string): Promise<void>

// Pure helper shim:
import { BSDIFF40_MAGIC, hasBsdiff40Magic } from "@better-update/bsdiff/magic";
```

`diff` runs on the runtime's worker pool: concurrent diffs overlap and the event
loop stays free. It rejects when a file cannot be read or written or no patch can
be computed, a panic inside qbsdiff included.

It has no time limit, and a rare input (a new bundle with a long run of one byte,
which a few other bytes break in the old one) keeps qbsdiff busy for minutes.
Nothing can stop the worker thread, and a process cannot exit before it is done, so
the CLI's `BsdiffService` calls `diff` in a child process that it kills after 60 s.

## Build

```bash
bun run build              # napi build --platform --release → host .node + index.js/.d.ts
bun run test               # vitest unit tests for the pure shim (NO C compiled)
bun run test:conformance   # the SHIP GATE — see below (needs build + libbz2 + C compiler)
```

The native artifacts (`*.node`, `index.js`, `index.d.ts`, `target/`) are
git-ignored and rebuilt by `napi build`.

## Cross-platform prebuilts (CI)

`bun run build` only produces the **host** binary. The six targets in
`package.json` `napi.targets` (darwin-arm64, linux x64 and arm64 in both gnu and
musl, and windows-x64: MSVC, cross-compiled from Linux) need a mac runner and
Linux cross-compilation, so they are built in CI by the `build-cli-apple` /
`build-bsdiff-linux` jobs in [`.gitlab-ci.yml`](../../.gitlab-ci.yml). Intel
macOS and Windows arm64 are intentionally not built.

The package is private: it is not published to npm. Its only consumer is the
CLI, whose `bun build --compile` step embeds the per-target `.node` (through
the auto-generated `index.js` loader) into the standalone binary — so the
`.node` files for a release are CI artifacts, never registry packages.

## Conformance gate — the bsdiff ship-gate

qbsdiff is format-_compatible_ with classic bsdiff-4.x but a **different
implementation** than the `bsdiff-node` it replaces. "Same format" is a claim;
byte-identical reconstruction is only proven by feeding a real patch through the
real on-device patcher. `conformance/` is that proof, codified as a reproducible
harness — and it is the gate that must be green before shipping the producer.

```bash
bun run build              # first: produce the host .node addon
bun run test:conformance   # == node conformance/run-conformance.mjs
```

`conformance/run-conformance.mjs` (exit 0 = PASS, non-zero = do-not-ship):

1. asserts `conformance/fixtures/bspatch.c` matches the pinned expo SDK-56
   sha256 `17982b286d43583aa850c022a87db83e63b3d256b2c7822cf58d960674581d8b`
   (the _unmodified_ on-device patcher — tampering fails the gate);
2. compiles it + the thin `wrapper.c` `main()` —
   macOS: `/usr/bin/clang -I/opt/homebrew/opt/bzip2/include -L/opt/homebrew/opt/bzip2/lib -lbz2`
   (keg-only `brew install bzip2`); Linux: `cc … -lbz2` (`apt-get install -y libbz2-dev`);
3. produces a `BSDIFF40` patch via this package's `diff`;
4. applies it with the compiled `bspatch` and asserts **SHA-256(out) == SHA-256(new)**;
5. negative control A — a bad-magic patch is rejected;
6. negative control B — applying against the wrong base diverges from `new`;
7. a diff that panics (a sparse 2 GiB base, which needs 2 GiB of memory) rejects
   its promise instead of aborting the process.

> **Test vectors are representative blobs, not a real hermesc `.hbc`** (no
> hermesc in this env). `bspatch` treats inputs as opaque bytes, so the
> format-compat proof is payload-shape-independent; see
> [`conformance/fixtures/README.md`](conformance/fixtures/README.md) for the
> caveat and how to upgrade to a production `.hbc` fixture.

### Why it is NOT in `bun run test`

The gate compiles C against libbz2. The unit run (`bun run test`) must never
compile C, so the harness is excluded in `vitest.config.ts`
(`include: ["src/**/*.test.ts"]`, `exclude: ["conformance/**", …]`) and lives in
the dedicated `test:conformance` script + the `conformance` / `conformance-macos`
CI jobs in [`.gitlab-ci.yml`](../../.gitlab-ci.yml) (Linux + macOS), which build
the addon, install libbz2, and run the gate. A non-zero exit blocks the
merge/ship.
