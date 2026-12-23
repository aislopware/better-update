import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, FileSystem } from "effect";

import { ensureGitignoreEntries, resolveKeysDir } from "./helpers";

const ROOT = path.resolve("/projects/example");

describe(resolveKeysDir, () => {
  it.effect.each([
    { flag: "credentials", dir: "credentials" },
    { flag: "./keys", dir: "keys" },
    { flag: "keys/", dir: "keys" },
    { flag: "./secret//keys/", dir: "secret/keys" },
    { flag: path.join(ROOT, "keys"), dir: "keys" },
    { flag: "..keys", dir: "..keys" },
  ])("reads $flag as $dir", ({ flag, dir }) =>
    Effect.gen(function* () {
      expect(yield* resolveKeysDir(ROOT, flag, false)).toBe(dir);
    }),
  );

  it.effect.each([
    { flag: ".", dir: "" },
    { flag: "keys/..", dir: "" },
    { flag: "../keys", dir: "../keys" },
    { flag: "..", dir: ".." },
  ])("refuses $flag, which .gitignore cannot cover, unless told to skip it", ({ flag, dir }) =>
    Effect.gen(function* () {
      const error = yield* resolveKeysDir(ROOT, flag, false).pipe(Effect.flip);
      expect(error._tag).toBe("CredentialsJsonError");
      expect(yield* resolveKeysDir(ROOT, flag, true)).toBe(dir);
    }),
  );
});

describe(ensureGitignoreEntries, () => {
  const update = (previous: string | undefined) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      const file = path.join(root, ".gitignore");
      if (previous !== undefined) {
        yield* fs.writeFileString(file, previous);
      }
      const added = yield* ensureGitignoreEntries(root, ["credentials.json", "keys/"]);
      return { added, content: yield* fs.readFileString(file) };
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

  it.effect("creates the file", () =>
    Effect.gen(function* () {
      const { content } = yield* update(undefined);
      expect(content).toBe("credentials.json\nkeys/\n");
    }),
  );

  it.effect("appends only what is missing", () =>
    Effect.gen(function* () {
      const { added, content } = yield* update("dist\nkeys/\n");
      expect(added).toStrictEqual(["credentials.json"]);
      expect(content).toBe("dist\nkeys/\ncredentials.json\n");
    }),
  );

  it.effect("keeps every byte the file has", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      const file = path.join(root, ".gitignore");
      // A byte order mark, a Latin-1 name and, without a line break after it, an escaped space.
      const previous = Buffer.from(`\u00EF\u00BB\u00BFcaf\u00E9\n\nsecret\\ `, "latin1");
      yield* fs.writeFile(file, previous);
      yield* ensureGitignoreEntries(root, ["credentials.json"]);
      expect(Buffer.from(yield* fs.readFile(file)).toString("latin1")).toBe(
        `${previous.toString("latin1")}\ncredentials.json\n`,
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("finds an entry in a file with Windows line endings", () =>
    Effect.gen(function* () {
      const { added } = yield* update("credentials.json\r\nkeys/\r\n");
      expect(added).toStrictEqual([]);
    }),
  );
});
