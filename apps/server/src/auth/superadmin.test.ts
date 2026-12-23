import {
  isSuperadminEmail,
  isUnverifiedIdentity,
  mayCreateOrganization,
  newUserAccess,
  parseSuperadminEmails,
  roleIsSuperadmin,
} from "./superadmin";

describe(parseSuperadminEmails, () => {
  it("returns empty set for undefined or blank", () => {
    expect(parseSuperadminEmails(undefined).size).toBe(0);
    expect(parseSuperadminEmails("").size).toBe(0);
    expect(parseSuperadminEmails("  ").size).toBe(0);
  });

  it("splits, trims, lowercases and drops empties", () => {
    const set = parseSuperadminEmails(" Owner.One@Example.com , a@b.com ,,");
    expect([...set]).toStrictEqual(["owner.one@example.com", "a@b.com"]);
  });
});

describe(isSuperadminEmail, () => {
  const superadmins = parseSuperadminEmails("owner.one@example.com");

  it("matches case-insensitively after trimming", () => {
    expect(isSuperadminEmail("Owner.One@example.com", superadmins)).toBe(true);
    expect(isSuperadminEmail("  owner.one@example.com ", superadmins)).toBe(true);
  });

  it("rejects non-members and nullish", () => {
    expect(isSuperadminEmail("someone@else.com", superadmins)).toBe(false);
    expect(isSuperadminEmail(null, superadmins)).toBe(false);
    expect(isSuperadminEmail(undefined, superadmins)).toBe(false);
  });
});

describe(roleIsSuperadmin, () => {
  it("true when role list contains admin", () => {
    expect(roleIsSuperadmin("admin")).toBe(true);
    expect(roleIsSuperadmin("user,admin")).toBe(true);
    expect(roleIsSuperadmin(" admin , user ")).toBe(true);
  });

  it("false otherwise", () => {
    expect(roleIsSuperadmin("user")).toBe(false);
    expect(roleIsSuperadmin("administrator")).toBe(false);
    expect(roleIsSuperadmin(null)).toBe(false);
    expect(roleIsSuperadmin(undefined)).toBe(false);
  });
});

describe(mayCreateOrganization, () => {
  const approved = { approved: true, role: "user" };
  const unapproved = { approved: false, role: "user" };
  const superadmin = { approved: false, role: "admin" };

  it("lets any approved user or superadmin create by default", () => {
    expect(mayCreateOrganization(approved, undefined)).toBe(true);
    expect(mayCreateOrganization(approved, "approved")).toBe(true);
    expect(mayCreateOrganization(superadmin, "approved")).toBe(true);
    expect(mayCreateOrganization(unapproved, "approved")).toBe(false);
  });

  it("restricts creation to superadmins under the superadmin policy", () => {
    expect(mayCreateOrganization(approved, "superadmin")).toBe(false);
    expect(mayCreateOrganization(unapproved, " superadmin ")).toBe(false);
    expect(mayCreateOrganization(superadmin, "superadmin")).toBe(true);
    expect(mayCreateOrganization({ approved: true, role: "user,admin" }, "superadmin")).toBe(true);
  });
});

describe(newUserAccess, () => {
  const live = { superadminEmails: parseSuperadminEmails("owner@example.com"), testMode: false };
  const testing = { ...live, testMode: true };

  it("promotes a superadmin address the provider verified", () => {
    expect(newUserAccess({ email: "Owner@example.com", emailVerified: true }, live)).toStrictEqual({
      role: "admin",
      approved: true,
    });
  });

  it("does not promote a superadmin address nobody verified", () => {
    expect(newUserAccess({ email: "owner@example.com", emailVerified: false }, live)).toStrictEqual(
      {},
    );
    expect(newUserAccess({ email: "owner@example.com" }, live)).toStrictEqual({});
  });

  it("leaves an ordinary user unapproved", () => {
    expect(newUserAccess({ email: "user@example.com", emailVerified: true }, live)).toStrictEqual(
      {},
    );
  });

  it("approves everyone and promotes unverified superadmins in test mode", () => {
    expect(newUserAccess({ email: "user@example.com" }, testing)).toStrictEqual({ approved: true });
    expect(newUserAccess({ email: "owner@example.com" }, testing)).toStrictEqual({
      role: "admin",
      approved: true,
    });
  });
});

describe(isUnverifiedIdentity, () => {
  const unverified = { emailVerified: false };

  it.each(["create-user", "link-account"])("refuses %s with an unverified address", (action) => {
    expect(isUnverifiedIdentity(unverified, { method: "oauth", action })).toBe(true);
    expect(isUnverifiedIdentity({}, { method: "oauth", action })).toBe(true);
    expect(isUnverifiedIdentity({ emailVerified: true }, { method: "oauth", action })).toBe(false);
  });

  it("lets an existing user sign in", () => {
    expect(isUnverifiedIdentity(unverified, { method: "oauth", action: "sign-in" })).toBe(false);
  });

  it("does not apply to email/password", () => {
    expect(
      isUnverifiedIdentity(unverified, { method: "email-password", action: "create-user" }),
    ).toBe(false);
  });
});
