import { randomUUID } from "node:crypto";
import path from "node:path";

import { buildRollbackDirectiveBody } from "@better-update/expo-protocol";

import { setupCliE2E } from "../helpers/cli-e2e";

const FIXTURE_DIR = path.resolve(import.meta.dirname, "../../../../fixtures/e2e-app");

const revertAppJsonTemplate = {
  expo: {
    name: "Revert Router App",
    slug: "revert-router-app",
    owner: "revert-router",
    version: "1.0.0",
    runtimeVersion: "1.0.0",
    ios: {
      bundleIdentifier: "com.example.revertrouter",
      buildNumber: "1",
    },
    android: {
      package: "com.example.revertrouter",
      versionCode: 1,
    },
    extra: {
      betterUpdate: {
        profiles: {
          production: {
            environment: "production",
            ios: { distribution: "ad-hoc" },
            android: { distribution: "direct", format: "apk" },
          },
        },
      },
    },
  },
};

const cli = setupCliE2E("e2e-cli-revert", {
  projectDir: FIXTURE_DIR,
  appJsonTemplate: revertAppJsonTemplate,
  userEmail: "cli-e2e-revert@example.com",
  orgSlug: "cli-e2e-revert-org",
});

// ── Helpers ──────────────────────────────────────────────────────

interface MultipartPart {
  readonly headers: Record<string, string>;
  readonly body: string;
}

const parseMultipart = (contentType: string, rawBody: string): readonly MultipartPart[] => {
  const boundary = /boundary=(?<boundary>[^\s;]+)/.exec(contentType)?.[1] ?? "";
  return rawBody
    .split(`--${boundary}`)
    .slice(1, -1)
    .map((part) => {
      const [headerSection = "", ...bodySections] = part.split("\r\n\r\n");
      const headers = Object.fromEntries(
        headerSection
          .split("\r\n")
          .filter(Boolean)
          .map((line) => {
            const idx = line.indexOf(": ");
            return [line.slice(0, idx).toLowerCase(), line.slice(idx + 2)];
          }),
      );
      return { headers, body: bodySections.join("\r\n\r\n").replace(/\r\n$/, "") };
    });
};

const findPart = (parts: readonly MultipartPart[], name: string) =>
  parts.find((part) => part.headers["content-disposition"]?.includes(`name="${name}"`));

const manifestHeaders = (overrides?: Record<string, string>) => ({
  "expo-protocol-version": "1",
  "expo-platform": "ios",
  "expo-runtime-version": "1.0.0",
  "expo-channel-name": "main",
  accept: "multipart/mixed",
  ...overrides,
});

interface ServedManifest {
  readonly id: string;
  /** Last URL segment of `launchAsset.url` — the bundle content hash (stable per bytes). */
  readonly launchHash: string;
}

// Fetch the current manifest and pull out the update id + the launch bundle's
// content hash. `launchAsset.url` is `…/bundle/<updateId>/<launchHash>`, so the
// hash identifies the *content* independently of which update row serves it —
// exactly what distinguishes "republished previous content" from "a new export".
const fetchServedManifest = async (): Promise<ServedManifest> => {
  const response = await cli.get(`/manifest/${cli.getProjectId()}`, manifestHeaders());
  expect(response.status).toBe(200);
  const parts = parseMultipart(response.headers.get("content-type") ?? "", await response.text());
  const manifestPart = findPart(parts, "manifest");
  expect(manifestPart).toBeDefined();
  const manifest = JSON.parse(manifestPart!.body) as {
    id: string;
    launchAsset: { url: string };
  };
  return { id: manifest.id, launchHash: manifest.launchAsset.url.split("/").at(-1) ?? "" };
};

const publishGroupPattern = /Published update group (?<groupId>[0-9a-f-]+) to branch/;

const publishIos = (message?: string, branch = "main"): string => {
  const result = cli.runCli(
    "update",
    "publish",
    "--branch",
    branch,
    "--platform",
    "ios",
    ...(message === undefined ? [] : ["--message", message]),
    "--allow-dirty",
  );
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toMatch(publishGroupPattern);
  const groupMatch = publishGroupPattern.exec(result.stdout);
  return groupMatch![1]!;
};

// ── Shared state across sequential tests ─────────────────────────

const state = {
  v1GroupId: "",
  v2GroupId: "",
  rollbackGroupId: "",
  v1: { id: "", launchHash: "" } as ServedManifest,
  v2: { id: "", launchHash: "" } as ServedManifest,
};

// ── Tests ────────────────────────────────────────────────────────

describe("update revert router: --type published (republish previous) vs --type embedded", () => {
  it("links the fixture app to the seeded project", () => {
    const result = cli.runCli("init");
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Project linked successfully");
  });

  it("publishes v1 then v2 with distinct bundle content", async () => {
    // The export is byte-reproducible, so republishing an unchanged project
    // yields the SAME launch asset hash. Edit the fixture between the two
    // publishes: only then does "the revert served v1's content, not v2's"
    // below distinguish anything.
    cli.stampBundleMarker("revert-router-v1");
    state.v1GroupId = publishIos();
    state.v1 = await fetchServedManifest();

    cli.stampBundleMarker("revert-router-v2");
    state.v2GroupId = publishIos("v2 update");
    state.v2 = await fetchServedManifest();

    // Two genuinely distinct updates: different rows AND different bundle bytes,
    // so a later content match is meaningful.
    expect(state.v2GroupId).not.toBe(state.v1GroupId);
    expect(state.v2.id).not.toBe(state.v1.id);
    expect(state.v2.launchHash).not.toBe(state.v1.launchHash);
  });

  it("`--type published` republishes the *previous* group as a new live update", async () => {
    const result = cli.runCli(
      "update",
      "revert",
      "--branch",
      "main",
      "--platform",
      "ios",
      "--type",
      "published",
    );
    expect(result.exitCode).toBe(0);
    // The router targets v1's group (the one *before* the most-recent v2), not v2.
    expect(result.stdout).toContain(`Republishing previous group ${state.v1GroupId}`);
    expect(result.stdout).toContain("Republished 1 update(s).");

    const served = await fetchServedManifest();
    // A brand-new update row is now live…
    expect(served.id).not.toBe(state.v2.id);
    expect(served.id).not.toBe(state.v1.id);
    // …but it carries v1's exact bundle content, not v2's. That *is* the revert.
    expect(served.launchHash).toBe(state.v1.launchHash);
    expect(served.launchHash).not.toBe(state.v2.launchHash);
  });

  it("`--type embedded` publishes a rollback-to-embedded directive instead", async () => {
    const result = cli.runCli(
      "update",
      "revert",
      "--branch",
      "main",
      "--platform",
      "ios",
      "--type",
      "embedded",
    );
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Created rollback group");
    state.rollbackGroupId =
      /Created rollback group (?<groupId>[0-9a-f-]+)/.exec(result.stdout)?.[1] ?? "";
    expect(state.rollbackGroupId).not.toBe("");

    const response = await cli.get(`/manifest/${cli.getProjectId()}`, manifestHeaders());
    expect(response.status).toBe(200);
    const parts = parseMultipart(response.headers.get("content-type") ?? "", await response.text());

    const directivePart = findPart(parts, "directive");
    expect(directivePart).toBeDefined();
    const directive = JSON.parse(directivePart!.body) as {
      type: string;
      parameters: { commitTime: string };
    };
    expect(directive.type).toBe("rollBackToEmbedded");
    // Embedded revert was called without --commit-time, so the server stamps
    // "now" — assert a real ISO datetime value at runtime (not a type-level check).
    expect(directive.parameters.commitTime).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    // A rollback directive is served alone — no manifest part rides with it.
    expect(findPart(parts, "manifest")).toBeUndefined();
  });

  it("refuses `--type published` on a branch with no previous group", async () => {
    // A real, resolvable branch that was never published to: the branch exists
    // (so name resolution succeeds) but has zero prior groups, so the router
    // must fail loudly and point the user at --type embedded.
    const created = await cli.postAuthorized("/api/branches", {
      projectId: cli.getProjectId(),
      name: "revert-empty",
    });
    expect(created.status).toBe(201);

    const result = cli.runCli(
      "update",
      "revert",
      "--branch",
      "revert-empty",
      "--platform",
      "ios",
      "--type",
      "published",
    );
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr + result.stdout).toContain("does not have a previous update group");
  });
});

// EAS `update:rollback [GROUP_ID]` parity: address the revert by update group
// id, enforce the "must be the latest group for its branch + runtime version"
// invariant, and auto-pick republish-previous vs rollback-to-embedded.
describe("update revert --group (non-interactive by group id)", () => {
  it("refuses --group combined with --branch or --type", () => {
    const result = cli.runCli("update", "revert", "--group", state.v1GroupId, "--branch", "main");
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr + result.stdout).toContain("--group cannot be combined");
  });

  it("refuses a group that is not the latest for its branch + runtime version", () => {
    const result = cli.runCli("update", "revert", "--group", state.v1GroupId, "--platform", "ios");
    expect(result.exitCode).not.toBe(0);
    const output = result.stderr + result.stdout;
    expect(output).toContain(`Update group "${state.v1GroupId}" is not the latest update`);
    expect(output).toContain("Only the latest update can be reverted.");
  });

  it("reverts the latest group by republishing the group before it", async () => {
    // After the router tests, the branch's group history (newest first) is:
    // rollback directive → republished-v1 → v2 → v1. Reverting the latest
    // (the rollback group) must republish the group before it, whose bundle
    // content is v1's.
    const result = cli.runCli(
      "update",
      "revert",
      "--group",
      state.rollbackGroupId,
      "--platform",
      "ios",
    );
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Republishing previous group");
    expect(result.stdout).toContain("Republished 1 update(s).");

    const served = await fetchServedManifest();
    expect(served.launchHash).toBe(state.v1.launchHash);
  });

  it("falls back to a rollback-to-embedded directive when the group is the only one", async () => {
    const soloGroupId = publishIos("solo update", "revert-solo");
    const result = cli.runCli("update", "revert", "--group", soloGroupId, "--platform", "ios");
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("publishing a rollback-to-embedded directive");
    expect(result.stdout).toContain("Created rollback group");

    const response = await cli.get(
      `/manifest/${cli.getProjectId()}`,
      manifestHeaders({ "expo-channel-name": "revert-solo" }),
    );
    expect(response.status).toBe(200);
    const parts = parseMultipart(response.headers.get("content-type") ?? "", await response.text());
    const directivePart = findPart(parts, "directive");
    expect(directivePart).toBeDefined();
    expect((JSON.parse(directivePart!.body) as { type: string }).type).toBe("rollBackToEmbedded");
  });
});

// Two runtime versions sharing one branch: their groups interleave, so "the
// second-newest group on the branch" may belong to the other runtime. Seeded as
// rollback-directive groups straight through the API (no bundle upload), which
// the server refuses to republish — so these tests pin the PICK (what the CLI
// announces or refuses) rather than a served manifest.
describe("update revert --branch with several runtime versions on the branch", () => {
  const branch = "revert-multi-runtime";
  const groups = { fixtureRuntime: "", otherOlder: "", otherNewer: "" };

  const seedRollbackGroup = async (runtimeVersion: string): Promise<string> => {
    const groupId = randomUUID();
    const response = await cli.postAuthorized("/api/updates", {
      branch,
      projectId: cli.getProjectId(),
      slug: revertAppJsonTemplate.expo.slug,
      runtimeVersion,
      platform: "ios",
      message: `seed ${runtimeVersion}`,
      groupId,
      metadata: {},
      assets: [],
      isRollback: true,
      directiveBody: buildRollbackDirectiveBody(new Date().toISOString()),
    });
    expect(response.ok).toBe(true);
    // Keep created_at strictly increasing so "newest first" is unambiguous.
    await new Promise((resolve) => {
      setTimeout(resolve, 1100);
    });
    return groupId;
  };

  it("seeds groups for the fixture's runtime (1.0.0) and another runtime (9.9.9)", async () => {
    const created = await cli.postAuthorized("/api/branches", {
      projectId: cli.getProjectId(),
      name: branch,
    });
    expect(created.status).toBe(201);
    // Newest first afterwards: otherNewer (9.9.9) → otherOlder (9.9.9) → fixtureRuntime (1.0.0).
    groups.fixtureRuntime = await seedRollbackGroup("1.0.0");
    groups.otherOlder = await seedRollbackGroup("9.9.9");
    groups.otherNewer = await seedRollbackGroup("9.9.9");
  });

  it("refuses when the checkout's runtime (1.0.0) is not the newest group's (9.9.9)", () => {
    // Reverting 1.0.0 would roll back the wrong devices and leave 9.9.9's newest
    // update live, so the CLI asks which runtime is meant instead of guessing.
    const result = cli.runCli(
      "update",
      "revert",
      "--branch",
      branch,
      "--platform",
      "ios",
      "--type",
      "published",
      "--message",
      "revert",
    );
    expect(result.exitCode).toBe(2);
    const output = result.stderr + result.stdout;
    expect(output).toContain(
      `The newest update on branch "${branch}" is for runtime version 9.9.9`,
    );
    expect(output).toContain("app config resolves 1.0.0");
    expect(output).toContain("--runtime-version");
    expect(output).not.toContain("Republishing");
  });

  it("never reverts onto another runtime's group: 1.0.0 has nothing before its latest", () => {
    const result = cli.runCli(
      "update",
      "revert",
      "--branch",
      branch,
      "--platform",
      "ios",
      "--type",
      "published",
      "--runtime-version",
      "1.0.0",
      "--message",
      "revert",
    );
    expect(result.exitCode).toBe(2);
    const output = result.stderr + result.stdout;
    expect(output).toContain(
      `Branch "${branch}" does not have a previous update group for runtime version 1.0.0`,
    );
    expect(output).not.toContain("Republishing");
  });

  it("--runtime-version picks the update before on that runtime (a directive: rolls back again)", () => {
    const result = cli.runCli(
      "update",
      "revert",
      "--branch",
      branch,
      "--platform",
      "ios",
      "--type",
      "published",
      "--runtime-version",
      "9.9.9",
      "--message",
      "revert",
    );
    // The update before 9.9.9's latest is a rollback directive, which the server
    // never republishes; the CLI restores that state with a fresh directive for
    // exactly that platform and runtime instead.
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(
      `Publishing a rollback-to-embedded directive on branch "${branch}" for runtime version 9.9.9`,
    );
    expect(result.stdout).toMatch(/ios\s+\S+\s+9\.9\.9/u);
    expect(result.stdout).not.toContain("Republishing");
  });

  it("refuses --runtime-version together with --group", () => {
    const result = cli.runCli(
      "update",
      "revert",
      "--group",
      groups.otherNewer,
      "--runtime-version",
      "9.9.9",
    );
    expect(result.exitCode).toBe(2);
    expect(result.stderr + result.stdout).toContain("--group cannot be combined");
  });
});
