import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { MemberProjectMembershipsItem } from "@better-update/api-client/react";
import type { SortingState } from "@tanstack/react-table";

import { makeInvitation, makeMember } from "../../../../tests/helpers/fixtures";
import { renderWithQuery } from "../../../../tests/helpers/render-with-query";
import { MembersTableView } from "./-members-table";

const noopSorting: SortingState = [];
const noopOnSortingChange = () => {};

const ownerMember = makeMember({
  id: "member-owner",
  userId: "user-owner",
  role: "owner",
  user: { id: "user-owner", name: "Alice Owner", email: "alice@example.com" },
});

// Post-collapse, every non-owner member is role "member". `user-capable` is a
// role-"member" principal who holds member-management capability (capability
// flows in via the per-action `canRemoveMembers` flag, NOT a role).
const capableMember = makeMember({
  id: "member-capable",
  userId: "user-capable",
  role: "member",
  user: { id: "user-capable", name: "Bob Capable", email: "bob@example.com" },
});

const regularMember = makeMember({
  id: "member-regular",
  userId: "user-regular",
  role: "member",
  user: { id: "user-regular", name: "Carol Member", email: "carol@example.com" },
});

const allMembers = [ownerMember, capableMember, regularMember];

const adminMember = makeMember({
  id: "member-admin",
  userId: "user-admin",
  role: "admin",
  user: { id: "user-admin", name: "Dave Admin", email: "dave@example.com" },
});

describe(MembersTableView, () => {
  const onRemove = vi.fn<(memberId: string) => void>();
  const onLeave = vi.fn<(memberId: string) => void>();
  const onCancelInvitation = vi.fn<(invitationId: string) => Promise<void>>(async () => {});
  const onRoleChange = vi.fn<(memberId: string, role: "admin" | "member") => void>();

  it("renders member rows with name, email, role, and status", () => {
    renderWithQuery(
      <MembersTableView
        members={allMembers}
        invitations={[]}
        sorting={noopSorting}
        onSortingChange={noopOnSortingChange}
        onRemove={onRemove}
        onCancelInvitation={onCancelInvitation}
        onRoleChange={onRoleChange}
        currentUserId="user-owner"
        canRemoveMembers
      />,
    );

    expect(screen.getByText("Alice Owner")).toBeInTheDocument();
    expect(screen.getByText("alice@example.com")).toBeInTheDocument();
    // The role column reads the role as words where it cannot be changed.
    expect(screen.getByText("Owner")).toBeInTheDocument();

    expect(screen.getByText("Bob Capable")).toBeInTheDocument();
    expect(screen.getByText("bob@example.com")).toBeInTheDocument();

    expect(screen.getByText("Carol Member")).toBeInTheDocument();
    expect(screen.getByText("carol@example.com")).toBeInTheDocument();
    // Two non-owner members → two "Member" role cells. The third "Member" match
    // is the name-column header (a <th>); keep only matches inside a body cell
    // (<td>) so we count the in-row roles, not the header.
    const memberRoleCells = screen
      .getAllByText("Member")
      .filter((node) => node.closest("td") !== null);
    expect(memberRoleCells).toHaveLength(2);

    expect(screen.getAllByText("Active")).toHaveLength(allMembers.length);
  });

  it("capable actor sees action buttons for non-owner members", () => {
    renderWithQuery(
      <MembersTableView
        members={allMembers}
        invitations={[]}
        sorting={noopSorting}
        onSortingChange={noopOnSortingChange}
        onRemove={onRemove}
        onCancelInvitation={onCancelInvitation}
        onRoleChange={onRoleChange}
        currentUserId="user-owner"
        canRemoveMembers
      />,
    );

    const actionButtons = screen.getAllByRole("button", { name: /^Actions for / });
    expect(actionButtons).toHaveLength(2);
  });

  it("never renders actions for a sole owner's row", () => {
    renderWithQuery(
      <MembersTableView
        members={[ownerMember]}
        invitations={[]}
        sorting={noopSorting}
        onSortingChange={noopOnSortingChange}
        onRemove={onRemove}
        onCancelInvitation={onCancelInvitation}
        onRoleChange={onRoleChange}
        onLeave={onLeave}
        currentUserId="user-owner"
        canRemoveMembers
        canRemoveAdmins
        canManageProjects
      />,
    );

    // Sortable column headers render dropdown buttons, so scope the assertion
    // to row action menus ("Actions for <name>").
    expect(screen.queryByRole("button", { name: /actions/i })).not.toBeInTheDocument();
  });

  it("one of two owners can only leave, and has no actions on the other", async () => {
    const user = userEvent.setup();
    const otherOwner = makeMember({
      id: "member-owner-2",
      userId: "user-owner-2",
      role: "owner",
      user: { id: "user-owner-2", name: "Erin Owner", email: "erin@example.com" },
    });
    renderWithQuery(
      <MembersTableView
        members={[ownerMember, otherOwner]}
        invitations={[]}
        sorting={noopSorting}
        onSortingChange={noopOnSortingChange}
        onRemove={onRemove}
        onCancelInvitation={onCancelInvitation}
        onRoleChange={onRoleChange}
        onLeave={onLeave}
        currentUserId="user-owner"
        canRemoveMembers
        canRemoveAdmins
        canManageProjects
        canOwnerLeave
      />,
    );

    // `getByRole` also proves the other owner's row has no menu.
    await user.click(screen.getByRole("button", { name: /^Actions for / }));
    await expect(screen.findAllByRole("menuitem")).resolves.toHaveLength(1);
    await user.click(screen.getByRole("menuitem", { name: "Leave organization" }));
    expect(onLeave).toHaveBeenCalledWith("member-owner");
  });

  it("an actor with no member-management capability can only leave", async () => {
    const user = userEvent.setup();
    renderWithQuery(
      <MembersTableView
        members={allMembers}
        invitations={[]}
        sorting={noopSorting}
        onSortingChange={noopOnSortingChange}
        onRemove={onRemove}
        onCancelInvitation={onCancelInvitation}
        onRoleChange={onRoleChange}
        onLeave={onLeave}
        currentUserId="user-regular"
        canRemoveMembers={false}
      />,
    );

    const [ownActions, ...others] = screen.getAllByRole("button", { name: /^Actions for / });
    expect(others).toHaveLength(0);
    await user.click(ownActions!);
    await expect(screen.findAllByRole("menuitem")).resolves.toHaveLength(1);
    await user.click(screen.getByRole("menuitem", { name: "Leave organization" }));
    expect(onLeave).toHaveBeenCalledWith("member-regular");
  });

  it("a capable non-owner is never offered to remove themselves", () => {
    renderWithQuery(
      <MembersTableView
        members={allMembers}
        invitations={[]}
        sorting={noopSorting}
        onSortingChange={noopOnSortingChange}
        onRemove={onRemove}
        onCancelInvitation={onCancelInvitation}
        onRoleChange={onRoleChange}
        currentUserId="user-capable"
        canRemoveMembers
      />,
    );

    // Without a way to leave, only the OTHER non-owner member has a menu.
    const actionButtons = screen.getAllByRole("button", { name: /^Actions for / });
    expect(actionButtons).toHaveLength(1);
  });

  it("a capable non-owner can Remove a different non-owner member", async () => {
    const user = userEvent.setup();
    renderWithQuery(
      <MembersTableView
        members={allMembers}
        invitations={[]}
        sorting={noopSorting}
        onSortingChange={noopOnSortingChange}
        onRemove={onRemove}
        onCancelInvitation={onCancelInvitation}
        onRoleChange={onRoleChange}
        currentUserId="user-capable"
        canRemoveMembers
      />,
    );

    // The only menu is the OTHER non-owner member (Carol) — Remove is available there.
    const actionButtons = screen.getAllByRole("button", { name: /^Actions for / });
    await user.click(actionButtons[0]!);
    await user.click(await screen.findByRole("menuitem", { name: /remove member/i }));

    expect(onRemove).toHaveBeenCalledWith("member-regular");
  });

  it.each([
    { canRemoveAdmins: false, menus: ["Actions for Carol Member"] },
    { canRemoveAdmins: true, menus: ["Actions for Dave Admin", "Actions for Carol Member"] },
  ])("offers to remove an admin: $canRemoveAdmins", ({ canRemoveAdmins, menus }) => {
    renderWithQuery(
      <MembersTableView
        members={[adminMember, regularMember]}
        invitations={[]}
        sorting={noopSorting}
        onSortingChange={noopOnSortingChange}
        onRemove={onRemove}
        onCancelInvitation={onCancelInvitation}
        onRoleChange={onRoleChange}
        currentUserId="user-capable"
        canRemoveMembers
        canRemoveAdmins={canRemoveAdmins}
      />,
    );

    expect(
      screen
        .getAllByRole("button", { name: /^Actions for / })
        .map((button) => button.getAttribute("aria-label")),
    ).toStrictEqual(menus);
  });

  it("shows an invitation past its deadline as expired, not as pending", () => {
    renderWithQuery(
      <MembersTableView
        members={[]}
        invitations={[makeInvitation({ expiresAt: new Date("2020-01-01") })]}
        sorting={noopSorting}
        onSortingChange={noopOnSortingChange}
        onRemove={onRemove}
        onCancelInvitation={onCancelInvitation}
        onRoleChange={onRoleChange}
        currentUserId="user-owner"
        canRemoveMembers
      />,
    );

    // Once as the status, once in place of the deadline.
    expect(screen.getAllByText("Expired")).toHaveLength(2);
    expect(screen.queryByText("Pending")).not.toBeInTheDocument();
  });

  it("renders invitation rows with email, status, and expiry", () => {
    const invitation = makeInvitation({
      email: "new-hire@example.com",
      role: "member",
      expiresAt: new Date("2099-06-15"),
    });

    renderWithQuery(
      <MembersTableView
        members={[]}
        invitations={[invitation]}
        sorting={noopSorting}
        onSortingChange={noopOnSortingChange}
        onRemove={onRemove}
        onCancelInvitation={onCancelInvitation}
        onRoleChange={onRoleChange}
        currentUserId="user-owner"
        canRemoveMembers
      />,
    );

    expect(screen.getByText("new-hire@example.com")).toBeInTheDocument();
    expect(screen.getByText("Pending")).toBeInTheDocument();
    expect(screen.getByText(/^Expires/)).toBeInTheDocument();
  });

  it("without canEditOrgRoles every row shows its role as text, no selects", () => {
    renderWithQuery(
      <MembersTableView
        members={[ownerMember, adminMember, regularMember]}
        invitations={[]}
        sorting={noopSorting}
        onSortingChange={noopOnSortingChange}
        onRemove={onRemove}
        onCancelInvitation={onCancelInvitation}
        onRoleChange={onRoleChange}
        currentUserId="user-regular"
        canRemoveMembers={false}
        canEditOrgRoles={false}
      />,
    );

    expect(screen.getByText("Owner")).toBeInTheDocument();
    expect(screen.getByText("Admin")).toBeInTheDocument();
    expect(screen.queryByLabelText(/change role for/i)).not.toBeInTheDocument();
  });

  it("with canEditOrgRoles non-owner rows render a role select; the owner row stays text", () => {
    renderWithQuery(
      <MembersTableView
        members={[ownerMember, adminMember, regularMember]}
        invitations={[]}
        sorting={noopSorting}
        onSortingChange={noopOnSortingChange}
        onRemove={onRemove}
        onCancelInvitation={onCancelInvitation}
        onRoleChange={onRoleChange}
        currentUserId="user-owner"
        canRemoveMembers
        canEditOrgRoles
      />,
    );

    expect(screen.getByLabelText("Change role for Dave Admin")).toBeInTheDocument();
    expect(screen.getByLabelText("Change role for Carol Member")).toBeInTheDocument();
    // Owner rows are never editable here (owner transfer is a separate flow).
    expect(screen.queryByLabelText("Change role for Alice Owner")).not.toBeInTheDocument();
    expect(screen.getByText("Owner")).toBeInTheDocument();
  });

  it("selecting a new role calls onRoleChange with the member id", async () => {
    const user = userEvent.setup();
    renderWithQuery(
      <MembersTableView
        members={[ownerMember, regularMember]}
        invitations={[]}
        sorting={noopSorting}
        onSortingChange={noopOnSortingChange}
        onRemove={onRemove}
        onCancelInvitation={onCancelInvitation}
        onRoleChange={onRoleChange}
        currentUserId="user-owner"
        canRemoveMembers
        canEditOrgRoles
      />,
    );

    await user.click(screen.getByLabelText("Change role for Carol Member"));
    await user.click(await screen.findByRole("option", { name: "Admin" }));

    expect(onRoleChange).toHaveBeenCalledWith("member-regular", "admin");
  });

  it("owner and admin rows show the implicit All-projects badge, never a manage button", () => {
    renderWithQuery(
      <MembersTableView
        members={[ownerMember, adminMember]}
        invitations={[]}
        sorting={noopSorting}
        onSortingChange={noopOnSortingChange}
        onRemove={onRemove}
        onCancelInvitation={onCancelInvitation}
        onRoleChange={onRoleChange}
        currentUserId="user-owner"
        canRemoveMembers
        canManageProjects
      />,
    );

    expect(screen.getAllByText("All projects · Implicit maintainer")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Manage projects" })).not.toBeInTheDocument();
  });

  it("member rows name their projects, or say the org-wide role that covers them all", () => {
    const membershipsByPrincipal = new Map<string, MemberProjectMembershipsItem>([
      [
        "member-capable",
        {
          principalId: "member-capable",
          allProjectsRole: "developer",
          projects: [],
        },
      ],
      [
        "member-regular",
        {
          principalId: "member-regular",
          allProjectsRole: null,
          projects: [{ projectId: "proj-1", projectName: "App One", role: "maintainer" }],
        },
      ],
    ]);

    renderWithQuery(
      <MembersTableView
        members={allMembers}
        invitations={[]}
        sorting={noopSorting}
        onSortingChange={noopOnSortingChange}
        onRemove={onRemove}
        onCancelInvitation={onCancelInvitation}
        onRoleChange={onRoleChange}
        currentUserId="user-owner"
        canRemoveMembers
        membershipsByPrincipal={membershipsByPrincipal}
      />,
    );

    // An org-wide grant collapses to one line naming the role it grants;
    // explicit memberships list the project names instead.
    expect(screen.getByText("All projects · Developer")).toBeInTheDocument();
    expect(screen.getByText("App One")).toBeInTheDocument();
    // The owner is an implicit maintainer, so that row never consults a summary.
    expect(screen.getByText("All projects · Implicit maintainer")).toBeInTheDocument();
  });

  it("canManageProjects offers Manage projects in a plain member's row menu", async () => {
    const user = userEvent.setup();
    renderWithQuery(
      <MembersTableView
        members={[ownerMember, regularMember, adminMember]}
        invitations={[]}
        sorting={noopSorting}
        onSortingChange={noopOnSortingChange}
        onRemove={onRemove}
        onCancelInvitation={onCancelInvitation}
        onRoleChange={onRoleChange}
        currentUserId="user-owner"
        canRemoveMembers
        canRemoveAdmins
        canManageProjects
      />,
    );

    // A sole owner's row has no menu, so only the member and the admin do; of
    // those, the admin is an implicit maintainer with no memberships to edit.
    const [memberMenu, adminMenu] = screen.getAllByRole("button", { name: /^Actions for / });
    await user.click(memberMenu!);
    await expect(
      screen.findByRole("menuitem", { name: /manage projects/i }),
    ).resolves.toBeInTheDocument();

    await user.keyboard("{Escape}");
    await user.click(adminMenu!);
    await expect(
      screen.findByRole("menuitem", { name: /remove member/i }),
    ).resolves.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /manage projects/i })).not.toBeInTheDocument();
  });

  it("cancel invitation menu item calls onCancelInvitation with invitation id", async () => {
    const user = userEvent.setup();
    const invitation = makeInvitation({ id: "inv-42" });

    renderWithQuery(
      <MembersTableView
        members={[]}
        invitations={[invitation]}
        sorting={noopSorting}
        onSortingChange={noopOnSortingChange}
        onRemove={onRemove}
        onCancelInvitation={onCancelInvitation}
        onRoleChange={onRoleChange}
        currentUserId="user-owner"
        canRemoveMembers
      />,
    );

    await user.click(screen.getByRole("button", { name: "Actions for invited@example.com" }));
    await user.click(await screen.findByRole("menuitem", { name: /cancel invitation/i }));

    expect(onCancelInvitation).toHaveBeenCalledWith("inv-42");
  });
});
