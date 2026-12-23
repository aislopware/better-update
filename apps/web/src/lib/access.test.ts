import { meQueryOptions } from "@better-update/api-client/react";
import { QueryClient } from "@tanstack/react-query";
import { isRedirect } from "@tanstack/react-router";

import type { MeResult } from "@better-update/api-client/react";

import { assertCapability, canCreateOrganization } from "./access";

describe(canCreateOrganization, () => {
  const approved = { approved: true, role: "user" };
  const unapproved = { approved: false, role: "user" };
  const superadmin = { approved: false, role: "admin" };

  it("lets any approved user or superadmin create under the approved policy", () => {
    expect(canCreateOrganization(approved, "approved")).toBe(true);
    expect(canCreateOrganization(superadmin, "approved")).toBe(true);
    expect(canCreateOrganization(unapproved, "approved")).toBe(false);
  });

  it("restricts creation to superadmins under the superadmin policy", () => {
    expect(canCreateOrganization(approved, "superadmin")).toBe(false);
    expect(canCreateOrganization(superadmin, "superadmin")).toBe(true);
  });
});

describe(assertCapability, () => {
  // Only the capability is read here; the rest of the answer does not matter.
  const me = (canViewAuditLog: boolean) => ({ canViewAuditLog }) as MeResult;

  it("reads the capabilities of the organization it is asked about", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(meQueryOptions("org-1").queryKey, me(false));
    queryClient.setQueryData(meQueryOptions("org-2").queryKey, me(true));

    await expect(
      assertCapability(queryClient, "org-2", "canViewAuditLog"),
    ).resolves.toBeUndefined();
    await expect(assertCapability(queryClient, "org-1", "canViewAuditLog")).rejects.toSatisfy(
      isRedirect,
    );
  });
});
