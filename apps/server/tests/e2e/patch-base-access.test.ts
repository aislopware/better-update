import { env } from "cloudflare:workers";

import { branchIdOf, createOrg, seedUpdate } from "../helpers/e2e-org";
import { setupE2EWorker, statusOf } from "../helpers/e2e-worker-pool";

const { get, post } = setupE2EWorker();

// The CLI asks which updates it may diff a new bundle against. The answer names
// each update's launch asset, whose hash is its download path on the asset CDN.
describe("GET /api/updates/patch-bases", () => {
  let ours: Awaited<ReturnType<typeof createOrg>>;
  let theirs: Awaited<ReturnType<typeof createOrg>>;
  let ourProject: string;
  let ourBranch: string;
  let ourOtherBranch: string;
  let theirBranch: string;

  const bases = async (projectId: string, selector: string, actor: { cookie: string }) =>
    get(
      `/api/updates/patch-bases?projectId=${projectId}&${selector}&runtimeVersion=1.0.0&platform=ios`,
      actor,
    );

  beforeAll(async () => {
    ours = await createOrg("patch-ours");
    theirs = await createOrg("patch-theirs");
    ourProject = await ours.createProject("app");
    ourBranch = await branchIdOf(ourProject, "production");
    await seedUpdate({ id: "ours-ota", branchId: ourBranch });
    ourOtherBranch = await branchIdOf(await ours.createProject("other"), "production");
    theirBranch = await branchIdOf(await theirs.createProject("app"), "production");
    const createdAt = "2025-01-01T00:00:00.000Z";
    await seedUpdate({ id: "ours-embedded", branchId: ourBranch, createdAt });
    await seedUpdate({ id: "other-embedded", branchId: ourOtherBranch, createdAt });
    await seedUpdate({ id: "theirs-embedded", branchId: theirBranch, createdAt });
    await env.DB.prepare(
      `UPDATE "updates" SET "is_embedded" = 1 WHERE "id" LIKE '%-embedded'`,
    ).run();
  });

  it("lists the recent updates and the embedded baseline of a branch or channel", async () => {
    const listed = async (selector: string) => {
      const response = await bases(ourProject, selector, ours.owner);
      expect(response.status).toBe(200);
      const rows = await response.json<{ updateId: string }[]>();
      return rows.map((row) => row.updateId);
    };
    const expected = ["ours-ota", "ours-embedded"];
    await expect(listed(`branchId=${ourBranch}`)).resolves.toStrictEqual(expected);
    await expect(listed("channel=production")).resolves.toStrictEqual(expected);
    await expect(statusOf(bases(ourProject, "limit=5", ours.owner))).resolves.toBe(400);
  });

  it("is for members of the project", async () => {
    const outsider = await ours.join("outsider");
    const reporter = await ours.join("reporter", { role: "reporter", projectId: ourProject });
    const selector = `branchId=${ourBranch}`;
    await expect(statusOf(bases(ourProject, selector, outsider))).resolves.toBe(403);
    await expect(statusOf(bases(ourProject, selector, reporter))).resolves.toBe(200);
    await expect(statusOf(bases(ourProject, selector, theirs.owner))).resolves.toBe(404);
  });

  // A refusal that named the branch would tell its name to anybody who has its id.
  it("answers for a branch of another project as for one that does not exist", async () => {
    const outsider = await ours.join("branch-outsider");
    const reporter = await ours.join("branch-reporter", {
      role: "reporter",
      projectId: ourProject,
    });
    const branchIds = [theirBranch, ourOtherBranch, crypto.randomUUID()];
    const answers = await Promise.all(
      [outsider, reporter, ours.owner].flatMap((actor) =>
        branchIds.map(async (branchId) => {
          const response = await bases(ourProject, `branchId=${branchId}`, actor);
          const { message } = await response.json();
          return `${response.status} ${message}`;
        }),
      ),
    );
    expect(answers).toStrictEqual(answers.map(() => "404 Branch not found"));
  });
});

describe("POST /api/assets/patch-upload", () => {
  it("signs an upload only for a publisher of the project", async () => {
    const org = await createOrg("patch-upload");
    const foreign = await createOrg("patch-upload-foreign");
    const projectId = await org.createProject("app");
    const body = {
      projectId,
      runtimeVersion: "1.0.0",
      platform: "ios",
      fromUpdateId: crypto.randomUUID(),
      toUpdateId: crypto.randomUUID(),
    };
    const upload = async (payload: typeof body, actor: { cookie: string }) =>
      post("/api/assets/patch-upload", payload, actor);

    const developer = await org.join("developer", { role: "developer", projectId });
    const reporter = await org.join("reporter", { role: "reporter", projectId });
    await expect(statusOf(upload(body, reporter))).resolves.toBe(403);
    await expect(statusOf(upload(body, foreign.owner))).resolves.toBe(404);
    await expect(
      statusOf(upload({ ...body, toUpdateId: body.fromUpdateId }, developer)),
    ).resolves.toBe(400);
    await expect(
      statusOf(upload({ ...body, runtimeVersion: "../../assets" }, developer)),
    ).resolves.toBe(400);
    const signed = await upload(body, developer);
    expect(signed.status).toBe(201);
    const { key } = await signed.json();
    expect(key).toBe(
      `patches/${projectId}/1.0.0/ios/${body.fromUpdateId}__${body.toUpdateId}.bsdiff`,
    );
  });
});
