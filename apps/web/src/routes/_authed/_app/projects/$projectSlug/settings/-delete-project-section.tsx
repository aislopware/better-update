import {
  deleteProject,
  envVaultWrapsQueryKey,
  envVaultWrapsQueryOptions,
  orgVaultQueryKey,
  orgVaultQueryOptions,
  projectRobotAccountsQueryOptions,
  vaultRecipientsQueryKey,
  vaultRecipientsQueryOptions,
} from "@better-update/api-client/react";
import { Button } from "@better-update/ui/components/button";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";

import type { ProjectDetail } from "@better-update/api-client/react";

import { ConfirmDeleteDialog } from "../-confirm-delete-dialog";
import { forgetProject } from "../-update-helpers";
import { SettingCard } from "../../../../../../components/setting-card";

type RobotVaultAccess = "none" | "possible" | "held";

const DOWNLOADS_STOP =
  "credential downloads stop for the whole organization until an admin rotates it. The Vault access page then shows the command.";

const VAULT_WARNINGS: Record<RobotVaultAccess, string> = {
  none: "",
  possible: ` If a CI robot of this project can open the organization's vault, ${DOWNLOADS_STOP}`,
  held: ` A CI robot of this project can open the organization's vault, so ${DOWNLOADS_STOP}`,
};

/** Whether deleting the project takes a robot out of a vault. `possible` while that cannot be read. */
const useRobotVaultAccess = (orgId: string, projectId: string): RobotVaultAccess => {
  const { data: robots } = useQuery(projectRobotAccountsQueryOptions(projectId));
  const keyIds = new Set(robots?.flatMap((robot) => robot.userEncryptionKeyId ?? []));
  const hasRobotKeys = keyIds.size > 0;
  const { data: vault } = useQuery({ ...orgVaultQueryOptions(orgId), enabled: hasRobotKeys });
  const { data: recipients } = useQuery({
    ...vaultRecipientsQueryOptions(orgId),
    enabled: hasRobotKeys,
  });
  // Until the cutover, env values share the credentials vault.
  const hasEnvVault = Boolean(vault?.envVaultCutoverAt);
  const { data: envWraps } = useQuery({
    ...envVaultWrapsQueryOptions(orgId),
    enabled: hasRobotKeys && hasEnvVault,
  });

  if (robots !== undefined && !hasRobotKeys) {
    return "none";
  }
  if (
    recipients?.recipients.some((recipient) => keyIds.has(recipient.userEncryptionKeyId)) ||
    envWraps?.recipients.some((recipient) => keyIds.has(recipient.recipientId))
  ) {
    return "held";
  }
  const isComplete =
    vault !== undefined && recipients !== undefined && (!hasEnvVault || envWraps !== undefined);
  return isComplete ? "none" : "possible";
};

export const DeleteProjectSection = ({
  orgId,
  project,
}: {
  orgId: string;
  project: ProjectDetail;
}) => {
  const router = useRouter();
  const queryClient = useQueryClient();
  const vaultWarning = VAULT_WARNINGS[useRobotVaultAccess(orgId, project.id)];

  return (
    <SettingCard
      destructive
      // Every other card on this page is titled after what it does. "Danger
      // zone" named a mood instead, and the mood was already being carried by
      // the red border and the red button — leaving the one card whose heading
      // did not say which of them was the irreversible one.
      title="Delete project"
      description="Branches, channels, and updates go with it. This cannot be undone."
      footer={
        <ConfirmDeleteDialog
          name={project.name}
          title={`Delete ${project.name}?`}
          description={`This action cannot be undone. All branches, channels, and updates will be permanently removed.${vaultWarning}`}
          onConfirm={async () => deleteProject(project.id)}
          successMessage="Project deleted"
          onSuccess={async () => {
            await router.navigate({ to: "/projects" });
            await Promise.all([
              forgetProject(queryClient, project),
              // The warning sends people to Vault access, which must not show the
              // recipients read for this dialog.
              ...[orgVaultQueryKey, vaultRecipientsQueryKey, envVaultWrapsQueryKey].map(
                async (queryKey) => queryClient.invalidateQueries({ queryKey: queryKey(orgId) }),
              ),
            ]);
          }}
        >
          <Button variant="destructive">Delete</Button>
        </ConfirmDeleteDialog>
      }
    />
  );
};
