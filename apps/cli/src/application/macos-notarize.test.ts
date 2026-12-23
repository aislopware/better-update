import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import { fakeTools, quietServices } from "../lib/test-fake-tools";
import { buildNotaryAuthArgs, notarizeMacosArtifact } from "./macos-notarize";
import { APPLE_APP_SPECIFIC_PASSWORD_ENV } from "./submit-ios-altool";

import type { ApiClient } from "../services/api-client";
import type { NotarizeMacosOptions } from "./macos-notarize";

describe(buildNotaryAuthArgs, () => {
  it("builds the ASC API key argv with the staged .p8 path", () => {
    const args = buildNotaryAuthArgs({
      kind: "asc-api-key",
      p8Path: "/tmp/x/AuthKey_ABC123.p8",
      keyId: "ABC123",
      issuerId: "issuer-uuid",
    });
    expect(args).toStrictEqual([
      "--key",
      "/tmp/x/AuthKey_ABC123.p8",
      "--key-id",
      "ABC123",
      "--issuer",
      "issuer-uuid",
    ]);
  });

  it("omits --issuer for an individual key, which has no issuer", () => {
    const args = buildNotaryAuthArgs({
      kind: "asc-api-key",
      p8Path: "/tmp/x/AuthKey_ABC123.p8",
      keyId: "ABC123",
      issuerId: null,
    });
    expect(args).toStrictEqual(["--key", "/tmp/x/AuthKey_ABC123.p8", "--key-id", "ABC123"]);
  });

  it("builds the Apple ID + app-specific password argv", () => {
    const args = buildNotaryAuthArgs({
      kind: "app-specific-password",
      appleId: "dev@example.com",
      teamId: "TEAM123456",
      password: "abcd-efgh-ijkl-mnop",
    });
    expect(args).toStrictEqual([
      "--apple-id",
      "dev@example.com",
      "--team-id",
      "TEAM123456",
      "--password",
      "abcd-efgh-ijkl-mnop",
    ]);
  });
});

/**
 * `xcrun` whose n-th `notarytool wait` answers as `WAIT_<n>` says, then as
 * `WAIT_LAST`, and logs its arguments.
 */
const FAKE_XCRUN = `
case "$2" in
  submit) echo '{"id":"sub-1","message":"ok"}' ;;
  wait)
    n=$(($(cat "$TOOL_DIR/count" 2>/dev/null || echo 0) + 1))
    echo "$n" > "$TOOL_DIR/count"
    echo "$*" >> "$TOOL_DIR/waits"
    eval "answer=\\$WAIT_$n"
    [ -n "$answer" ] || answer="$WAIT_LAST"
    case "$answer" in
      accepted) echo '{"id":"sub-1","status":"Accepted"}' ;;
      invalid) echo '{"id":"sub-1","status":"Invalid"}' ;;
      timeout) echo '{"message":"Timeout of 60.0 second(s) was reached"}' >&2; exit 124 ;;
      refused) echo 'Error: HTTP status code: 401. Invalid credentials.' >&2; exit 69 ;;
      *) echo 'Error: The network connection was lost.' >&2; exit 1 ;;
    esac ;;
  log) echo '{"issues":[]}' ;;
esac`;

/** Notarize a pkg while Apple answers each wait with the next of `answers` (the last repeats). */
const notarizeWith = (answers: readonly string[], overrides: Partial<NotarizeMacosOptions> = {}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const variables = Object.entries({
        ...Object.fromEntries(
          answers.map((answer, index) => [`WAIT_${String(index + 1)}`, answer]),
        ),
        WAIT_LAST: answers.at(-1) ?? "lost",
      })
        .map(([name, value]) => `${name}=${value}`)
        .join("\n");
      const dir = yield* fakeTools({ xcrun: `${variables}\n${FAKE_XCRUN}` });
      const artifactPath = path.join(dir, "My.pkg");
      yield* Effect.promise(async () => writeFile(artifactPath, "pkg"));
      vi.stubEnv(APPLE_APP_SPECIFIC_PASSWORD_ENV, "abcd-efgh-ijkl-mnop");
      const running = yield* Effect.forkScoped(
        Effect.result(
          notarizeMacosArtifact({} as unknown as ApiClient, {
            artifactPath,
            auth: {
              kind: "app-specific-password",
              appleId: "dev@example.com",
              teamId: "TEAM123456",
            },
            wait: true,
            staple: false,
            ...overrides,
          }),
        ),
      );
      // The tools are real processes, so let them run between turns of the test clock.
      while (running.pollUnsafe() === undefined) {
        yield* Effect.promise(
          async () =>
            new Promise((resolve) => {
              setTimeout(resolve, 20);
            }),
        );
        yield* TestClock.adjust("5 seconds");
      }
      const result = yield* Fiber.join(running);
      const waits = yield* Effect.promise(async () => readFile(path.join(dir, "waits"), "utf8"));
      return { result, waits: waits.trim().split("\n") };
    }),
  ).pipe(Effect.provide(quietServices));

describe(notarizeMacosArtifact, () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.effect("asks again after a dropped connection", () =>
    Effect.gen(function* () {
      const { result, waits } = yield* notarizeWith(["lost", "accepted"]);
      expect(result).toMatchObject({ success: { status: "Accepted", timedOut: false } });
      expect(waits).toHaveLength(2);
    }),
  );

  it.effect("keeps every attempt within the timeout", () =>
    Effect.gen(function* () {
      const { result, waits } = yield* notarizeWith(["lost", "accepted"], { timeout: "1h" });
      expect(result).toMatchObject({ success: { status: "Accepted" } });
      expect(waits[0]).toContain("--timeout 1h");
      expect(
        Number(/--timeout (?<left>\d+)s/u.exec(waits[1] ?? "")?.groups?.["left"]),
      ).toBeLessThan(3600);
    }),
  );

  it.effect("reports a timeout that elapses between attempts as in progress", () =>
    Effect.gen(function* () {
      const { result, waits } = yield* notarizeWith(["lost"], { timeout: "3s" });
      expect(result).toMatchObject({ success: { status: "In Progress", timedOut: true } });
      expect(waits).toHaveLength(1);
    }),
  );

  it.effect("fails once Apple stays unreachable", () =>
    Effect.gen(function* () {
      const { result, waits } = yield* notarizeWith(["lost"]);
      expect(result).toMatchObject({ failure: { _tag: "NotarizationError" } });
      expect(waits).toHaveLength(3);
    }),
  );

  it.effect("leaves a build pending instead, so its artifact is kept", () =>
    Effect.gen(function* () {
      const { result } = yield* notarizeWith(["lost"], { pendingWhenUnreachable: true });
      expect(result).toMatchObject({
        success: { submissionId: "sub-1", status: "In Progress", stapled: false },
      });
    }),
  );

  it.effect("does not repeat a refusal, and never excuses a rejection", () =>
    Effect.gen(function* () {
      const refused = yield* notarizeWith(["refused"]);
      expect(refused.result).toMatchObject({ failure: { _tag: "NotarizationError" } });
      expect(refused.waits).toHaveLength(1);
      const invalid = yield* notarizeWith(["invalid"], { pendingWhenUnreachable: true });
      expect(invalid.result).toMatchObject({ failure: { _tag: "NotarizationError" } });
    }),
  );
});
