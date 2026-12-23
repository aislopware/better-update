import {
  applePushKeysQueryOptions,
  appleTeamsQueryOptions,
  ascApiKeysQueryOptions,
} from "@better-update/api-client/react";
import { useSuspenseQueries } from "@tanstack/react-query";

import type {
  ApplePushKeyItem,
  AppleTeamItem,
  AscApiKeyItem,
  IosBundleConfigurationItem,
} from "@better-update/api-client/react";

import { ProtectedMark, RolesCell, TeamCell } from "../../-credential-cells";
import { DetailStat, DetailStatStrip } from "../../../../../components/detail-stats";
import { SectionTitle } from "../../../../../components/page-header";
import { CopyableMono } from "../../../../../lib/copy-button";
import { RelativeTime } from "../../../../../lib/relative-time";
import { CredentialSection, EmptyBindingMessage } from "./-credential-section";
import { DISTRIBUTION_LABELS, sharedAppleTeamId } from "./-ios-detail-shared";

const PushKeyCard = ({
  pushKey,
  team,
}: {
  pushKey: ApplePushKeyItem | null;
  team: AppleTeamItem | null;
}) => (
  <CredentialSection
    title="Push notifications key"
    badges={pushKey ? <ProtectedMark isProtected={pushKey.protected} /> : undefined}
  >
    {pushKey === null ? (
      <EmptyBindingMessage message="No push key bound — bind one with the CLI." />
    ) : (
      <DetailStatStrip columns={3}>
        <DetailStat label="Key ID">
          <CopyableMono value={pushKey.keyId} label="Key ID" />
        </DetailStat>
        {team ? (
          <DetailStat label="Apple Team">
            <TeamCell team={team} />
          </DetailStat>
        ) : null}
        <DetailStat label="Uploaded">
          <span className="text-kumo-subtle">
            <RelativeTime value={pushKey.createdAt} />
          </span>
        </DetailStat>
      </DetailStatStrip>
    )}
  </CredentialSection>
);

const AscKeyCard = ({
  ascKey,
  team,
}: {
  ascKey: AscApiKeyItem | null;
  team: AppleTeamItem | null;
}) => (
  <CredentialSection
    title="App Store Connect API key"
    badges={ascKey ? <ProtectedMark isProtected={ascKey.protected} /> : undefined}
  >
    {ascKey === null ? (
      <EmptyBindingMessage message="No App Store Connect API key bound — bind one with the CLI." />
    ) : (
      <DetailStatStrip columns={3}>
        <DetailStat label="Label">
          <span className="truncate font-medium">{ascKey.name}</span>
        </DetailStat>
        <DetailStat label="Key ID">
          <CopyableMono value={ascKey.keyId} label="Key ID" />
        </DetailStat>
        <DetailStat label="Issuer ID">
          {ascKey.issuerId ? (
            <CopyableMono value={ascKey.issuerId} label="Issuer ID" />
          ) : (
            // An individual App Store Connect key has no issuer.
            <span className="text-kumo-subtle">Individual key</span>
          )}
        </DetailStat>
        {team ? (
          <DetailStat label="Apple Team">
            <TeamCell team={team} />
          </DetailStat>
        ) : null}
        <DetailStat label="Roles">
          <RolesCell roles={ascKey.roles} />
        </DetailStat>
        <DetailStat label="Uploaded">
          <span className="text-kumo-subtle">
            <RelativeTime value={ascKey.createdAt} />
          </span>
        </DetailStat>
      </DetailStatStrip>
    )}
  </CredentialSection>
);

const findPushKey = (
  items: readonly ApplePushKeyItem[],
  id: string | null,
): ApplePushKeyItem | null => {
  if (id === null) {
    return null;
  }
  const found = items.find((key) => key.id === id);
  return found === undefined ? null : found;
};

const findAscKey = (items: readonly AscApiKeyItem[], id: string | null): AscApiKeyItem | null => {
  if (id === null) {
    return null;
  }
  const found = items.find((key) => key.id === id);
  return found === undefined ? null : found;
};

const findTeam = (items: readonly AppleTeamItem[], id: string): AppleTeamItem | null => {
  const found = items.find((team) => team.id === id);
  return found === undefined ? null : found;
};

export const IosServiceCredentialsSection = ({
  orgId,
  configs,
  activeConfig,
}: {
  orgId: string;
  /** Every distribution of this bundle. */
  configs: readonly IosBundleConfigurationItem[];
  activeConfig: IosBundleConfigurationItem;
}) => {
  const [{ data: pushKeysResult }, { data: ascKeysResult }, { data: teamsResult }] =
    useSuspenseQueries({
      queries: [
        applePushKeysQueryOptions(orgId),
        ascApiKeysQueryOptions(orgId),
        appleTeamsQueryOptions(orgId),
      ],
    });

  const pushKey = findPushKey(pushKeysResult.items, activeConfig.applePushKeyId);
  const ascKey = findAscKey(ascKeysResult.items, activeConfig.ascApiKeyId);
  // Push and ASC keys can belong to a different Apple Team than the bundle's
  // signing team, so each key resolves its own team — named only when it is not
  // the one the page header already gave.
  const headerTeamId = sharedAppleTeamId(configs);
  const pushTeam =
    pushKey === null || pushKey.appleTeamId === headerTeamId
      ? null
      : findTeam(teamsResult.items, pushKey.appleTeamId);
  const ascTeam =
    ascKey?.appleTeamId && ascKey.appleTeamId !== headerTeamId
      ? findTeam(teamsResult.items, ascKey.appleTeamId)
      : null;

  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline gap-2">
        <SectionTitle>Service credentials</SectionTitle>
        {/* Keys are bound per distribution, and the tabs that pick one stand a
            section above. */}
        {configs.length > 1 ? (
          <span className="text-kumo-subtle text-sm">
            {DISTRIBUTION_LABELS[activeConfig.distributionType]}
          </span>
        ) : null}
      </div>
      <PushKeyCard pushKey={pushKey} team={pushTeam} />
      <AscKeyCard ascKey={ascKey} team={ascTeam} />
    </section>
  );
};
