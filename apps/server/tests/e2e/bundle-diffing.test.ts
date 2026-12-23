import { setupE2EWorker } from "../helpers/e2e-worker-pool";
import { seedD1 } from "../helpers/seed-d1";

const { get } = setupE2EWorker();

// -- Seed data ----------------------------------------------------------------

const seedSQL = `
INSERT INTO "organization" ("id", "name", "slug", "created_at")
VALUES ('org-bd-1', 'Bundle Diff Org', 'bd-org', '2024-01-01');

INSERT INTO "projects" ("id", "organization_id", "name", "slug", "created_at")
VALUES ('proj-bd-1', 'org-bd-1', 'BD Project', 'bd-app', '2024-01-01T00:00:00.000Z');

INSERT INTO "branches" ("id", "project_id", "name", "created_at")
VALUES ('branch-bd-1', 'proj-bd-1', 'main', '2024-01-01T00:00:00.000Z');

INSERT INTO "channels" ("id", "project_id", "name", "branch_id", "is_paused", "created_at")
VALUES ('chan-bd-prod', 'proj-bd-1', 'production', 'branch-bd-1', 0, '2024-01-01T00:00:00.000Z');

-- Assets for update-1 (old) and update-2 (new)
INSERT INTO "assets" ("hash", "content_type", "file_ext", "byte_size", "r2_key", "content_checksum", "created_at")
VALUES ('launch-hash-old', 'application/javascript', 'js', 2048, 'assets/launch-hash-old', 'checksum-of-launch-hash-old', '2024-01-10T00:00:00.000Z');

INSERT INTO "assets" ("hash", "content_type", "file_ext", "byte_size", "r2_key", "content_checksum", "created_at")
VALUES ('launch-hash-new', 'application/javascript', 'js', 2200, 'assets/launch-hash-new', 'checksum-of-launch-hash-new', '2024-01-20T00:00:00.000Z');

INSERT INTO "assets" ("hash", "content_type", "file_ext", "byte_size", "r2_key", "created_at")
VALUES ('img-asset-1', 'image/png', 'png', 1024, 'assets/img-asset-1', '2024-01-10T00:00:00.000Z');

-- Update 1 (old): first update on this branch/platform/runtimeVersion
INSERT INTO "updates" ("id", "branch_id", "runtime_version", "platform", "message", "metadata_json", "group_id", "is_rollback", "created_at")
VALUES ('update-bd-1', 'branch-bd-1', '10.0.0', 'ios', 'first update', '{}', 'group-bd-1', 0, '2024-01-15T10:00:00.000Z');

INSERT INTO "update_assets" ("update_id", "asset_key", "asset_hash", "is_launch")
VALUES ('update-bd-1', 'bundle', 'launch-hash-old', 1);

INSERT INTO "update_assets" ("update_id", "asset_key", "asset_hash", "is_launch")
VALUES ('update-bd-1', 'logo.png', 'img-asset-1', 0);

-- Update 2 (new): second update, newer
INSERT INTO "updates" ("id", "branch_id", "runtime_version", "platform", "message", "metadata_json", "group_id", "is_rollback", "created_at")
VALUES ('update-bd-2', 'branch-bd-1', '10.0.0', 'ios', 'second update', '{}', 'group-bd-2', 0, '2024-01-20T10:00:00.000Z');

INSERT INTO "update_assets" ("update_id", "asset_key", "asset_hash", "is_launch")
VALUES ('update-bd-2', 'bundle', 'launch-hash-new', 1);

INSERT INTO "update_assets" ("update_id", "asset_key", "asset_hash", "is_launch")
VALUES ('update-bd-2', 'logo.png', 'img-asset-1', 0);

-- Update 3 + 4: on a different runtimeVersion, manifest resolution should still be normal
INSERT INTO "assets" ("hash", "content_type", "file_ext", "byte_size", "r2_key", "content_checksum", "created_at")
VALUES ('launch-hash-v11-old', 'application/javascript', 'js', 1500, 'assets/launch-hash-v11-old', 'checksum-of-launch-hash-v11-old', '2024-02-01T00:00:00.000Z');

INSERT INTO "assets" ("hash", "content_type", "file_ext", "byte_size", "r2_key", "content_checksum", "created_at")
VALUES ('launch-hash-v11-new', 'application/javascript', 'js', 1800, 'assets/launch-hash-v11-new', 'checksum-of-launch-hash-v11-new', '2024-02-10T00:00:00.000Z');

INSERT INTO "updates" ("id", "branch_id", "runtime_version", "platform", "message", "metadata_json", "group_id", "is_rollback", "created_at")
VALUES ('update-bd-v11-1', 'branch-bd-1', '11.0.0', 'ios', 'v11 first', '{}', 'group-bd-v11-1', 0, '2024-02-01T10:00:00.000Z');

INSERT INTO "update_assets" ("update_id", "asset_key", "asset_hash", "is_launch")
VALUES ('update-bd-v11-1', 'bundle', 'launch-hash-v11-old', 1);

INSERT INTO "updates" ("id", "branch_id", "runtime_version", "platform", "message", "metadata_json", "group_id", "is_rollback", "created_at")
VALUES ('update-bd-v11-2', 'branch-bd-1', '11.0.0', 'ios', 'v11 second', '{}', 'group-bd-v11-2', 0, '2024-02-10T10:00:00.000Z');

INSERT INTO "update_assets" ("update_id", "asset_key", "asset_hash", "is_launch")
VALUES ('update-bd-v11-2', 'bundle', 'launch-hash-v11-new', 1);
`;

beforeAll(async () => {
  await seedD1(seedSQL);
});

// -- Helpers ------------------------------------------------------------------

const manifestGet = async (projectId: string, headers: Record<string, string>) =>
  get(`/manifest/${projectId}`, headers);

const protocolHeaders = (overrides?: Record<string, string>) => ({
  "expo-protocol-version": "1",
  "expo-platform": "ios",
  "expo-runtime-version": "10.0.0",
  "expo-channel-name": "production",
  accept: "multipart/mixed",
  ...overrides,
});

interface MultipartPart {
  headers: Record<string, string>;
  body: string;
}

const parseMultipart = (contentType: string, rawBody: string): MultipartPart[] => {
  const boundaryMatch = /boundary=(?<boundary>[^\s;]+)/u.exec(contentType);
  const boundary = boundaryMatch?.groups?.["boundary"] ?? "";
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

const getManifestPart = async (response: Response) => {
  const parts = parseMultipart(response.headers.get("content-type")!, await response.text());
  const manifestPart = parts.find((part) =>
    part.headers["content-disposition"]?.includes('name="manifest"'),
  );
  expect(manifestPart).toBeDefined();
  return JSON.parse(manifestPart!.body) as {
    id: string;
    launchAsset: { hash: string; url: string };
  };
};

// -- Tests: the current update id never changes which update is served --------

describe("Manifest resolution with a current update id", () => {
  it.each([
    { name: "no current id", headers: {}, updateId: "update-bd-2", launch: "launch-hash-new" },
    {
      name: "an older current id",
      headers: { "expo-current-update-id": "update-bd-1" },
      updateId: "update-bd-2",
      launch: "launch-hash-new",
    },
    {
      name: "an older current id on another runtime version",
      headers: {
        "expo-runtime-version": "11.0.0",
        "expo-current-update-id": "update-bd-v11-1",
      },
      updateId: "update-bd-v11-2",
      launch: "launch-hash-v11-new",
    },
  ])("serves the latest update with $name", async ({ headers, updateId, launch }) => {
    const response = await manifestGet("proj-bd-1", protocolHeaders(headers));
    expect(response.status).toBe(200);

    const manifest = await getManifestPart(response);
    expect(manifest.id).toBe(updateId);
    expect(manifest.launchAsset.hash).toBe(`checksum-of-${launch}`);
    expect(new URL(manifest.launchAsset.url).pathname).toBe(
      `/manifest/proj-bd-1/bundle/${updateId}/${launch}`,
    );
  });

  it("returns 204 when the client is already on the latest update", async () => {
    const response = await manifestGet(
      "proj-bd-1",
      protocolHeaders({ "expo-current-update-id": "update-bd-2" }),
    );
    expect(response.status).toBe(204);
  });
});
