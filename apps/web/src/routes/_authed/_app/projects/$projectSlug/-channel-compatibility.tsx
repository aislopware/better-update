import { Banner } from "@better-update/ui/components/banner";
import { WarningIcon } from "@phosphor-icons/react";

import type { MissingRuntimeVersionBuild } from "@better-update/api";

import { ChannelBadge, PlatformBadge } from "../../../../../components/attribute-badges";
import { pluralize } from "../../../../../lib/pluralize";

/**
 * The single "missing builds" warning — shared by the channel detail page and
 * the builds × channels matrix so the same gap always looks the same. Pass
 * `showChannel` where rows span multiple channels.
 */
export const MissingMatchingBuilds = ({
  missingRuntimeVersions,
  showChannel = false,
}: {
  missingRuntimeVersions: readonly MissingRuntimeVersionBuild[];
  showChannel?: boolean;
}) => {
  if (missingRuntimeVersions.length === 0) {
    return null;
  }

  return (
    <Banner
      variant="alert"
      icon={<WarningIcon weight="fill" />}
      title="Missing matching builds"
      description={
        <div className="flex flex-col gap-1.5">
          {missingRuntimeVersions.map((entry) => (
            <div
              key={`${entry.channelId}:${entry.platform}:${entry.runtimeVersion}`}
              className="flex flex-wrap items-center gap-2 wrap-anywhere"
            >
              {showChannel ? (
                <ChannelBadge
                  name={entry.channelName}
                  size="sm"
                  className="h-auto shrink whitespace-normal"
                />
              ) : null}
              <PlatformBadge platform={entry.platform} size="sm" />
              <span className="font-mono text-xs font-medium">v{entry.runtimeVersion}</span>
              <span>
                {entry.updateCount} {pluralize(entry.updateCount, "update")} but no uploaded build.
              </span>
            </div>
          ))}
        </div>
      }
    />
  );
};
