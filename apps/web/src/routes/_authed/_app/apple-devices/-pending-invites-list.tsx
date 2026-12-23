import { registrationRequestsQueryOptions } from "@better-update/api-client/react";
import { Badge } from "@better-update/ui/components/badge";
import { useQuery } from "@tanstack/react-query";

import type { DeviceRegistrationRequestItem } from "@better-update/api-client/react";

import { CopyButton } from "../../../../lib/copy-button";
import {
  ClientPaginationFooter,
  ListPanel,
  ListPanelHeader,
  ListPanelRow,
  useClientPagination,
} from "../../../../lib/data-table";
import { RelativeFuture } from "../../../../lib/relative-time";

const InviteRow = ({ invite }: { invite: DeviceRegistrationRequestItem }) => (
  <ListPanelRow
    title={
      <>
        <span className="truncate">{invite.deviceNameHint ?? "Unnamed invite"}</span>
        {invite.deviceClassHint ? (
          <Badge variant="secondary" className="text-xs font-normal">
            {invite.deviceClassHint}
          </Badge>
        ) : null}
      </>
    }
    description={<span className="font-mono">{invite.url}</span>}
    actions={
      <>
        <span className="text-kumo-subtle text-xs">
          Expires <RelativeFuture value={invite.expiresAt} />
        </span>
        <CopyButton value={invite.url} label="Invite link" variant="secondary" size="base" />
      </>
    }
  />
);

export const PendingInvitesList = ({ orgId }: { orgId: string }) => {
  // Not a suspense query: the invites sit inside the devices page, and waiting
  // for them must not blank it.
  const { data } = useQuery(registrationRequestsQueryOptions(orgId, true));
  const invites = data?.items ?? [];
  const pagination = useClientPagination(invites, "invite");

  if (invites.length === 0) {
    return null;
  }

  return (
    <div className="flex flex-col gap-3">
      <ListPanel>
        <ListPanelHeader
          title="Pending invites"
          actions={<Badge variant="secondary">{invites.length}</Badge>}
        />
        {pagination.pageItems.map((invite) => (
          <InviteRow key={invite.id} invite={invite} />
        ))}
      </ListPanel>
      <ClientPaginationFooter state={pagination} />
    </div>
  );
};
