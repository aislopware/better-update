import { setTimeout as sleep } from "node:timers/promises";

import { environmentsQueryOptions } from "@better-update/api-client/react";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { ReactElement } from "react";

import { makeBranch, makeProject } from "../../../../tests/helpers/fixtures";
import { mockFetch } from "../../../../tests/helpers/mock-fetch";
import { renderWithQuery } from "../../../../tests/helpers/render-with-query";
import { InviteDialog } from "./-invite-dialog";
import { InviteDeviceDialog } from "./apple-devices/-invite-dialog";
import { EnvironmentsManager } from "./environment-variables/-environments-manager";
import { CreateBranchDialog } from "./projects/$projectSlug/-create-branch-dialog";
import { CreateProjectDialog } from "./projects/-create-dialog";

const CREATED_AT = "2026-01-01T00:00:00.000Z";

const DIALOGS: readonly {
  readonly opens: string;
  readonly ui: ReactElement;
  readonly field: string | RegExp;
  readonly texts: readonly [string, string];
  readonly submit: string;
  readonly request: string;
  readonly answer: unknown;
}[] = [
  {
    opens: "Create project",
    ui: <CreateProjectDialog orgId="org-1" />,
    field: "Project name",
    texts: ["First app", "Second app"],
    submit: "Create project",
    request: "POST /api/projects",
    answer: makeProject({ name: "First app" }),
  },
  {
    opens: "Invite member",
    ui: <InviteDialog orgId="org-1" isOwner canGrantAllProjects />,
    field: "Email address",
    texts: ["first@example.com", "second@example.com"],
    submit: "Send invitation",
    request: "POST /api/invitations",
    answer: {
      id: "invitation-1",
      email: "first@example.com",
      role: "member",
      status: "pending",
      expiresAt: CREATED_AT,
      createdAt: CREATED_AT,
    },
  },
  {
    opens: "Create branch",
    ui: <CreateBranchDialog orgId="org-1" projectId="proj-1" />,
    field: "Branch name",
    texts: ["first", "second"],
    submit: "Create branch",
    request: "POST /api/branches",
    answer: makeBranch({ name: "first" }),
  },
  {
    opens: "Add environment",
    ui: <EnvironmentsManager orgId="org-1" />,
    field: "Environment name",
    texts: ["first", "second"],
    submit: "Create environment",
    request: "POST /api/environments",
    answer: {
      id: "env-1",
      organizationId: "org-1",
      name: "first",
      isBuiltin: false,
      protected: false,
      createdAt: CREATED_AT,
    },
  },
  {
    opens: "Invite link",
    ui: <InviteDeviceDialog orgId="org-1" />,
    field: /^Device name/u,
    texts: ["First phone", "Second phone"],
    submit: "Generate link",
    request: "POST /api/devices/registration-requests",
    answer: {
      id: "request-1",
      organizationId: "org-1",
      deviceNameHint: "First phone",
      deviceClassHint: null,
      appleTeamId: null,
      url: "https://updates.example.com/register-device/token",
      expiresAt: CREATED_AT,
      createdAt: CREATED_AT,
      consumedAt: null,
      consumedDeviceId: null,
    },
  },
];

describe("a dialog opened again while its first request still runs", () => {
  it.each(DIALOGS)(
    "$opens keeps what is typed when the first answer arrives",
    async ({ opens, ui, field, texts: [first, second], submit, request, answer }) => {
      const held = Promise.withResolvers<Response>();
      const sent = vi.fn<() => void>();
      mockFetch({
        [request]: async () => {
          sent();
          return held.promise;
        },
      });
      const user = userEvent.setup();
      const { queryClient } = renderWithQuery(ui, {
        seedCache: [
          [environmentsQueryOptions("org-1").queryKey, { items: [] }],
          [["org", "org-1", "apple-teams"], { items: [] }],
        ],
      });

      await user.click(screen.getByRole("button", { name: opens }));
      await user.type(await screen.findByLabelText(field), first);
      await user.click(screen.getAllByRole("button", { name: submit }).at(-1)!);
      await waitFor(() => {
        expect(sent).toHaveBeenCalledTimes(1);
      });
      await user.keyboard("{Escape}");
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      });

      await user.click(screen.getByRole("button", { name: opens }));
      await user.type(await screen.findByLabelText(field), second);
      held.resolve(Response.json(answer, { status: 201 }));
      await waitFor(() => {
        expect(queryClient.getMutationCache().getAll()[0]?.state.status).toBe("success");
      });
      // A dialog told to close leaves the page a moment later.
      await sleep(50);

      expect(screen.getByLabelText(field)).toHaveValue(second);
    },
  );
});
