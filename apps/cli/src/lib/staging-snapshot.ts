import { execFile, spawn } from "node:child_process";
import { promises as fsp } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";

import { Effect } from "effect";

import { abortableWork } from "./abortable-work";
import { StagingError } from "./exit-codes";
import { formatCause } from "./format-error";
import { withoutRepository } from "./staged-environment";

const execFileAsync = promisify(execFile);

/**
 * Bound to the staging repo by name, never found by walking up from the
 * directory: without a `.git` there, git fails instead of committing to a
 * repository above it.
 */
const stagingRepository = (stagingRoot: string): NodeJS.ProcessEnv => ({
  ...withoutRepository(process.env),
  GIT_DIR: path.join(stagingRoot, ".git"),
  GIT_WORK_TREE: stagingRoot,
});

/**
 * EAS stages projects via `git clone`, so `.git` is always present and prepare
 * scripts that shell out to git (lefthook install, husky install,
 * simple-git-hooks, etc.) succeed naturally. Our copy strips `.git` for size,
 * so we recreate a bare repo at the staging root before install runs. The
 * hooks installed here never fire because no one commits in the staging dir —
 * they exist only so `git rev-parse` succeeds during postinstall.
 *
 * Uninterruptible, since it takes milliseconds: left behind by a Ctrl-C, git would
 * recreate the temp dir after its scope removed it.
 */
export const initGitRepo = (stagingRoot: string): Effect.Effect<void, StagingError> =>
  Effect.tryPromise({
    try: async () =>
      execFileAsync("git", ["init", "-q", stagingRoot], { env: withoutRepository(process.env) }),
    catch: (cause) =>
      new StagingError({
        message: `Failed to init git repo in staging dir: ${formatCause(cause)}`,
      }),
  }).pipe(Effect.asVoid, Effect.uninterruptible);

const SNAPSHOT_IDENTITY = "better-update <build@better-update.invalid>";
const SNAPSHOT_MESSAGE = "better-update staging snapshot";

const escapePathChar = (char: string): string => {
  const code = char.codePointAt(0) ?? 0;
  if (char === "\\" || char === '"') {
    return `\\${char}`;
  }
  return code < 0x20 || code === 0x7f ? `\\${code.toString(8).padStart(3, "0")}` : char;
};

/**
 * Quote a path for a fast-import `M` line: C-style, always quoted so a name
 * that starts with `"` or holds a newline is unambiguous. Non-ASCII stays as
 * raw UTF-8, which git accepts inside quotes.
 */
export const quoteFastImportPath = (rel: string): string =>
  `"${Array.from(rel, escapePathChar).join("")}"`;

/** Files read at once while streaming the snapshot into `git fast-import`. */
const SNAPSHOT_READ_BATCH = 64;

/**
 * Feed `chunks` to `git fast-import`, which writes one uncompressed pack,
 * undeltified (deltas cost CPU for a pack that is thrown away with the temp
 * dir). Resolves once git has exited: whether it imported the whole stream.
 *
 * Only the exit code decides. `--done` makes git fail on a stream cut short,
 * whether `chunks` threw or git went away first, so the rejection of `pipeline`
 * adds nothing. `pipeline` also ends the wait when git dies mid-stream, where
 * waiting for `drain` never would.
 */
const fastImport = async (
  cwd: string,
  chunks: AsyncIterable<string | Uint8Array>,
  signal: AbortSignal,
): Promise<boolean> => {
  signal.throwIfAborted();
  const child = spawn(
    "git",
    [
      "-c",
      "core.compression=0",
      "-c",
      "pack.compression=0",
      "fast-import",
      "--quiet",
      "--depth=0",
      "--done",
    ],
    { cwd, env: stagingRepository(cwd), stdio: ["pipe", "ignore", "ignore"] },
  );
  const succeeded = new Promise<boolean>((resolve) => {
    child.on("error", () => {
      resolve(false);
    });
    child.on("close", (code) => {
      resolve(code === 0);
    });
  });
  const stop = () => {
    child.kill();
  };
  signal.addEventListener("abort", stop, { once: true });
  await pipeline(Readable.from(chunks), child.stdin).catch(() => undefined);
  return succeeded.finally(() => {
    signal.removeEventListener("abort", stop);
  });
};

/** One staged file as git stores it: its mode and its bytes (a link's target). */
const readSnapshotEntry = async (stagingRoot: string, rel: string) => {
  const abs = path.join(stagingRoot, rel);
  const stat = await fsp.lstat(abs);
  if (stat.isSymbolicLink()) {
    return { rel, mode: "120000", data: Buffer.from(await fsp.readlink(abs)) };
  }
  // eslint-disable-next-line eslint-js/no-bitwise -- the owner-execute bit decides git's 100755 vs 100644
  const mode = (stat.mode & 0o100) === 0 ? "100644" : "100755";
  return { rel, mode, data: await fsp.readFile(abs) };
};

/**
 * The fast-import stream of one commit on `headRef` that holds `files`.
 *
 * @yields {string | Uint8Array} One piece of the stream.
 */
const snapshotStream = async function* (
  stagingRoot: string,
  headRef: string,
  files: readonly string[],
): AsyncGenerator<string | Uint8Array> {
  const now = Math.floor(Date.now() / 1000);
  yield `commit ${headRef}\ncommitter ${SNAPSHOT_IDENTITY} ${now} +0000\n`;
  yield `data ${Buffer.byteLength(SNAPSHOT_MESSAGE)}\n${SNAPSHOT_MESSAGE}\n`;
  for (let index = 0; index < files.length; index += SNAPSHOT_READ_BATCH) {
    const batch = await Promise.all(
      files
        .slice(index, index + SNAPSHOT_READ_BATCH)
        .map(async (rel) => readSnapshotEntry(stagingRoot, rel)),
    );
    for (const { rel, mode, data } of batch) {
      yield `M ${mode} inline ${quoteFastImportPath(rel)}\ndata ${data.length}\n`;
      yield data;
      yield "\n";
    }
  }
  yield "\ndone\n";
};

/**
 * Commit every non-ignored file in `stagingRoot` through `git fast-import`.
 *
 * `git add -A` writes one zlib-compressed loose object per file: about 15s for
 * a 31k-file monorepo on a fast Mac and roughly three times that on a CI
 * runner. fast-import streams the same blobs into ONE uncompressed pack (about
 * 2s), and `read-tree` + `update-index --refresh` then rebuild the index from
 * the commit so `git status` sees the files as tracked and unchanged. The pack
 * lives in the temp dir and is deleted with it, so skipping compression costs
 * only transient disk. Resolves `false` when fast-import fails.
 */
const fastImportSnapshot = async (
  stagingRoot: string,
  git: (args: readonly string[]) => Promise<string>,
  signal: AbortSignal,
): Promise<boolean> => {
  const listed = await git(["ls-files", "-z", "--others", "--exclude-standard"]);
  // A trailing slash marks a nested repository, which `git add` would record as
  // a gitlink rather than content; staging strips every `.git`, so none appear
  // in practice.
  const files = listed.split("\0").filter((rel) => rel !== "" && !rel.endsWith("/"));
  const headRef = await git(["symbolic-ref", "HEAD"]);
  if (
    !(await fastImport(stagingRoot, snapshotStream(stagingRoot, headRef.trim(), files), signal))
  ) {
    return false;
  }
  await git(["read-tree", "HEAD"]);
  // Exits 1 while files still differ from the index; the caller checks status.
  await git(["update-index", "-q", "--refresh"]).catch(() => "");
  return true;
};

/**
 * Snapshot the staged tree as a single commit so its working tree reads CLEAN.
 *
 * EAS stages via `git clone` + checkout, so the tree it hands to
 * `expo prebuild --clean` is a clean checkout. Our copy + `git init` leaves
 * every staged file UNTRACKED, which `expo prebuild`'s git check reads as
 * "dirty" (`git status --porcelain` is non-empty). Because the native build
 * runs inside a PTY, Expo's `isInteractive()` is true even with no real
 * controlling TTY, so it prompts `Continue with uncommitted changes?` and then
 * blocks on stdin we never write — hanging CI / backgrounded / piped builds.
 *
 * Committing once here makes `git status` clean, so Expo's check passes on
 * EVERY Expo version — the `EXPO_NO_GIT_STATUS` env gate the build sets did not
 * stop SDK 56 prompting — with no global `CI=1` side effects. The real
 * dirty-tree decision already ran against the user's *actual* working tree in
 * `ensureRepoClean` (honoring `--allow-dirty`).
 *
 * The bulk of the tree goes in through {@link fastImportSnapshot}. fast-import
 * stores bytes as they are, so a file that git's clean filters would rewrite
 * (LFS, `text=auto` line endings) still reads modified afterwards; a
 * `git add -A` + commit of whatever is left catches those, and stands in for
 * the whole snapshot if fast-import fails. Best-effort: hooks are disabled and
 * a failure is non-fatal — the build proceeds and `EXPO_NO_GIT_STATUS` still
 * covers newer Expo.
 */
export const commitStagingSnapshot = (stagingRoot: string): Effect.Effect<void> => {
  const runGit = async (args: readonly string[], signal: AbortSignal): Promise<string> => {
    signal.throwIfAborted();
    const running = execFileAsync("git", [...args], {
      cwd: stagingRoot,
      maxBuffer: 1024 * 1024 * 1024,
      // Don't fire the user's git hooks (lefthook / husky / simple-git-hooks,
      // installed by the staged postinstall) on this throwaway snapshot.
      env: { ...stagingRepository(stagingRoot), LEFTHOOK: "0", HUSKY: "0" },
    });
    // Not `execFile`'s own `signal`, which would settle before git has exited.
    const stop = () => {
      running.child.kill();
    };
    signal.addEventListener("abort", stop, { once: true });
    const { stdout } = await running.finally(() => {
      signal.removeEventListener("abort", stop);
    });
    return stdout;
  };
  const snapshot = async (signal: AbortSignal): Promise<void> => {
    const git = async (args: readonly string[]) => runGit(args, signal);
    const imported = await fastImportSnapshot(stagingRoot, git, signal).catch(() => false);
    const status = imported ? await git(["status", "--porcelain"]) : "dirty";
    if (status.trim() === "") {
      return;
    }
    await git(["add", "-A"]);
    await git([
      "-c",
      "user.name=better-update",
      "-c",
      "user.email=build@better-update.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--no-verify",
      "--allow-empty",
      "-q",
      "-m",
      SNAPSHOT_MESSAGE,
    ]);
  };
  return abortableWork({ run: snapshot, catch: (cause) => cause }).pipe(Effect.ignore);
};
