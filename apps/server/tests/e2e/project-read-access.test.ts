import { branchIdOf, createOrg, seedUpdate } from "../helpers/e2e-org";
import { setupE2EWorker } from "../helpers/e2e-worker-pool";

const { get, patch, post } = setupE2EWorker();

// Branches, channels and updates of a project are for its members: belonging to
// the organization is not enough, and neither is a robot of another project.
describe("Read access to a project's branches, channels and updates", () => {
  const headers: Record<string, Record<string, string>> = {};
  let paths: readonly string[];

  beforeAll(async () => {
    const org = await createOrg("read-access");
    const foreign = await createOrg("read-access-foreign");
    const projectId = await org.createProject("read-access-app");
    const otherProjectId = await org.createProject("read-access-other");
    const mainId = await branchIdOf(projectId, "preview");
    const channel = await post(
      "/api/channels",
      { projectId, name: "qa", branchId: mainId },
      org.owner,
    );
    const { id: channelId } = await channel.json();

    const robot = await post(
      "/api/robot-accounts",
      {
        name: "other-ci",
        projectId: otherProjectId,
        role: "maintainer",
        publicKey: "age1e2ereadaccess",
        fingerprint: "SHA256:e2e-read-access",
      },
      org.owner,
    );
    expect(robot.status).toBe(201);
    const { bearerSecret } = await robot.json();

    headers["a member without a role"] = await org.join("none");
    headers["a robot of another project"] = { authorization: `Bearer ${bearerSecret}` };
    headers["a reporter of the project"] = await org.join("reporter", {
      projectId,
      role: "reporter",
    });
    headers["a reporter of all projects"] = await org.join("all", { role: "reporter" });
    headers["the owner of another organization"] = foreign.owner;

    paths = [
      `/api/branches?projectId=${projectId}`,
      `/api/channels?projectId=${projectId}`,
      `/api/channels/${channelId}`,
      `/api/channels/${channelId}/compatible-builds`,
      `/api/updates?projectId=${projectId}`,
    ];
  });

  it.each([
    ["a member without a role", 403],
    ["a robot of another project", 403],
    ["a reporter of the project", 200],
    ["a reporter of all projects", 200],
    ["the owner of another organization", 404],
  ] as const)("answers %s with %i on all five reads", async (who, status) => {
    const responses = await Promise.all(paths.map(async (path) => get(path, headers[who])));
    expect(responses.map((response) => response.status)).toStrictEqual(paths.map(() => status));
  });
});

describe("What a member learns about a project they have no role on", () => {
  it("lists the memberships of the projects the caller can read", async () => {
    const org = await createOrg("memberships");
    const visible = await org.createProject("visible");
    const hidden = await org.createProject("hidden");
    const maintainer = await org.join("max", { role: "maintainer", projectId: hidden });
    const reporter = await org.join("reader", { role: "reporter", projectId: visible });
    const everywhere = await org.join("everywhere", { role: "reporter" });
    const outsider = await org.join("outsider");
    const robot = await post(
      "/api/robot-accounts",
      {
        name: "ci",
        projectId: visible,
        role: "reporter",
        publicKey: "age1e2ememberships",
        fingerprint: "SHA256:e2e-memberships",
      },
      org.owner,
    );
    const { bearerSecret } = await robot.json();

    const projectsSeenBy = async (actor: Record<string, string>) => {
      const response = await get("/api/members/project-memberships", actor);
      expect(response.status).toBe(200);
      const { items } = await response.json<{
        items: { principalId: string; projects: { projectName: string }[] }[];
      }>();
      // The people themselves are in the member directory, which is open to all.
      expect(items.map((item) => item.principalId).toSorted()).toStrictEqual([
        "memberships-member-everywhere",
        "memberships-member-max",
        "memberships-member-reader",
      ]);
      return items
        .flatMap((item) => item.projects.map((project) => project.projectName))
        .toSorted();
    };
    await expect(projectsSeenBy(org.owner)).resolves.toStrictEqual(["hidden", "visible"]);
    await expect(projectsSeenBy(everywhere)).resolves.toStrictEqual(["hidden", "visible"]);
    await expect(projectsSeenBy(maintainer)).resolves.toStrictEqual(["hidden"]);
    await expect(projectsSeenBy(reporter)).resolves.toStrictEqual(["visible"]);
    await expect(
      projectsSeenBy({ authorization: `Bearer ${bearerSecret}` }),
    ).resolves.toStrictEqual(["visible"]);
    await expect(projectsSeenBy(outsider)).resolves.toStrictEqual([]);
  });

  it("is refused without the names of its branches and channels", async () => {
    const org = await createOrg("refusals");
    const projectId = await org.createProject("app");
    const created = await post("/api/branches", { projectId, name: "secret-branch" }, org.owner);
    const { id: branchId } = await created.json();
    const channel = await post(
      "/api/channels",
      { projectId, name: "secret-channel", branchId },
      org.owner,
    );
    const { id: channelId } = await channel.json();
    await seedUpdate({ id: "refusals-update", branchId });

    const refusals = async (actor: Record<string, string>) => {
      const responses = [
        await get("/api/updates/refusals-update", actor),
        await patch(`/api/branches/${branchId}`, { name: "renamed" }, actor),
        await post(`/api/channels/${channelId}/pause`, {}, actor),
      ].filter((response) => response.status === 403);
      return Promise.all(
        responses.map(async (response) => {
          const { message } = await response.json<{ message: string }>();
          return message;
        }),
      );
    };
    await expect(refusals(await org.join("outsider"))).resolves.toStrictEqual([
      `Insufficient permission: update:read on project/${projectId}`,
      `Insufficient permission: branch:update on project/${projectId}`,
      `Insufficient permission: channel:update on project/${projectId}`,
    ]);
    // Whoever can read the project sees what exactly was refused.
    await expect(
      refusals(await org.join("reporter", { role: "reporter", projectId })),
    ).resolves.toStrictEqual([
      `Insufficient permission: branch:update on project/${projectId}/env/secret-branch`,
      `Insufficient permission: channel:update on project/${projectId}/env/secret-channel/channel/${channelId}`,
    ]);
  });
});
