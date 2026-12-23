import { CreateInvitationBody } from "@better-update/api";
import { Exit, Schema } from "effect";

describe("CreateInvitationBody payload", () => {
  const decode = Schema.decodeUnknownExit(CreateInvitationBody);

  it("accepts an email-only payload (role defaults server-side)", () => {
    expect(Exit.isSuccess(decode({ email: "new@example.com" }))).toBe(true);
  });

  it("accepts member/admin roles and project grants", () => {
    const result = decode({
      email: "new@example.com",
      role: "admin",
      projects: [{ projectId: "p1", role: "developer" }],
    });
    expect(Exit.isSuccess(result)).toBe(true);
  });

  it("accepts an org-wide all-projects grant", () => {
    const result = decode({
      email: "new@example.com",
      allProjectsRole: "developer",
      projects: [{ projectId: "p1", role: "maintainer" }],
    });
    expect(Exit.isSuccess(result)).toBe(true);
  });

  it("rejects owner as an invitable role and unknown project roles", () => {
    expect(Exit.isFailure(decode({ email: "new@example.com", role: "owner" }))).toBe(true);
    expect(
      Exit.isFailure(
        decode({ email: "new@example.com", projects: [{ projectId: "p1", role: "admin" }] }),
      ),
    ).toBe(true);
    expect(Exit.isFailure(decode({ email: "new@example.com", allProjectsRole: "admin" }))).toBe(
      true,
    );
  });

  it("rejects malformed emails", () => {
    expect(Exit.isFailure(decode({ email: "not-an-email" }))).toBe(true);
  });
});
