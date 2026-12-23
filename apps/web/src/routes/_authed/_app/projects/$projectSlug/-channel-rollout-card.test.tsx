import { branchesQueryKey } from "@better-update/api-client/react";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { Channel } from "@better-update/api";

import { mockFetch } from "../../../../../../tests/helpers/mock-fetch";
import { renderWithQuery } from "../../../../../../tests/helpers/render-with-query";
import { DROPDOWN_FETCH_LIMIT } from "../../../../../queries/constants";
import { ChannelRolloutCard } from "./-channel-rollout-card";
import { ChannelStatusBadge } from "./-channel-status-badge";

const channel = {
  id: "channel-production",
  projectId: "proj-1",
  name: "production",
  branchId: "branch-main",
  branchName: "main",
  branchMappingJson: null,
  cacheVersion: 0,
  isPaused: false,
  isBuiltin: false,
  createdAt: "2026-01-01T00:00:00.000Z",
} satisfies Channel;

const hashLogic = { clientKey: "rolloutToken", branchMappingOperator: "hash_lt", operand: 0.1 };

const withRollout = (logic: unknown): Channel => ({
  ...channel,
  rolloutTargetBranchName: "next",
  branchMappingJson: JSON.stringify({
    data: [
      { branchId: "branch-next", branchMappingLogic: logic },
      { branchId: "branch-main", branchMappingLogic: "true" },
    ],
    salt: "salt",
  }),
});

const runtimeRollout = withRollout([
  "and",
  { clientKey: "runtimeVersion", branchMappingOperator: "==", operand: "1.2.0" },
  hashLogic,
]);

const branch = (name: string) => ({
  id: `branch-${name}`,
  projectId: "proj-1",
  name,
  createdAt: "2026-01-01T00:00:00.000Z",
  isBuiltin: false,
  updateCount: 0,
});

const branchesSeed: [readonly unknown[], unknown] = [
  [...branchesQueryKey("org-1", "proj-1"), { limit: DROPDOWN_FETCH_LIMIT }],
  { items: [branch("main"), branch("next")], total: 2, page: 1, limit: DROPDOWN_FETCH_LIMIT },
];

const renderCard = (value: Channel, seedCache = [branchesSeed]) =>
  renderWithQuery(<ChannelRolloutCard channel={value} orgId="org-1" projectId="proj-1" />, {
    seedCache,
  });

describe(ChannelRolloutCard, () => {
  it.each([
    { button: "Complete rollout", confirm: "Serve to everyone", path: "complete" },
    { button: "Revert", confirm: "Revert rollout", path: "revert" },
  ])("asks before it runs $button", async ({ button, confirm, path }) => {
    const user = userEvent.setup();
    const request = vi.fn<() => void>();
    mockFetch({
      [`POST /api/channels/channel-production/rollout/${path}`]: () => {
        request();
        return Response.json(channel);
      },
    });
    renderCard(withRollout(hashLogic));

    await user.click(screen.getByRole("button", { name: button }));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent("next is served to 10% of clients now.");
    expect(request).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole("button", { name: confirm }));
    await waitFor(() => {
      expect(request).toHaveBeenCalledTimes(1);
    });
  });

  it("relinks the channel only after the picked branch is confirmed", async () => {
    const user = userEvent.setup();
    const relinked = vi.fn<(body: unknown) => void>();
    mockFetch({
      "PATCH /api/channels/channel-production": async (request) => {
        relinked(await request.json());
        return Response.json({ ...channel, branchId: "branch-next" });
      },
    });
    renderCard(channel);
    const picker = screen.getByRole("combobox", { name: "Linked branch" });

    await user.click(picker);
    await user.click(await screen.findByRole("option", { name: "next" }));
    const question = await screen.findByRole("alertdialog", {
      name: "Serve next to every client on production?",
    });
    await user.click(within(question).getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    });
    expect(relinked).not.toHaveBeenCalled();
    expect(picker).toHaveTextContent("main");

    await user.click(picker);
    await user.click(await screen.findByRole("option", { name: "next" }));
    await user.click(await screen.findByRole("button", { name: "Relink channel" }));
    await waitFor(() => {
      expect(relinked).toHaveBeenCalledWith({ branchId: "branch-next" });
    });
  });

  it("manages a rollout limited to one runtime version", async () => {
    const user = userEvent.setup();
    renderCard(runtimeRollout);

    expect(screen.getByText("Runtime 1.2.0 only")).toBeInTheDocument();
    expect(screen.getByLabelText("Rollout percentage")).toHaveValue(10);
    expect(screen.getByRole("combobox", { name: "Linked branch" })).toBeDisabled();

    // Completing drops the runtime condition, which the dialog has to say.
    await user.click(screen.getByRole("button", { name: "Complete rollout" }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent(
      "Completing serves it to every client on production, on any runtime, and stops serving main.",
    );
  });

  it("does not take a failed branch list for a project without branches", async () => {
    const user = userEvent.setup();
    mockFetch({});
    renderCard(channel, []);

    await user.click(screen.getByRole("combobox", { name: "Linked branch" }));
    await expect(screen.findByRole("alert")).resolves.toHaveTextContent("Could not load results.");
    expect(screen.queryByText("No branches found.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start rollout", hidden: true })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });
});

describe(ChannelStatusBadge, () => {
  it("names the runtime a rollout is limited to", () => {
    renderWithQuery(<ChannelStatusBadge channel={runtimeRollout} />);

    expect(screen.getByText("Rolling out to next 10% of runtime 1.2.0")).toBeInTheDocument();
  });
});
