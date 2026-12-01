import { setupCliE2E } from "../helpers/cli-e2e";

const cli = setupCliE2E("e2e-cli-robot-create", {
  appJsonTemplate: {
    expo: {
      name: "Robot Create App",
      slug: "robot-create-app",
      owner: "robot-create",
      version: "1.0.0",
      runtimeVersion: "1.0.0",
      ios: { bundleIdentifier: "com.example.robotcreate", buildNumber: "1" },
      android: { package: "com.example.robotcreate", versionCode: 1 },
    },
  },
  userEmail: "cli-e2e-robot-create@example.com",
  orgSlug: "cli-e2e-robot-create-org",
  // Minting a robot takes a project Maintainer, and granting it vault access an
  // org admin with vault membership: run as the org owner, the way a human does.
  cliAuth: "user",
});

interface Envelope {
  readonly ok: boolean;
  readonly command: string;
  readonly data?: any;
  readonly error?: { readonly message: string };
}

/** Every JSON envelope on stdout. `--json` promises exactly one. */
const envelopes = (stdout: string): readonly Envelope[] =>
  stdout
    .split("\n")
    .map((raw) => raw.trim())
    .filter((text) => text.startsWith("{") && text.includes('"schemaVersion"'))
    .map((text) => JSON.parse(text) as Envelope);

const robotNames = (): readonly string[] => {
  const result = cli.runCli("--json", "credentials", "robot", "list");
  expect(result.exitCode).toBe(0);
  const [envelope] = envelopes(result.stdout);
  const items = (envelope?.data?.items ?? []) as { name: string }[];
  return items.map((robot) => robot.name);
};

describe("credentials robot create", () => {
  it("--json emits one envelope carrying the one-time credential as robotEnv", () => {
    const result = cli.runCli(
      "--json",
      "credentials",
      "robot",
      "create",
      "--project",
      cli.getProjectId(),
      "--name",
      "ci-json",
      "--no-grant",
    );
    expect(result.exitCode).toBe(0);

    const emitted = envelopes(result.stdout);
    expect(emitted).toHaveLength(1);
    const [envelope] = emitted;
    expect(envelope?.ok).toBe(true);
    expect(envelope?.data.name).toBe("ci-json");
    expect(envelope?.data.granted).toBe(false);
    expect(envelope?.data.robotEnv).toStrictEqual(expect.any(String));
    expect(envelope?.data).not.toHaveProperty("BETTER_UPDATE_ROBOT");
    // The secret appears once on stdout: inside that envelope, nowhere else.
    expect(result.stdout.split(envelope?.data.robotEnv as string)).toHaveLength(2);
  });

  it("fails before minting anything when the vault is locked and the run cannot prompt", async () => {
    // A vault exists and this device holds a sealed identity, but nothing has
    // unlocked it, and the e2e CLI runs non-interactive: the grant cannot run.
    await cli.bootstrapOrgVault();

    const result = cli.runCli(
      "--json",
      "credentials",
      "robot",
      "create",
      "--project",
      cli.getProjectId(),
      "--name",
      "ci-locked",
    );
    expect(result.exitCode).not.toBe(0);
    const [envelope] = envelopes(result.stdout);
    expect(envelope?.ok).toBe(false);
    expect(envelope?.error?.message).toContain("Nothing was created");
    const names = robotNames();
    // The robot from the first case proves the listing works.
    expect(names).toContain("ci-json");
    expect(names).not.toContain("ci-locked");
  });
});
