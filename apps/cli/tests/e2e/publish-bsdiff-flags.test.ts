import path from "node:path";

import { hasBsdiff40Magic } from "@better-update/bsdiff/magic";

import { setupCliE2E } from "../helpers/cli-e2e";

const FIXTURE_DIR = path.resolve(import.meta.dirname, "../../../../fixtures/e2e-app");

const bsdiffAppJsonTemplate = {
  expo: {
    name: "Bsdiff Flags App",
    slug: "bsdiff-flags-app",
    owner: "bsdiff-flags",
    version: "1.0.0",
    runtimeVersion: "1.0.0",
    ios: {
      bundleIdentifier: "com.example.bsdiffflags",
      buildNumber: "1",
    },
    android: {
      package: "com.example.bsdiffflags",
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

const cli = setupCliE2E("e2e-cli-bsdiff-flags", {
  projectDir: FIXTURE_DIR,
  appJsonTemplate: bsdiffAppJsonTemplate,
  userEmail: "cli-e2e-bsdiff-flags@example.com",
  orgSlug: "cli-e2e-bsdiff-flags-org",
});

// ── Helpers ──────────────────────────────────────────────────────

interface PatchPhase {
  readonly attempted: number;
  readonly uploaded: number;
  readonly skipped: number;
  readonly bestSavingsPct?: number;
}

interface PublishResultEntry {
  readonly platform: string;
  readonly updateId: string;
  readonly patches: PatchPhase | null;
}

interface PublishData {
  readonly groupId: string;
  readonly branch: string;
  readonly results: readonly PublishResultEntry[];
}

// `--json` makes stdout exactly one envelope: any other line, such as one from the
// bundler, breaks the parse here as it does in a user's script.
const parsePublishEnvelope = (stdout: string): PublishData => {
  const envelope = JSON.parse(stdout) as { ok: boolean; command: string; data: PublishData };
  expect(envelope.ok).toBe(true);
  expect(envelope.command).toBe("update.publish");
  return envelope.data;
};

const iosResultOf = (data: PublishData): PublishResultEntry => {
  const ios = data.results.find((entry) => entry.platform === "ios");
  expect(ios).toBeDefined();
  return ios!;
};

const iosPatchesOf = (data: PublishData): PatchPhase | null => iosResultOf(data).patches;

// The bundle URL the served manifest hands to a device.
const servedLaunchUrl = async (): Promise<string> => {
  const response = await cli.get(`/manifest/${cli.getProjectId()}`, {
    "expo-protocol-version": "1",
    "expo-platform": "ios",
    "expo-runtime-version": "1.0.0",
    "expo-channel-name": "main",
    accept: "multipart/mixed",
  });
  expect(response.status).toBe(200);
  const manifest = /^\{.*"launchAsset".*\}$/mu.exec(await response.text());
  expect(manifest).not.toBeNull();
  return JSON.parse(manifest![0]).launchAsset.url;
};

const state = { v1UpdateId: "", v2UpdateId: "" };

// Publish ios on `main` in --json mode and return the parsed ios patch phase.
const publishIos = (...extraArgs: readonly string[]): PublishData => {
  const result = cli.runCli(
    "--json",
    "update",
    "publish",
    "--branch",
    "main",
    "--platform",
    "ios",
    "--allow-dirty",
    ...extraArgs,
  );
  expect(result.exitCode).toBe(0);
  return parsePublishEnvelope(result.stdout);
};

// ── Tests ────────────────────────────────────────────────────────

describe("update publish bsdiff flags: --no-patches / --patch-base-window", () => {
  it("links the fixture app to the seeded project", () => {
    const result = cli.runCli("init");
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Project linked successfully");
  });

  it("first publish has no base to diff against (attempted 0)", () => {
    // v1: nothing published yet and no embedded baseline → the phase runs but
    // finds zero candidate bases.
    cli.stampBundleMarker("bsdiff-v1");
    const { updateId, patches } = iosResultOf(publishIos());
    state.v1UpdateId = updateId;
    expect(patches).not.toBeNull();
    expect(patches!.attempted).toBe(0);
    expect(patches!.uploaded).toBe(0);
  });

  it("second publish precomputes a bsdiff patch against the prior update", () => {
    // v2: v1 is now a recent base in the default window, so the patch phase
    // attempts (and, with a working producer, uploads) a v1→v2 bsdiff patch.
    // This is the precompute-at-publish path exercised end-to-end through the
    // CLI + server + R2 — not hand-seeded like the integration test.
    cli.stampBundleMarker("bsdiff-v2");
    const { updateId, patches } = iosResultOf(publishIos("--message", "v2"));
    state.v2UpdateId = updateId;
    expect(patches).not.toBeNull();
    expect(patches!.attempted).toBe(1);
    // The producer is portable (runs under bun): a real patch is uploaded and
    // it is smaller than the full bundle.
    expect(patches!.uploaded).toBe(1);
    expect(patches!.bestSavingsPct).toBeGreaterThan(0);
  });

  it("serves that patch to a device on v1, and the full bundle to one without bsdiff", async () => {
    const url = new URL(await servedLaunchUrl());
    const device = {
      "expo-platform": "ios",
      "expo-runtime-version": "1.0.0",
      "expo-current-update-id": state.v1UpdateId,
      "expo-requested-update-id": state.v2UpdateId,
    };

    const full = await cli.get(url.pathname, device);
    expect(full.status).toBe(200);
    expect(full.headers.get("im")).toBeNull();
    const bundle = Buffer.from(await full.arrayBuffer());

    const patched = await cli.get(url.pathname, { ...device, "a-im": "bsdiff" });
    expect(patched.status).toBe(200);
    expect(patched.headers.get("im")).toBe("bsdiff");
    expect(patched.headers.get("expo-base-update-id")).toBe(state.v1UpdateId);
    const patch = Buffer.from(await patched.arrayBuffer());
    expect(hasBsdiff40Magic(patch)).toBe(true);
    expect(patch.byteLength).toBeLessThan(bundle.byteLength);
  });

  it("makes no patch against a base with the same bundle", () => {
    // Same bytes as v2, so only v1 is left to diff against.
    const patches = iosPatchesOf(publishIos("--message", "v2 again"));
    expect(patches!.attempted).toBe(1);
  });

  it("--no-patches skips the patch phase entirely (patches: null)", () => {
    // v3 with the phase disabled: the result carries an explicit null, distinct
    // from a phase that ran with zero candidates ({ attempted: 0 }).
    const patches = iosPatchesOf(publishIos("--no-patches", "--message", "v3"));
    expect(patches).toBeNull();
  });

  it("--patch-base-window 0 runs the phase but diffs the embedded baseline only", () => {
    // v4: window 0 means "embedded baseline only". There is no embedded baseline
    // in this project, so the phase runs (non-null) but caps every recent base
    // out, attempting none — proving the window flag is honored and is NOT the
    // same code path as --no-patches. The bundle is new, or the bases would be
    // skipped for being identical to it.
    cli.stampBundleMarker("bsdiff-v4");
    const patches = iosPatchesOf(publishIos("--patch-base-window", "0", "--message", "v4"));
    expect(patches).not.toBeNull();
    expect(patches!.attempted).toBe(0);
  });
});
