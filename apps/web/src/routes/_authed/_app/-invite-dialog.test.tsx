import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { mockFetch } from "../../../../tests/helpers/mock-fetch";
import { renderWithQuery } from "../../../../tests/helpers/render-with-query";
import { InviteDialog, RemoveDialog, buildInvitationPayload } from "./-invite-dialog";

import type { ProjectGrantDraft } from "./-invite-dialog";

// ── buildInvitationPayload (pure) ─────────────────────────────────

describe(buildInvitationPayload, () => {
  it("omits `projects` when no grant rows exist", () => {
    expect(buildInvitationPayload("a@b.co", "member", [])).toStrictEqual({
      email: "a@b.co",
      role: "member",
    });
  });

  it("drops draft rows where no project was picked", () => {
    const grants: ProjectGrantDraft[] = [
      { key: 1, projectId: null, role: "developer" },
      { key: 2, projectId: "proj-1", role: "maintainer" },
    ];
    expect(buildInvitationPayload("a@b.co", "member", grants)).toStrictEqual({
      email: "a@b.co",
      role: "member",
      projects: [{ projectId: "proj-1", role: "maintainer" }],
    });
  });

  it("sends an admin no grants — the role already maintains every project", () => {
    const grants: ProjectGrantDraft[] = [{ key: 1, projectId: "proj-1", role: "maintainer" }];
    expect(buildInvitationPayload("a@b.co", "admin", grants, "developer")).toStrictEqual({
      email: "a@b.co",
      role: "admin",
    });
  });

  it("omits `projects` entirely when every row is incomplete", () => {
    const grants: ProjectGrantDraft[] = [{ key: 1, projectId: null, role: "reporter" }];
    expect(buildInvitationPayload("a@b.co", "member", grants)).toStrictEqual({
      email: "a@b.co",
      role: "member",
    });
  });

  it("carries the org-wide all-projects role alongside per-project grants", () => {
    const grants: ProjectGrantDraft[] = [{ key: 1, projectId: "proj-1", role: "maintainer" }];
    expect(buildInvitationPayload("a@b.co", "member", grants, "developer")).toStrictEqual({
      email: "a@b.co",
      role: "member",
      projects: [{ projectId: "proj-1", role: "maintainer" }],
      allProjectsRole: "developer",
    });
  });

  it("omits `allProjectsRole` when the switch was left off", () => {
    expect(buildInvitationPayload("a@b.co", "member", [], null)).toStrictEqual({
      email: "a@b.co",
      role: "member",
    });
  });
});

// ── RemoveDialog ──────────────────────────────────────────────────

describe(RemoveDialog, () => {
  const setup = (isRemoving = false) => {
    const onClose = vi.fn<() => void>();
    const onConfirm = vi.fn<() => void>();
    const dialog = (memberName: string | null) => (
      <RemoveDialog
        memberName={memberName}
        onClose={onClose}
        onConfirm={onConfirm}
        isRemoving={isRemoving}
      />
    );
    const { rerender } = render(dialog("Ada Lovelace"));
    return { onClose, onConfirm, show: (name: string | null) => rerender(dialog(name)) };
  };

  it("names the member, also while it closes", () => {
    const { show } = setup();
    const question = "Remove Ada Lovelace from the organization? They lose access immediately.";
    // An `alertdialog`: a click outside does not dismiss it.
    const dialog = screen.getByRole("alertdialog", { name: "Remove member" });
    expect(dialog).toHaveTextContent(question);

    show(null);
    expect(dialog).toHaveTextContent(question);
  });

  it("asks before it removes, and can be called off", async () => {
    const { onClose, onConfirm } = setup();

    await userEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("does not send a second removal while the first runs", () => {
    setup(true);
    expect(screen.getByRole("button", { name: /Remove/u })).toBeDisabled();
  });
});

// ── InviteDialog ──────────────────────────────────────────────────

describe(InviteDialog, () => {
  const openDialog = async () => {
    const sent = vi.fn<(body: unknown) => void>();
    mockFetch({
      "GET /api/projects": () => Response.json({ items: [], total: 0, page: 1, limit: 100 }),
      "POST /api/invitations": async (request) => {
        sent(await request.json());
        return Response.json(
          {
            id: "inv-1",
            organizationId: "org-1",
            email: "new@example.com",
            role: "member",
            status: "pending",
            createdAt: "2026-01-01T00:00:00Z",
            expiresAt: "2026-01-08T00:00:00Z",
          },
          { status: 201 },
        );
      },
    });
    renderWithQuery(<InviteDialog orgId="org-1" isOwner canGrantAllProjects />);
    await userEvent.click(screen.getByRole("button", { name: "Invite member" }));
    return {
      sent,
      email: await screen.findByRole("textbox", { name: "Email address" }),
      send: screen.getByRole("button", { name: "Send invitation" }),
    };
  };

  it.each(["", "not-an-email"])("refuses %j as an address", async (value) => {
    const { email, send } = await openDialog();

    await userEvent.click(email);
    if (value !== "") {
      await userEvent.type(email, value);
    }
    await userEvent.tab();

    await expect(screen.findByText("Please enter a valid email")).resolves.toBeInTheDocument();
    expect(send).toBeDisabled();
  });

  it("invites as a member unless told otherwise, then closes", async () => {
    const { sent, email, send } = await openDialog();

    await userEvent.type(email, "new@example.com");
    await userEvent.click(send);

    await waitFor(() => {
      expect(sent).toHaveBeenCalledWith({ email: "new@example.com", role: "member" });
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });
});
