import { userInfo } from "node:os";

import { it } from "@effect/vitest";
import { Effect } from "effect";

import { CliRuntime, CliRuntimeLive, NO_HOME_DIRECTORY } from "./cli-runtime";

vi.mock(import("node:os"), { spy: true });

const homeDirectory = CliRuntime.pipe(
  Effect.flatMap((runtime) => runtime.homeDirectory),
  Effect.provide(CliRuntimeLive),
);

describe("the home directory", () => {
  beforeEach(() => {
    vi.stubEnv("USERPROFILE", undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.effect("is HOME when it is set", () => {
    vi.stubEnv("HOME", "/home/example");
    return Effect.gen(function* () {
      expect(yield* homeDirectory).toBe("/home/example");
    });
  });

  // A token saved to the working directory would end up in the project.
  it.effect.each([undefined, ""])("is the user's own when HOME is %o", (value) => {
    vi.stubEnv("HOME", value);
    vi.mocked(userInfo).mockReturnValueOnce({ homedir: "/home/passwd-example" } as never);
    return Effect.gen(function* () {
      expect(yield* homeDirectory).toBe("/home/passwd-example");
    });
  });

  it.effect("is a directory that does not exist when the user has none", () => {
    vi.stubEnv("HOME", undefined);
    vi.mocked(userInfo).mockImplementationOnce(() => {
      throw new Error("ENOENT: no such file or directory, uv_os_get_passwd");
    });
    return Effect.gen(function* () {
      expect(yield* homeDirectory).toBe(NO_HOME_DIRECTORY);
    });
  });
});
