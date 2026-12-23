import { execFile } from "node:child_process";
import { open } from "node:fs/promises";
import { promisify } from "node:util";

import { BSDIFF40_MAGIC, hasBsdiff40Magic } from "@better-update/bsdiff/magic";
import { isRecord } from "@better-update/type-guards";
import { Context, Effect, Layer } from "effect";

import { BsdiffError } from "../lib/exit-codes";
import { selfCommand } from "../lib/standalone";

// bsdiff producer port. The on-device bspatch that expo-updates 56 applies is
// the classic Colin Percival bsdiff-4.x / BSDIFF40 format: an 8-byte "BSDIFF40"
// magic, a 32-byte header, and three bzip2 streams (control/diff/extra). The
// first-party @better-update/bsdiff package (a napi-rs binding around the
// qbsdiff crate) emits that same format; its output applies byte-identically
// through expo's vendored bspatch.c (proven via the conformance round-trip gate).
//
// The binding is a native addon, isolated behind this port and loaded only in
// the child process of a `diff` call (not at layer init) — callers depend only
// on the Tag, so the binding source can change without touching them. We
// migrated off the legacy NAN/V8 `bsdiff-node` addon because it segfaults under
// bun (exit 133); napi-rs N-API is ABI-stable and loads cleanly under bun.
//
// MANDATORY pre-ship gate (tracked in followups, NOT covered by unit tests):
// round-trip a real Hermes base+new pair through @better-update/bsdiff, apply
// with expo's vendored bspatch.c (or an SDK-56 device), assert
// SHA-256(output) === new hash.
//
// BSDIFF40_MAGIC + hasBsdiff40Magic are imported from @better-update/bsdiff/magic
// (the package's only hand-written source) so this load-bearing format invariant
// is defined once and cannot drift between the producer package and the CLI.

export interface BsdiffDiffInput {
  /** The base bundle the device already has (bspatch `oldfile`). */
  readonly baseFilePath: string;
  /** The new bundle being published (bspatch `newfile`). */
  readonly newFilePath: string;
  /** Where to write the produced BSDIFF40 patch. */
  readonly outPath: string;
}

export class BsdiffService extends Context.Service<
  BsdiffService,
  {
    readonly diff: (input: BsdiffDiffInput) => Effect.Effect<void, BsdiffError>;
  }
>()("cli/BsdiffService") {}

interface BsdiffBinding {
  readonly diff: (oldFile: string, newFile: string, patchFile: string) => Promise<unknown>;
}

const isBsdiffBinding = (value: unknown): value is BsdiffBinding =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { diff?: unknown }).diff === "function";

/**
 * Load the napi-rs addon. A plain `require` so `bun build --compile` embeds the
 * loader (index.js) and the per-platform `.node` it references — `createRequire`
 * is left as a runtime lookup inside the full bundle and fails in the binary.
 * Resolved lazily, not at import time, so a missing addon is a per-command
 * `BsdiffError` (and a `doctor` finding) instead of a crash before argv parses.
 */
export const loadBsdiffBinding: Effect.Effect<BsdiffBinding, BsdiffError> = Effect.gen(
  function* () {
    const loaded = yield* Effect.try({
      try: (): unknown => require("@better-update/bsdiff"),
      catch: (cause) =>
        new BsdiffError({
          message:
            "Failed to load the @better-update/bsdiff native addon. Patch generation is unavailable in " +
            `this runtime (the prebuilt binary may be missing for this platform): ${String(cause)}`,
        }),
    });
    if (!isBsdiffBinding(loaded)) {
      return yield* new BsdiffError({
        message: "@better-update/bsdiff loaded but does not expose a diff function.",
      });
    }
    return loaded;
  },
);

/** Read the first `length` bytes of a file without loading the whole thing. */
const readMagic = (filePath: string, length: number): Effect.Effect<string, BsdiffError> =>
  Effect.tryPromise({
    try: async () => {
      const handle = await open(filePath, "r");
      try {
        const buffer = Buffer.alloc(length);
        const { bytesRead } = await handle.read(buffer, 0, length, 0);
        return buffer.subarray(0, bytesRead).toString("latin1");
      } finally {
        await handle.close();
      }
    },
    catch: (cause) =>
      new BsdiffError({ message: `Failed to read produced patch ${filePath}: ${String(cause)}` }),
  });

/** The hidden first argument that makes this CLI run {@link runBsdiffChild} and exit. */
export const BSDIFF_CHILD_FLAG = "__bsdiff";

/** What the child process does: the one diff its arguments name. */
export const runBsdiffChild = ([
  baseFilePath = "",
  newFilePath = "",
  outPath = "",
]: readonly string[]): Effect.Effect<void, BsdiffError> =>
  Effect.gen(function* () {
    const binding = yield* loadBsdiffBinding;
    // diff(oldFile, newFile, patchFile): old=base, new=target.
    yield* Effect.tryPromise({
      try: async () => binding.diff(baseFilePath, newFilePath, outPath),
      catch: (cause) =>
        new BsdiffError({ message: cause instanceof Error ? cause.message : String(cause) }),
    });
  });

/**
 * Longer than any real bundle needs: 40 MB takes seconds. qbsdiff can fall into a search
 * of many minutes, when the new bundle has a long run of one byte (a silent clip inlined
 * as base64) that a few other bytes break in the old one.
 */
const DIFF_TIMEOUT_MS = 60_000;

/** The parts of `process` this needs, so a test can pass its own. */
interface DiffProcess {
  readonly ppid: number;
  readonly exit: (code: number) => unknown;
}

const PARENT_CHECK_MS = 1000;

/**
 * End the child process when nobody waits for it any more. The parent ends it at its own
 * time limit, but a parent that is killed outright cannot. Windows keeps reporting the
 * old parent, so there it takes until the time limit has passed.
 */
export const endAbandonedDiff = (host: DiffProcess): void => {
  const parent = host.ppid;
  const end = () => {
    host.exit(1);
  };
  setTimeout(end, DIFF_TIMEOUT_MS + PARENT_CHECK_MS).unref();
  setInterval(() => {
    if (host.ppid !== parent) {
      end();
    }
  }, PARENT_CHECK_MS).unref();
};

const execFileAsync = promisify(execFile);

/** What a failed child process wrote to stderr, else why it could not run. */
const childOutput = (cause: unknown): string => {
  const stderr = isRecord(cause) && typeof cause["stderr"] === "string" && cause["stderr"].trim();
  return stderr || String(cause);
};

/**
 * Diff in a process of its own. The addon works on a thread that nothing can stop, and
 * the CLI cannot exit before that thread is done, so only a process can be given up on.
 */
export const makeBsdiffServiceLive = (options: {
  /** How to start the process, given {@link runBsdiffChild}'s arguments. */
  readonly childCommand: (paths: readonly string[]) => {
    readonly command: string;
    readonly args: readonly string[];
  };
  readonly timeoutMs: number;
}) =>
  Layer.succeed(BsdiffService, {
    diff: (input: BsdiffDiffInput) =>
      Effect.gen(function* () {
        const { command, args } = options.childCommand([
          input.baseFilePath,
          input.newFilePath,
          input.outPath,
        ]);
        yield* Effect.tryPromise({
          try: async (signal) =>
            execFileAsync(command, args, {
              signal,
              timeout: options.timeoutMs,
              killSignal: "SIGKILL",
              windowsHide: true,
            }),
          catch: (cause) =>
            new BsdiffError({
              message:
                isRecord(cause) && cause["killed"] === true
                  ? `bsdiff did not finish within ${String(options.timeoutMs / 1000)} seconds.`
                  : `bsdiff failed to compute a patch (base=${input.baseFilePath}, new=${input.newFilePath}): ${childOutput(cause)}`,
            }),
        });

        // Cheap self-check: a valid producer must emit the BSDIFF40 magic the
        // on-device bspatch hard-checks with memcmp. A mismatch means the addon
        // produced an incompatible format and the patch would fail to apply.
        const magic = yield* readMagic(input.outPath, BSDIFF40_MAGIC.length);
        if (!hasBsdiff40Magic(Buffer.from(magic, "latin1"))) {
          return yield* new BsdiffError({
            message: `Produced patch is not a BSDIFF40 stream (got magic ${JSON.stringify(magic)}); refusing to upload an unapplyable patch.`,
          });
        }
        return undefined;
      }),
  });

export const BsdiffServiceLive = makeBsdiffServiceLive({
  childCommand: (paths) => selfCommand([BSDIFF_CHILD_FLAG, ...paths]),
  timeoutMs: DIFF_TIMEOUT_MS,
});
