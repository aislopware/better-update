import { boundProjectFields } from "./bound-projects";

import type { CurrentActor } from "../models";

const actor = (overrides: Partial<CurrentActor> = {}): CurrentActor => ({
  userId: "u1",
  organizationId: "org-1",
  memberId: "m1",
  role: "member",
  orgRole: "member",
  isOwner: false,
  projectRoles: { projA: "developer" },
  source: "session",
  transport: "cookie",
  cliSession: false,
  sessionId: "sess-test",
  actorEmail: "dev@example.com",
  isSuperadmin: false,
  robotId: null,
  ...overrides,
});

const binding = {
  projectIds: ["projA", "projB"],
  projects: [
    { id: "projA", name: "Alpha" },
    { id: "projB", name: "Beta" },
  ],
  allProjects: false,
};

describe(boundProjectFields, () => {
  it("names only the projects a member can read", () => {
    expect(boundProjectFields(actor(), binding).boundProjects).toStrictEqual([
      { id: "projA", name: "Alpha" },
    ]);
    expect(boundProjectFields(actor({ projectRoles: {} }), binding).boundProjects).toStrictEqual(
      [],
    );
  });

  it("names every bound project for an org admin and a superadmin", () => {
    expect(boundProjectFields(actor({ orgRole: "admin" }), binding).boundProjects).toStrictEqual(
      binding.projects,
    );
    expect(
      boundProjectFields(actor({ projectRoles: {}, isSuperadmin: true }), binding).boundProjects,
    ).toStrictEqual(binding.projects);
  });

  it("reports a credential without a binding as bound to nothing", () => {
    expect(boundProjectFields(actor(), undefined)).toStrictEqual({
      boundProjectIds: [],
      boundProjects: [],
      boundToAllProjects: false,
    });
  });
});
