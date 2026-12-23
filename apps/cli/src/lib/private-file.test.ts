import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Option, PlatformError } from "effect";

import { runTool } from "./exec-tool";
import { writePrivateFile, writeProjectFile } from "./private-file";

const withDir = <Value, Err>(
  body: (dir: string) => Effect.Effect<Value, Err, FileSystem.FileSystem>,
) =>
  Effect.acquireUseRelease(
    Effect.promise(async () => mkdtemp(path.join(os.tmpdir(), "bu-private-file-"))),
    body,
    (dir) => Effect.promise(async () => rm(dir, { recursive: true, force: true })),
  ).pipe(Effect.provide(NodeServices.layer));

const modeOf = (file: string) =>
  Effect.promise(async () => {
    const { mode } = await stat(file);
    return (mode % 0o1000).toString(8);
  });
const contentOf = (file: string) => Effect.promise(async () => readFile(file, "utf8"));
const entriesOf = (dir: string) =>
  Effect.promise(async () => {
    const entries = await readdir(dir);
    return entries.toSorted();
  });

describe(writePrivateFile, () => {
  it.effect("creates a file only the user can read", () =>
    withDir((dir) =>
      Effect.gen(function* () {
        const file = path.join(dir, "secret");
        yield* writePrivateFile(file, new TextEncoder().encode("example"));
        expect(yield* contentOf(file)).toBe("example");
        expect(yield* modeOf(file)).toBe("600");
        expect(yield* entriesOf(dir)).toStrictEqual(["secret"]);
      }),
    ),
  );

  it.effect("writes to a name as long as the filesystem allows", () =>
    withDir((dir) =>
      Effect.gen(function* () {
        const name = "a".repeat(255);
        yield* writePrivateFile(path.join(dir, name), "example");
        expect(yield* entriesOf(dir)).toStrictEqual([name]);
      }),
    ),
  );

  it.effect("replaces a world-readable file", () =>
    withDir((dir) =>
      Effect.gen(function* () {
        const file = path.join(dir, "secret");
        yield* Effect.promise(async () => writeFile(file, "a longer old value"));
        yield* Effect.promise(async () => chmod(file, 0o644));
        yield* writePrivateFile(file, "new");
        expect(yield* contentOf(file)).toBe("new");
        expect(yield* modeOf(file)).toBe("600");
      }),
    ),
  );

  it.effect("writes through a symlink instead of replacing it", () =>
    withDir((dir) =>
      Effect.gen(function* () {
        const link = path.join(dir, "link");
        yield* Effect.promise(async () => writeFile(path.join(dir, "real"), "old"));
        yield* Effect.promise(async () => symlink("real", link));
        yield* writePrivateFile(link, "new");
        const linkStat = yield* Effect.promise(async () => lstat(link));
        expect(linkStat.isSymbolicLink()).toBe(true);
        expect(yield* contentOf(path.join(dir, "real"))).toBe("new");
      }),
    ),
  );

  it.effect("creates the file a dangling symlink names and keeps the link", () =>
    withDir((dir) =>
      Effect.gen(function* () {
        // The link's directory is a symlink itself, so `..` is the parent of `deep/real`.
        yield* Effect.promise(async () =>
          mkdir(path.join(dir, "deep", "real"), { recursive: true }),
        );
        yield* Effect.promise(async () => symlink("deep/real", path.join(dir, "alias")));
        const link = path.join(dir, "alias", "link");
        yield* Effect.promise(async () => symlink("../secret", link));
        yield* writePrivateFile(link, "example");
        const linkStat = yield* Effect.promise(async () => lstat(link));
        expect(linkStat.isSymbolicLink()).toBe(true);
        const file = path.join(dir, "deep", "secret");
        expect(yield* contentOf(file)).toBe("example");
        expect(yield* modeOf(file)).toBe("600");
        expect(yield* entriesOf(path.join(dir, "deep"))).toStrictEqual(["real", "secret"]);
      }),
    ),
  );

  it.effect("fails on a symlink loop and leaves the links alone", () =>
    withDir((dir) =>
      Effect.gen(function* () {
        const link = path.join(dir, "a");
        yield* Effect.promise(async () => symlink("b", link));
        yield* Effect.promise(async () => symlink("a", path.join(dir, "b")));
        const failure = yield* writePrivateFile(link, "example").pipe(Effect.flip);
        expect(failure._tag).toBe("PlatformError");
        const linkStat = yield* Effect.promise(async () => lstat(link));
        expect(linkStat.isSymbolicLink()).toBe(true);
        expect(yield* entriesOf(dir)).toStrictEqual(["a", "b"]);
      }),
    ),
  );

  // In a process of its own, because the target is that process's stdout. Under Bun,
  // which the CLI runs on.
  it.effect.each(["/dev/stdout", "/dev/fd/1", "link"])(
    "writes %s in place when stdout is a file",
    (name) =>
      withDir((dir) =>
        Effect.gen(function* () {
          const link = path.join(dir, "link");
          yield* Effect.promise(async () => symlink("/dev/stdout", link));
          const out = path.join(dir, "out");
          yield* Effect.promise(async () => writeFile(out, "before\n"));
          yield* Effect.promise(async () => chmod(out, 0o644));
          const cliRoot = path.resolve(import.meta.dirname, "../..");
          const script = `import { BunServices } from "@effect/platform-bun";
            import { Effect } from "effect";
            import { writePrivateFile } from "${cliRoot}/src/lib/private-file.ts";
            await Effect.runPromise(
              writePrivateFile(process.env.TARGET, "example\\n").pipe(Effect.provide(BunServices.layer)),
            );`;
          yield* runTool("sh", [
            "-c",
            'TARGET="$1" bun -e "$2" >> "$3"',
            "sh",
            name === "link" ? link : name,
            script,
            out,
          ]);
          expect(yield* contentOf(out)).toBe("before\nexample\n");
          expect(yield* modeOf(out)).toBe("644");
          expect(yield* entriesOf(dir)).toStrictEqual(["link", "out"]);
        }),
      ),
    30_000,
  );

  it.effect("writes a pipe in place and leaves its mode alone", () =>
    withDir((dir) =>
      Effect.gen(function* () {
        const pipe = path.join(dir, "pipe");
        yield* runTool("mkfifo", ["-m", "644", pipe]);
        const [read] = yield* Effect.all([contentOf(pipe), writePrivateFile(pipe, "example")], {
          concurrency: 2,
        });
        expect(read).toBe("example");
        const pipeStat = yield* Effect.promise(async () => stat(pipe));
        expect(pipeStat.isFIFO()).toBe(true);
        expect(yield* modeOf(pipe)).toBe("644");
      }),
    ),
  );

  it.effect("keeps the old file and leaves nothing behind when the write fails", () =>
    withDir((dir) =>
      Effect.gen(function* () {
        const file = path.join(dir, "secret");
        yield* Effect.promise(async () => writeFile(file, "old"));
        const fs = yield* FileSystem.FileSystem;
        const failure = yield* writePrivateFile(file, "new").pipe(
          Effect.provideService(FileSystem.FileSystem, {
            ...fs,
            rename: (from) => fs.rename(from, path.join(dir, "missing", "secret")),
          }),
          Effect.flip,
        );
        expect(failure._tag).toBe("PlatformError");
        expect(yield* contentOf(file)).toBe("old");
        expect(yield* entriesOf(dir)).toStrictEqual(["secret"]);
      }),
    ),
  );

  // Root may write anywhere, so nothing would be refused.
  it.effect.skipIf(process.getuid?.() === 0)(
    "writes an existing file in place when its directory is read-only",
    () =>
      withDir((dir) =>
        Effect.gen(function* () {
          const sub = path.join(dir, "sub");
          const file = path.join(sub, "secret");
          yield* Effect.promise(async () => mkdir(sub));
          yield* Effect.promise(async () => writeFile(file, "a longer old value"));
          yield* Effect.promise(async () => chmod(file, 0o644));
          yield* Effect.promise(async () => chmod(sub, 0o555));
          yield* writePrivateFile(file, "new").pipe(
            Effect.ensuring(Effect.promise(async () => chmod(sub, 0o755))),
          );
          expect(yield* contentOf(file)).toBe("new");
          expect(yield* modeOf(file)).toBe("600");
        }),
      ),
  );

  const busy = PlatformError.systemError({
    _tag: "Busy",
    module: "FileSystem",
    method: "rename",
  });

  it.effect("writes a mounted file in place", () =>
    withDir((dir) =>
      Effect.gen(function* () {
        const file = path.join(dir, "secret");
        yield* Effect.promise(async () => writeFile(file, "a longer old value"));
        yield* Effect.promise(async () => chmod(file, 0o644));
        const fs = yield* FileSystem.FileSystem;
        yield* writePrivateFile(file, "new").pipe(
          Effect.provideService(FileSystem.FileSystem, { ...fs, rename: () => Effect.fail(busy) }),
        );
        expect(yield* contentOf(file)).toBe("new");
        expect(yield* modeOf(file)).toBe("600");
        expect(yield* entriesOf(dir)).toStrictEqual(["secret"]);
      }),
    ),
  );

  // Both codes reach the CLI as `Unknown`; only the cause tells them apart.
  const refuseNewFiles = (fs: FileSystem.FileSystem, code: "EROFS" | "ENOSPC") => ({
    ...fs,
    writeFile: (...args: Parameters<typeof fs.writeFile>) =>
      args[0].endsWith(".tmp")
        ? Effect.fail(
            PlatformError.systemError({
              _tag: "Unknown",
              module: "FileSystem",
              method: "writeFile",
              cause: Object.assign(new Error(code), { code }),
            }),
          )
        : fs.writeFile(...args),
  });

  it.effect("writes a file mounted into a read-only filesystem in place", () =>
    withDir((dir) =>
      Effect.gen(function* () {
        const file = path.join(dir, "secret");
        yield* Effect.promise(async () => writeFile(file, "a longer old value"));
        yield* Effect.promise(async () => chmod(file, 0o644));
        const fs = yield* FileSystem.FileSystem;
        yield* writePrivateFile(file, "new").pipe(
          Effect.provideService(FileSystem.FileSystem, refuseNewFiles(fs, "EROFS")),
        );
        expect(yield* contentOf(file)).toBe("new");
        expect(yield* modeOf(file)).toBe("600");
      }),
    ),
  );

  it.effect("keeps the old file when the disk is full", () =>
    withDir((dir) =>
      Effect.gen(function* () {
        const file = path.join(dir, "secret");
        yield* Effect.promise(async () => writeFile(file, "old"));
        const fs = yield* FileSystem.FileSystem;
        const failure = yield* writePrivateFile(file, "new").pipe(
          Effect.provideService(FileSystem.FileSystem, refuseNewFiles(fs, "ENOSPC")),
          Effect.flip,
        );
        expect(failure.reason).toMatchObject({ _tag: "Unknown", cause: { code: "ENOSPC" } });
        expect(yield* contentOf(file)).toBe("old");
      }),
    ),
  );

  it.effect("does not write into a file that others may still read", () =>
    withDir((dir) =>
      Effect.gen(function* () {
        const file = path.join(dir, "secret");
        yield* Effect.promise(async () => writeFile(file, "old"));
        const fs = yield* FileSystem.FileSystem;
        const failure = yield* writePrivateFile(file, "new").pipe(
          Effect.provideService(FileSystem.FileSystem, {
            ...fs,
            rename: () => Effect.fail(busy),
            chmod: () =>
              Effect.fail(
                PlatformError.systemError({
                  _tag: "PermissionDenied",
                  module: "FileSystem",
                  method: "chmod",
                }),
              ),
          }),
          Effect.flip,
        );
        expect(failure).toBe(busy);
        expect(yield* contentOf(file)).toBe("old");
      }),
    ),
  );
});

describe(writeProjectFile, () => {
  it.effect("creates a missing file with the usual mode", () =>
    withDir((dir) =>
      Effect.gen(function* () {
        const [file, plain] = [path.join(dir, "eas.json"), path.join(dir, "plain")];
        yield* Effect.promise(async () => writeFile(plain, ""));
        yield* writeProjectFile(file, "{}");
        expect(yield* contentOf(file)).toBe("{}");
        expect(yield* modeOf(file)).toBe(yield* modeOf(plain));
      }),
    ),
  );

  it.effect("keeps the mode of an existing file and the link that leads to it", () =>
    withDir((dir) =>
      Effect.gen(function* () {
        const [file, link] = [path.join(dir, "real.json"), path.join(dir, "eas.json")];
        yield* Effect.promise(async () => {
          await writeFile(file, "a longer old value");
          // More than a common umask leaves a new file.
          await chmod(file, 0o666);
          await symlink("real.json", link);
        });
        yield* writeProjectFile(link, "{}");
        expect(yield* contentOf(file)).toBe("{}");
        expect(yield* modeOf(file)).toBe("666");
        const linkStat = yield* Effect.promise(async () => lstat(link));
        expect(linkStat.isSymbolicLink()).toBe(true);
        expect(yield* entriesOf(dir)).toStrictEqual(["eas.json", "real.json"]);
      }),
    ),
  );

  it.effect("gives the new file to the owner of the old one", () =>
    withDir((dir) =>
      Effect.gen(function* () {
        const file = path.join(dir, "eas.json");
        yield* Effect.promise(async () => writeFile(file, "old"));
        const fs = yield* FileSystem.FileSystem;
        const owners: unknown[] = [];
        // As root sees the file of the user whose project is mounted into a container.
        yield* writeProjectFile(file, "{}").pipe(
          Effect.provideService(FileSystem.FileSystem, {
            ...fs,
            stat: (target) =>
              fs.stat(target).pipe(
                Effect.map((info) => ({
                  ...info,
                  uid: Option.some(1234),
                  gid: Option.some(5678),
                })),
              ),
            chown: (target, uid, gid) =>
              Effect.sync(() => {
                owners.push([path.basename(target) === "eas.json", uid, gid]);
              }),
          }),
        );
        expect(owners).toStrictEqual([[false, 1234, 5678]]);
        expect(yield* contentOf(file)).toBe("{}");
      }),
    ),
  );

  it.effect("writes in place a file that cannot be replaced", () =>
    withDir((dir) =>
      Effect.gen(function* () {
        const file = path.join(dir, "eas.json");
        yield* Effect.promise(async () => writeFile(file, "a longer old value"));
        const fs = yield* FileSystem.FileSystem;
        const busy = PlatformError.systemError({
          _tag: "Busy",
          module: "FileSystem",
          method: "rename",
        });
        yield* writeProjectFile(file, "{}").pipe(
          Effect.provideService(FileSystem.FileSystem, { ...fs, rename: () => Effect.fail(busy) }),
        );
        expect(yield* contentOf(file)).toBe("{}");
        expect(yield* entriesOf(dir)).toStrictEqual(["eas.json"]);
      }),
    ),
  );

  // Root may write anywhere, so nothing would be refused.
  it.effect.skipIf(process.getuid?.() === 0)("refuses a read-only file", () =>
    withDir((dir) =>
      Effect.gen(function* () {
        const file = path.join(dir, "eas.json");
        yield* Effect.promise(async () => writeFile(file, "old", { mode: 0o444 }));
        const failure = yield* writeProjectFile(file, "new").pipe(Effect.flip);
        expect(failure).toMatchObject({ reason: { _tag: "PermissionDenied" } });
        expect(yield* contentOf(file)).toBe("old");
      }),
    ),
  );
});
