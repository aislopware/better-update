import path from "node:path";

import { isRecord } from "@better-update/type-guards";
import { Data, Effect, FileSystem, Option } from "effect";

import type { PlatformError } from "effect/PlatformError";

import { temporaryBeside } from "./temporary-path";

/** Same bound as Linux; a longer chain is a loop. */
const MAX_LINKS = 40;

/**
 * Paths that name an already open descriptor. `stat` follows the descriptor, so with
 * `> out` it reports a regular file, and only the path tells that it is not one to
 * replace. `/dev` as a whole does not qualify: `/dev/shm` holds ordinary files.
 */
const DESCRIPTOR_PATH = /^\/(?:dev\/(?:std(?:in|out|err)$|fd\/)|proc\/)/u;

/** Whether `target` is an already open stream (`/dev/stdout`) rather than a file of its own. */
export const namesOpenDescriptor = (target: string): boolean => DESCRIPTOR_PATH.test(target);

/**
 * The path a write to `target` ends up at. Unlike `realPath` it also resolves a link
 * whose file does not exist yet, and stops at a descriptor path.
 */
const followLinks = (
  target: string,
  links = 0,
): Effect.Effect<string, PlatformError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    if (DESCRIPTOR_PATH.test(target)) {
      return target;
    }
    if (links > MAX_LINKS) {
      // Fails with the platform's own error for a loop.
      return yield* fs.realPath(target);
    }
    const next = yield* fs.readLink(target).pipe(Effect.orElseSucceed(() => undefined));
    if (next === undefined) {
      return target;
    }
    // Joined as text: `path.join` would drop a `..` that has to be taken from the real
    // parent when the link's directory is itself a symlink.
    return yield* followLinks(
      path.isAbsolute(next) ? next : `${path.dirname(target)}${path.sep}${next}`,
      links + 1,
    );
  });

/** The file no longer has the content that the new one was made from. */
export class FileChangedError extends Data.TaggedError("FileChangedError") {}

/** Put `bytes` in a new file with `mode` that then takes the place of `destination`. */
const replaceFile = <Failure = never>(
  destination: string,
  bytes: Uint8Array,
  mode: number,
  /** Runs on the new file before it takes the place of the old one. */
  prepare: (temporary: string) => Effect.Effect<void, Failure> = () => Effect.void,
): Effect.Effect<void, Failure | PlatformError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const temporary = temporaryBeside(destination, "tmp");
    yield* fs.writeFile(temporary, bytes, { flag: "wx", mode }).pipe(
      Effect.andThen(prepare(temporary)),
      Effect.andThen(fs.rename(temporary, destination)),
      Effect.onError(() => fs.remove(temporary, { force: true }).pipe(Effect.ignore)),
    );
  });

/**
 * Whether the file cannot be replaced although it may be writable itself: its directory
 * is not, or is on a read-only filesystem, or the file is a mount point (a single file
 * mounted into a container). Not for a full disk, where a write in place would lose the
 * old content; that has the tag `Unknown` too, so a read-only filesystem is told by its
 * error code.
 */
const refusesReplacement = ({ reason }: PlatformError): boolean =>
  reason._tag === "PermissionDenied" ||
  reason._tag === "Busy" ||
  (reason._tag === "Unknown" && isRecord(reason.cause) && reason.cause["code"] === "EROFS");

/**
 * Write a secret that only the current user can read. The content goes to a new
 * 0600 file that then replaces the target, so it is never readable by others, an
 * existing file's wider mode does not survive, and a failed write leaves the old
 * file intact. A symlink keeps pointing at the file it names, which is created when
 * missing. A target that is not a regular file (a pipe) or that names an open
 * descriptor (`/dev/stdout`) is written in place, its mode untouched.
 *
 * An existing file that cannot be replaced (see {@link refusesReplacement}) is made
 * 0600 and written in place: there a failed write may lose the old content.
 */
export const writePrivateFile = (
  target: string,
  content: string | Uint8Array,
): Effect.Effect<void, PlatformError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
    const destination = yield* followLinks(target);
    if (DESCRIPTOR_PATH.test(destination)) {
      // Appending, because Linux reopens the file behind the descriptor: truncating
      // would drop what the shell (`>>`) or an earlier command already wrote there.
      return yield* fs.writeFile(destination, bytes, { flag: "a" });
    }
    const existing = yield* fs.stat(destination).pipe(Effect.orElseSucceed(() => undefined));
    if (existing !== undefined && existing.type !== "File") {
      return yield* fs.writeFile(destination, bytes);
    }
    return yield* replaceFile(destination, bytes, 0o600).pipe(
      Effect.catch((error) =>
        existing !== undefined && refusesReplacement(error)
          ? fs.chmod(destination, 0o600).pipe(
              // Another user's file: others could read the secret, so do not write it.
              Effect.mapError(() => error),
              Effect.andThen(fs.writeFile(destination, bytes)),
            )
          : Effect.fail(error),
      ),
    );
  });

/**
 * Write a file of the user's project, such as `eas.json`, so that a failed write (a
 * full disk) leaves the old content intact. Like {@link writePrivateFile}, but an
 * existing file keeps its mode and owner, and one that is read-only is refused.
 *
 * With `expected`, the content that this one was made from (blank for no file), it
 * fails when another process has written the file since, whose change would be lost.
 */
export const writeProjectFile = (
  target: string,
  content: string,
  expected?: string,
): Effect.Effect<void, FileChangedError | PlatformError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const bytes = new TextEncoder().encode(content);
    const destination = yield* followLinks(target);
    const requireUnchanged =
      expected === undefined
        ? Effect.void
        : fs.readFileString(destination).pipe(
            Effect.orElseSucceed(() => ""),
            Effect.filterOrFail(
              (current) => current === expected,
              () => new FileChangedError(),
            ),
            Effect.asVoid,
          );
    const existing = yield* fs.stat(destination).pipe(Effect.orElseSucceed(() => undefined));
    if (existing === undefined) {
      return yield* replaceFile(destination, bytes, 0o666, () => requireUnchanged);
    }
    if (existing.type !== "File") {
      return yield* fs.writeFile(destination, bytes);
    }
    yield* fs.access(destination, { writable: true });
    const mode = existing.mode % 0o1000;
    return yield* replaceFile(destination, bytes, mode, (temporary) =>
      Effect.gen(function* () {
        // Only root can give the file back to another user, whose project it may be in a container.
        yield* Effect.fromOption(Option.all([existing.uid, existing.gid])).pipe(
          Effect.flatMap(([uid, gid]) => fs.chown(temporary, uid, gid)),
          Effect.ignore,
        );
        // The umask may have taken bits off; a filesystem without modes has none to keep.
        yield* fs.chmod(temporary, mode).pipe(Effect.ignore);
        // Last, so that as little time as possible is left for another writer.
        yield* requireUnchanged;
      }),
    ).pipe(
      Effect.catchTag("PlatformError", (error) =>
        refusesReplacement(error) ? fs.writeFile(destination, bytes) : Effect.fail(error),
      ),
    );
  });
