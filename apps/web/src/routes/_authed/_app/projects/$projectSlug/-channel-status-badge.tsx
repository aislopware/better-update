import type { Channel } from "@better-update/api";

import { StatusDot } from "../../../../../components/status-dot";
import { parseRolloutState } from "./-channel-rollout-state";

// Single source for channel status presentation (Paused / rolling out / Live),
// shared by the channels list, the channel detail page, and the project
// overview so every surface renders the same state the same way. Geist-style:
// dot + label, and only the in-progress rollout animates.
export const ChannelStatusBadge = ({ channel }: { channel: Channel }) => {
  if (channel.isPaused) {
    return <StatusDot tone="warning">Paused</StatusDot>;
  }
  const rolloutState = channel.branchMappingJson
    ? parseRolloutState(channel.branchMappingJson)
    : null;
  if (rolloutState) {
    // The percentage is a share of that runtime's clients, not of every client.
    const scope =
      rolloutState.runtimeVersion === undefined ? "" : ` of runtime ${rolloutState.runtimeVersion}`;
    return (
      <StatusDot tone="info" pulse>
        {/* Name the branch when the server could resolve it; when it could not,
            say less rather than printing an opaque id at someone. */}
        {channel.rolloutTargetBranchName === undefined
          ? `Rolling out ${rolloutState.percentage}%${scope}`
          : `Rolling out to ${channel.rolloutTargetBranchName} ${rolloutState.percentage}%${scope}`}
      </StatusDot>
    );
  }
  // Live is what a channel is supposed to be, and a column of green dots reads
  // as decoration rather than news — colour is kept for the two states that
  // mean someone left something half-done.
  return (
    <StatusDot tone="muted" className="text-kumo-subtle">
      Live
    </StatusDot>
  );
};
