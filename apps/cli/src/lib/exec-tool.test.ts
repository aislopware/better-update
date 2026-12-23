import { it } from "@effect/vitest";
import { Effect } from "effect";

import { runTool } from "./exec-tool";

describe(runTool, () => {
  it.effect("captures the streams of a tool that succeeds", () =>
    Effect.gen(function* () {
      const result = yield* runTool("sh", ["-c", "echo out; echo err >&2"]);
      expect(result).toStrictEqual({ exitCode: 0, stdout: "out\n", stderr: "err\n" });
    }),
  );

  it.effect("adds variables to its own environment, less a caller's git repository", () =>
    Effect.gen(function* () {
      vi.stubEnv("GIT_DIR", "/nonexistent/.git");
      const result = yield* runTool("sh", ["-c", `echo "$GIT_DIR|$GIVEN|\${PATH:+path}"`], {
        GIVEN: "given",
      });
      expect(result.stdout).toBe("|given|path\n");
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          vi.unstubAllEnvs();
        }),
      ),
    ),
  );

  it.effect("returns the tool's own exit code", () =>
    Effect.gen(function* () {
      const result = yield* runTool("sh", ["-c", "echo why >&2; exit 3"]);
      expect(result).toStrictEqual({ exitCode: 3, stdout: "", stderr: "why\n" });
    }),
  );

  it.effect("returns 127 and names a missing binary", () =>
    Effect.gen(function* () {
      const result = yield* runTool("bu-no-such-binary", []);
      expect(result.exitCode).toBe(127);
      expect(result.stderr).toContain("bu-no-such-binary");
    }),
  );

  it.effect("returns 128+n for a tool killed by a signal", () =>
    Effect.gen(function* () {
      const result = yield* runTool("sh", ["-c", "echo out; echo partial >&2; kill -TERM $$"]);
      expect(result.exitCode).toBe(143);
      expect(result.stdout).toBe("out\n");
      expect(result.stderr).toContain("partial");
      expect(result.stderr).toContain("sh was killed by SIGTERM");
    }),
  );

  it.effect("says so when the output overflows the buffer", () =>
    Effect.gen(function* () {
      const result = yield* runTool("sh", ["-c", "head -c 70000000 /dev/zero"]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("maxBuffer");
    }),
  );

  // notarytool takes its password as an argument.
  it.effect("never repeats the arguments of a tool that fails without a message", () =>
    Effect.gen(function* () {
      const failed = yield* runTool("sh", ["-c", "exit 4", "example-secret"]);
      expect(failed).toStrictEqual({ exitCode: 4, stdout: "", stderr: "sh exited with code 4" });
      const killed = yield* runTool("sh", ["-c", "kill -TERM $$", "example-secret"]);
      expect(killed.stderr).toBe("sh was killed by SIGTERM");
    }),
  );
});
