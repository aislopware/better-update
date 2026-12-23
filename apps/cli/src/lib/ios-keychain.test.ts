import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { it } from "@effect/vitest";
import { Effect, Exit, Scope } from "effect";

import { acquireKeychain } from "./ios-keychain";
import { fakeTools, scopedTempDir } from "./test-fake-tools";

const LOGIN = "/Users/someone/Library/Keychains/login.keychain-db";
const PASSWORD = "p12-secret";

/** `security` keeping its search list in a file, like the real one does in the user's preferences. */
const SECURITY = `
command="$1"
echo "$*" >> "$TOOL_DIR/calls"
if [ -f "$TOOL_DIR/fail-$command" ]; then
  echo "security: $command: denied ($*)" >&2
  exit 1
fi
case "$command" in
  create-keychain) touch "$4" ;;
  delete-keychain)
    rm "$2"
    grep -vF "$2" "$TOOL_DIR/list" > "$TOOL_DIR/list.new"
    mv "$TOOL_DIR/list.new" "$TOOL_DIR/list" ;;
  list-keychains)
    if [ "$4" = "-s" ]; then shift 4; printf '    "%s"\\n' "$@" > "$TOOL_DIR/list"
    else cat "$TOOL_DIR/list"; fi ;;
  find-identity) cat "$TOOL_DIR/identities" ;;
esac`;

const IDENTITY = `  1) ${"A1".repeat(20)} "Apple Distribution: Example Corp (ABCDE12345)"
     1 valid identities found
`;

const setup = Effect.gen(function* () {
  const tools = yield* fakeTools({ security: SECURITY });
  const tempDir = yield* scopedTempDir;
  vi.stubEnv("HOME", tempDir);
  writeFileSync(path.join(tools, "list"), `    "${LOGIN}"\n`);
  writeFileSync(path.join(tools, "identities"), IDENTITY);
  const read = (file: string) => readFileSync(path.join(tools, file), "utf8");
  return {
    tempDir,
    searchList: () =>
      read("list")
        .split("\n")
        .flatMap((line) => (line === "" ? [] : [line.trim().replaceAll('"', "")])),
    calls: () => read("calls"),
    write: (file: string, text: string) => {
      writeFileSync(path.join(tools, file), text);
    },
    acquire: acquireKeychain({ tempDir, p12Path: "/tmp/signing.p12", p12Password: PASSWORD }),
  };
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe(acquireKeychain, () => {
  it.effect("puts the keychain on the search list for the scope", () =>
    Effect.gen(function* () {
      const { acquire, searchList } = yield* setup;
      const keychain = yield* Effect.scoped(
        Effect.gen(function* () {
          const handle = yield* acquire;
          expect(handle.signingIdentity).toBe("Apple Distribution: Example Corp (ABCDE12345)");
          expect(handle.signingIdentityHash).toBe("A1".repeat(20));
          expect(searchList()).toStrictEqual([handle.keychainPath, LOGIN]);
          return handle;
        }),
      );
      expect(searchList()).toStrictEqual([LOGIN]);
      expect(existsSync(keychain.keychainPath)).toBe(false);
    }),
  );

  it.effect("leaves the entries of other builds alone", () =>
    Effect.gen(function* () {
      const { acquire, searchList } = yield* setup;
      const [first, second] = yield* Effect.all([Scope.make(), Scope.make()]);
      yield* Scope.provide(acquire, first);
      const running = yield* Scope.provide(acquire, second);
      yield* Scope.close(first, Exit.void);
      expect(searchList()).toStrictEqual([running.keychainPath, LOGIN]);
      yield* Scope.close(second, Exit.void);
      expect(searchList()).toStrictEqual([LOGIN]);
    }),
  );

  it.effect("cleans up when the certificate gives no valid identity", () =>
    Effect.gen(function* () {
      const { acquire, searchList, calls, write } = yield* setup;
      write("identities", "     0 valid identities found\n");
      const error = yield* Effect.flip(Effect.scoped(acquire));
      expect(error.message).toContain("no valid signing identity");
      expect(searchList()).toStrictEqual([LOGIN]);
      expect(calls()).toMatch(/^delete-keychain .*\n$/mu);
    }),
  );

  it.effect("fails at a rejected import, without naming the passwords", () =>
    Effect.gen(function* () {
      const { acquire, calls, write } = yield* setup;
      write("fail-import", "");
      const error = yield* Effect.flip(Effect.scoped(acquire));
      expect(error.message).toContain("keychain import failed: security: import: denied");
      expect(error.message).toContain("-P ***");
      expect(error.message).not.toContain(PASSWORD);
      expect(calls()).not.toContain("find-identity");
      expect(calls()).toContain("delete-keychain");
    }),
  );

  it.effect("does not replace a search list it could not read", () =>
    Effect.gen(function* () {
      const { acquire, searchList, write } = yield* setup;
      write("fail-list-keychains", "");
      const error = yield* Effect.flip(Effect.scoped(acquire));
      expect(error.message).toContain("keychain list-keychains failed");
      expect(searchList()).toStrictEqual([LOGIN]);
    }),
  );
});
