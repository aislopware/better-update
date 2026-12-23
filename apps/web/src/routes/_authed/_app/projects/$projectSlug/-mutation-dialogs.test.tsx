import { channelQueryKey } from "@better-update/api-client/react";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { BuildWithArtifact, Channel, Update } from "@better-update/api";
import type { BranchItem } from "@better-update/api-client/react";

import { renderWithQuery } from "../../../../../../tests/helpers/render-with-query";
import { CreateChannelDialog } from "./-create-channel-dialog";
import { DeleteBranchDialog } from "./-delete-branch-dialog";
import { DeleteBuildDialog } from "./-delete-build-dialog";
import { DeleteChannelDialog } from "./-delete-channel-dialog";
import { PromoteUpdateDialog } from "./-promote-update-dialog";
import { RepublishUpdateDialog } from "./-republish-update-dialog";
import { RollbackToEmbeddedDialog } from "./-rollback-to-embedded-dialog";

const { apiReactModule, apiReactMocks } = vi.hoisted(() => ({
  apiReactModule: "@better-update/api-client/react",
  apiReactMocks: {
    createUpdate:
      vi.fn<
        (body: {
          branch: string;
          project: string;
          runtimeVersion: string;
          platform: "ios" | "android";
          message: string;
          groupId: string;
          metadata: Record<string, unknown>;
          assets: never[];
          isRollback: true;
        }) => Promise<void>
      >(),
    createChannel:
      vi.fn<(body: { projectId: string; name: string; branchId: string }) => Promise<void>>(),
    deleteBranch: vi.fn<(id: string) => Promise<void>>(),
    deleteBuild: vi.fn<(id: string) => Promise<void>>(),
    deleteChannel: vi.fn<(id: string) => Promise<void>>(),
    republishUpdate:
      vi.fn<
        (body: {
          sourceUpdateId?: string;
          sourceGroupId?: string;
          destinationChannel?: string;
          destinationBranchId?: string;
          message?: string;
        }) => Promise<void>
      >(),
  },
}));

vi.mock(apiReactModule, async (importOriginal) => {
  const actual = await importOriginal();
  const actualModule = typeof actual === "object" && actual !== null ? actual : {};

  return {
    ...actualModule,
    createUpdate: apiReactMocks.createUpdate,
    createChannel: apiReactMocks.createChannel,
    deleteBranch: apiReactMocks.deleteBranch,
    deleteBuild: apiReactMocks.deleteBuild,
    deleteChannel: apiReactMocks.deleteChannel,
    republishUpdate: apiReactMocks.republishUpdate,
  };
});

const orgId = "org-1";
const projectId = "proj-1";

const branch = {
  id: "branch-main",
  projectId,
  name: "main",
  createdAt: "2026-01-01T00:00:00Z",
  isBuiltin: false,
  updateCount: 0,
  channelNames: [],
  latestUpdateAt: null,
} satisfies BranchItem;

const build = {
  id: "build-1",
  projectId,
  platform: "ios",
  profile: "production",
  distribution: "development",
  runtimeVersion: "1.0.0",
  appVersion: "1.0.0",
  buildNumber: "42",
  bundleId: "com.example.app",
  gitRef: null,
  gitCommit: null,
  gitDirty: false,
  message: "Release build",
  metadataJson: "{}",
  fingerprintHash: null,
  createdAt: "2026-01-01T00:00:00Z",
  artifact: null,
  installArtifact: null,
} satisfies BuildWithArtifact;

const channel = {
  id: "channel-production",
  projectId,
  name: "production",
  branchId: "branch-main",
  branchMappingJson: null,
  cacheVersion: 0,
  isPaused: false,
  isBuiltin: false,
  createdAt: "2026-01-01T00:00:00Z",
} satisfies Channel;

const update = {
  id: "update-1",
  branchId: "branch-main",
  runtimeVersion: "1.0.0",
  platform: "ios",
  message: "Release update",
  metadataJson: "{}",
  extraJson: null,
  groupId: "group-1",
  rolloutPercentage: 25,
  isRollback: false,
  signature: null,
  certificateChain: null,
  manifestBody: null,
  directiveBody: null,
  fingerprintHash: null,
  gitCommit: null,
  gitDirty: false,
  isEmbedded: false,
  totalAssetSize: 0,
  createdAt: "2026-01-02T00:00:00Z",
} satisfies Update;

const expectInvalidation = async (
  invalidateSpy: ReturnType<typeof vi.spyOn>,
  queryKeys: readonly (readonly unknown[])[],
) => {
  await waitFor(() => {
    queryKeys.forEach((queryKey) => {
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey });
    });
  });
};

const confirmDeletion = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(screen.getByRole("button"));

  // A delete confirmation is an `alertdialog`, not a `dialog` — a stray click
  // outside must not discard a half-typed name.
  const dialog = screen.getByRole("alertdialog");
  await user.type(within(dialog).getByPlaceholderText(name), name);
  await user.click(within(dialog).getByRole("button", { name: "Delete permanently" }));
};

describe("mutation dialogs", () => {
  beforeEach(() => {
    apiReactMocks.createUpdate.mockResolvedValue(undefined);
    apiReactMocks.createChannel.mockResolvedValue(undefined);
    apiReactMocks.deleteBranch.mockResolvedValue(undefined);
    apiReactMocks.deleteBuild.mockResolvedValue(undefined);
    apiReactMocks.deleteChannel.mockResolvedValue(undefined);
    apiReactMocks.republishUpdate.mockResolvedValue(undefined);
  });

  it("createChannelDialog invalidates channels and compatibility matrix after creation", async () => {
    const user = userEvent.setup();
    const { queryClient } = renderWithQuery(
      <CreateChannelDialog orgId={orgId} projectId={projectId} />,
      {
        seedCache: [
          [
            ["org", orgId, "projects", projectId, "branches", { limit: 100 }],
            { items: [branch], total: 1, page: 1, limit: 100 },
          ],
        ],
      },
    );
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    await user.click(screen.getByRole("button", { name: "Create channel" }));

    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText("Name"), "production");
    // The branch picker is a server-search combobox; its option list renders
    // in a popover portal outside the dialog element.
    await user.click(within(dialog).getByRole("combobox", { name: "Branch" }));
    await user.click(await screen.findByRole("option", { name: "main" }));
    await user.click(within(dialog).getByRole("button", { name: "Create channel" }));

    await waitFor(() => {
      expect(apiReactMocks.createChannel).toHaveBeenCalledWith({
        projectId,
        name: "production",
        branchId: branch.id,
      });
    });

    await expectInvalidation(invalidateSpy, [
      ["org", orgId, "projects", projectId, "channels"],
      ["org", orgId, "projects", projectId, "build-compatibility-matrix"],
    ]);
  });

  it("deleteBranchDialog invalidates branches, channels, updates, and compatibility matrix", async () => {
    const user = userEvent.setup();
    const { queryClient } = renderWithQuery(
      <DeleteBranchDialog branch={branch} orgId={orgId} projectId={projectId} />,
    );
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    await confirmDeletion(user, branch.name);

    await waitFor(() => {
      expect(apiReactMocks.deleteBranch).toHaveBeenCalledWith(branch.id);
    });

    await expectInvalidation(invalidateSpy, [
      ["org", orgId, "projects", projectId, "branches"],
      ["org", orgId, "projects", projectId, "channels"],
      ["org", orgId, "projects", projectId, "updates"],
      ["org", orgId, "projects", projectId, "build-compatibility-matrix"],
    ]);
  });

  it("deleteBuildDialog invalidates builds and compatibility matrix", async () => {
    const user = userEvent.setup();
    const { queryClient } = renderWithQuery(
      <DeleteBuildDialog build={build} orgId={orgId} projectId={projectId} />,
    );
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    await confirmDeletion(user, "build-1");

    await waitFor(() => {
      expect(apiReactMocks.deleteBuild).toHaveBeenCalledWith(build.id);
    });

    await expectInvalidation(invalidateSpy, [
      ["org", orgId, "projects", projectId, "builds"],
      ["org", orgId, "projects", projectId, "build-compatibility-matrix"],
    ]);
  });

  it("deleteBuildDialog asks for the id of a build with an empty message", async () => {
    const user = userEvent.setup();
    renderWithQuery(
      <DeleteBuildDialog build={{ ...build, message: "" }} orgId={orgId} projectId={projectId} />,
    );

    await user.click(screen.getByRole("button"));

    expect(screen.getByRole("button", { name: "Delete permanently" })).toBeDisabled();
    expect(screen.getByPlaceholderText("build-1")).toBeInTheDocument();
  });

  it("deleteChannelDialog leaves the channel page before it drops the channel", async () => {
    const user = userEvent.setup();
    const detailKey = channelQueryKey(orgId, projectId, channel.id);
    const seenOnLeave = vi.fn<(data: unknown) => void>();
    const { queryClient } = renderWithQuery(
      <DeleteChannelDialog
        channel={channel}
        orgId={orgId}
        projectId={projectId}
        onDeleted={async () => {
          seenOnLeave(queryClient.getQueryData(detailKey));
        }}
      />,
      { seedCache: [[detailKey, channel]] },
    );

    await confirmDeletion(user, channel.name);

    await waitFor(() => {
      expect(queryClient.getQueryData(detailKey)).toBeUndefined();
    });
    expect(seenOnLeave).toHaveBeenCalledWith(channel);
  });

  it("deleteChannelDialog invalidates channels and compatibility matrix", async () => {
    const user = userEvent.setup();
    const { queryClient } = renderWithQuery(
      <DeleteChannelDialog channel={channel} orgId={orgId} projectId={projectId} />,
    );
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    await confirmDeletion(user, channel.name);

    await waitFor(() => {
      expect(apiReactMocks.deleteChannel).toHaveBeenCalledWith(channel.id);
    });

    await expectInvalidation(invalidateSpy, [
      ["org", orgId, "projects", projectId, "channels"],
      ["org", orgId, "projects", projectId, "build-compatibility-matrix"],
    ]);
  });

  it("promoteUpdateDialog invalidates updates and compatibility matrix after republish", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn<(open: boolean) => void>();
    // A channel serving the update's own branch is excluded from the picker,
    // so the promotion target must live on another branch.
    const promoteChannel = { ...channel, branchId: "branch-other" } satisfies Channel;
    const { queryClient } = renderWithQuery(
      <PromoteUpdateDialog
        update={update}
        orgId={orgId}
        projectId={projectId}
        open
        onOpenChange={onOpenChange}
      />,
      {
        seedCache: [
          [
            ["org", orgId, "projects", projectId, "channels", { limit: 100 }],
            { items: [promoteChannel], total: 1, page: 1, limit: 100 },
          ],
        ],
      },
    );
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    // The channel picker is a server-search combobox; its option list renders
    // in a popover portal outside the dialog element.
    await user.click(screen.getByRole("combobox", { name: "Target channel" }));
    await user.click(await screen.findByRole("option", { name: "production" }));
    await user.click(screen.getByRole("button", { name: "Promote" }));

    await waitFor(() => {
      expect(apiReactMocks.republishUpdate).toHaveBeenCalledWith({
        sourceUpdateId: update.id,
        destinationChannel: promoteChannel.name,
      });
    });

    await expectInvalidation(invalidateSpy, [
      ["org", orgId, "projects", projectId, "updates"],
      ["org", orgId, "projects", projectId, "build-compatibility-matrix"],
    ]);

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("republishUpdateDialog republishes to the same branch and invalidates updates", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn<(open: boolean) => void>();
    const { queryClient } = renderWithQuery(
      <RepublishUpdateDialog
        update={update}
        branchName="main"
        orgId={orgId}
        projectId={projectId}
        open
        onOpenChange={onOpenChange}
      />,
    );
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    // Matched loosely: the field is labelled "Message" and Kumo appends its own
    // "(optional)" marker inside the same label element.
    await user.type(screen.getByLabelText(/^Message/), "Restart rollout");
    await user.click(screen.getByRole("button", { name: "Republish" }));

    await waitFor(() => {
      expect(apiReactMocks.republishUpdate).toHaveBeenCalledWith({
        sourceGroupId: update.groupId,
        destinationBranchId: update.branchId,
        message: "Restart rollout",
      });
    });

    await expectInvalidation(invalidateSpy, [
      ["org", orgId, "projects", projectId, "updates"],
      ["org", orgId, "projects", projectId, "build-compatibility-matrix"],
    ]);

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("republishUpdateDialog omits message when blank", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn<(open: boolean) => void>();
    renderWithQuery(
      <RepublishUpdateDialog
        update={update}
        branchName="main"
        orgId={orgId}
        projectId={projectId}
        open
        onOpenChange={onOpenChange}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Republish" }));

    await waitFor(() => {
      expect(apiReactMocks.republishUpdate).toHaveBeenCalledWith({
        sourceGroupId: update.groupId,
        destinationBranchId: update.branchId,
      });
    });
  });

  it("rollbackToEmbeddedDialog invalidates updates and compatibility matrix after create", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn<(open: boolean) => void>();
    const { queryClient } = renderWithQuery(
      <RollbackToEmbeddedDialog
        update={update}
        branchName="main"
        orgId={orgId}
        projectId={projectId}
        open
        onOpenChange={onOpenChange}
      />,
    );
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    await user.click(screen.getByRole("button", { name: "Create rollback" }));

    await waitFor(() => {
      expect(apiReactMocks.createUpdate).toHaveBeenCalledTimes(1);
    });

    const payload = apiReactMocks.createUpdate.mock.calls[0]?.[0];
    expect(payload).toStrictEqual(
      expect.objectContaining({
        branchId: update.branchId,
        branch: "main",
        projectId,
        runtimeVersion: update.runtimeVersion,
        platform: update.platform,
        message: "Rollback to embedded",
        metadata: {},
        assets: [],
        isRollback: true,
        groupId: expect.any(String),
      }),
    );
    // The server dates it: this browser's clock may be behind the live update.
    expect(payload).not.toHaveProperty("directiveBody");

    await expectInvalidation(invalidateSpy, [
      ["org", orgId, "projects", projectId, "updates"],
      ["org", orgId, "projects", projectId, "build-compatibility-matrix"],
    ]);

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("rollbackToEmbeddedDialog publishes one rollback for a double click", async () => {
    apiReactMocks.createUpdate.mockReturnValue(new Promise<void>(() => {}));
    renderWithQuery(
      <RollbackToEmbeddedDialog
        update={update}
        branchName="main"
        orgId={orgId}
        projectId={projectId}
        open
        onOpenChange={vi.fn<(open: boolean) => void>()}
      />,
    );
    const button = screen.getByRole("button", { name: "Create rollback" });

    // One `act`, so both clicks land before React disables the button.
    await act(async () => {
      button.click();
      button.click();
    });

    expect(apiReactMocks.createUpdate).toHaveBeenCalledTimes(1);
  });

  it("deleteBranchDialog sends one request for a double click", async () => {
    const user = userEvent.setup();
    apiReactMocks.deleteBranch.mockReturnValue(new Promise<void>(() => {}));
    renderWithQuery(<DeleteBranchDialog branch={branch} orgId={orgId} projectId={projectId} />);
    await user.click(screen.getByRole("button"));
    await user.type(screen.getByPlaceholderText(branch.name), branch.name);
    const button = screen.getByRole("button", { name: "Delete permanently" });

    await act(async () => {
      button.click();
      button.click();
    });

    expect(apiReactMocks.deleteBranch).toHaveBeenCalledTimes(1);
  });
});
