import {
  AuthRequiredError,
  MissingCredentialsError,
  PartialCompletionError,
  ProjectNotLinkedError,
} from "../lib/exit-codes";
import { combinedBuildFailure, describeBuildFailures } from "./build-workflow-all";

const iosError = new ProjectNotLinkedError({ message: "Project is not linked." });
const androidError = new MissingCredentialsError({
  message: "No keystore for com.example.app.",
  hint: "Run `better-update credentials generate`.",
});

describe(describeBuildFailures, () => {
  it("spells out every failure the command boundary will not print", () => {
    const lines = describeBuildFailures([
      { platform: "ios", error: iosError },
      { platform: "android", error: androidError },
    ]);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe("Build failed for: ios, android (the ios error is printed last)");
    expect(lines[1]).toContain("[android]");
    expect(lines[1]).toContain(`${androidError.message}\n${androidError.hint}`);
    expect(lines.join("\n")).not.toContain(iosError.message);
  });

  it("only names the platform when one failed", () => {
    expect(describeBuildFailures([{ platform: "android", error: androidError }])).toStrictEqual([
      "Build failed for: android",
    ]);
  });
});

describe(combinedBuildFailure, () => {
  const platforms = ["ios", "android"] as const;
  const refused = new AuthRequiredError({ message: "Your login is no longer valid." });

  it("offers the login retry only when a refused login stopped every platform", () => {
    const both = platforms.map((platform) => ({ platform, error: refused }));
    expect(combinedBuildFailure(platforms, both)).toBe(refused);
  });

  it("keeps a finished platform from being built again after a login", () => {
    const failure = combinedBuildFailure(platforms, [{ platform: "ios", error: refused }]);
    expect(failure).toBeInstanceOf(PartialCompletionError);
    expect(failure).toMatchObject({
      failure: refused,
      data: { finished: ["android"], failed: ["ios"] },
      detail: expect.stringContaining("--platform ios"),
    });
  });

  it("does not repeat the other platform's failed build either", () => {
    const failures = [
      { platform: "ios", error: refused },
      { platform: "android", error: androidError },
    ] as const;
    expect(combinedBuildFailure(platforms, failures)).toBeInstanceOf(PartialCompletionError);
  });

  it("passes any other failure on, and nothing when all are done", () => {
    expect(combinedBuildFailure(platforms, [{ platform: "android", error: androidError }])).toBe(
      androidError,
    );
    expect(combinedBuildFailure(platforms, [])).toBeUndefined();
  });
});
