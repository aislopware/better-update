import { asRecord, compact } from "@better-update/type-guards";
import { Effect } from "effect";

import {
  asBooleanValue,
  asStringValue,
  resolveExtendsChain,
  shallowMerge,
  stripExtends,
} from "./eas-profile-extends";
import { BuildProfileError } from "./exit-codes";

const ANDROID_RELEASE_STATUSES = ["completed", "draft", "halted", "inProgress"] as const;

export type EasAndroidSubmitReleaseStatus = (typeof ANDROID_RELEASE_STATUSES)[number];

export interface EasIosSubmitProfile {
  readonly appleId?: string;
  readonly ascAppId?: string;
  readonly appleTeamId?: string;
  readonly ascApiKeyPath?: string;
  readonly ascApiKeyId?: string;
  readonly ascApiKeyIssuerId?: string;
  readonly sku?: string;
  readonly language?: string;
  readonly companyName?: string;
  readonly appName?: string;
  readonly bundleIdentifier?: string;
  readonly metadataPath?: string;
  readonly groups?: readonly string[];
}

export interface EasAndroidSubmitProfile {
  readonly serviceAccountKeyPath?: string;
  readonly serviceAccountKeyId?: string;
  readonly track?: string;
  readonly releaseStatus?: EasAndroidSubmitReleaseStatus;
  readonly changesNotSentForReview?: boolean;
  readonly rollout?: number;
  readonly applicationId?: string;
}

/**
 * The `android` section as eas.json spells it. The two values that decide who
 * receives the release are unchecked here: {@link resolveAndroidSubmitProfile}
 * turns the section into an {@link EasAndroidSubmitProfile} or fails.
 */
export type EasAndroidSubmitSection = Omit<EasAndroidSubmitProfile, "releaseStatus" | "rollout"> & {
  readonly releaseStatus?: unknown;
  readonly rollout?: unknown;
};

export interface EasSubmitProfile {
  readonly extends?: string;
  readonly ios?: EasIosSubmitProfile;
  readonly android?: EasAndroidSubmitSection;
}

const MAX_SUBMIT_EXTENDS_DEPTH = 10;

const asStringArray = (raw: unknown): readonly string[] | undefined => {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const items = raw.filter((item): item is string => typeof item === "string");
  return items.length === 0 ? undefined : items;
};

const parseIosSubmitProfile = (raw: unknown): EasIosSubmitProfile | undefined => {
  const record = asRecord(raw);
  if (!record) {
    return undefined;
  }
  const appleId = asStringValue(record["appleId"]);
  const ascAppId = asStringValue(record["ascAppId"]);
  const appleTeamId = asStringValue(record["appleTeamId"]);
  const ascApiKeyPath = asStringValue(record["ascApiKeyPath"]);
  const ascApiKeyId = asStringValue(record["ascApiKeyId"]);
  const ascApiKeyIssuerId = asStringValue(record["ascApiKeyIssuerId"]);
  const sku = asStringValue(record["sku"]);
  const language = asStringValue(record["language"]);
  const companyName = asStringValue(record["companyName"]);
  const appName = asStringValue(record["appName"]);
  const bundleIdentifier = asStringValue(record["bundleIdentifier"]);
  const metadataPath = asStringValue(record["metadataPath"]);
  const groups = asStringArray(record["groups"]);
  return compact({
    appleId,
    ascAppId,
    appleTeamId,
    ascApiKeyPath,
    ascApiKeyId,
    ascApiKeyIssuerId,
    sku,
    language,
    companyName,
    appName,
    bundleIdentifier,
    metadataPath,
    groups,
  });
};

const parseAndroidSubmitProfile = (raw: unknown): EasAndroidSubmitSection | undefined => {
  const record = asRecord(raw);
  if (!record) {
    return undefined;
  }
  const serviceAccountKeyPath = asStringValue(record["serviceAccountKeyPath"]);
  const serviceAccountKeyId = asStringValue(record["serviceAccountKeyId"]);
  const track = asStringValue(record["track"]);
  const changesNotSentForReview = asBooleanValue(record["changesNotSentForReview"]);
  const applicationId = asStringValue(record["applicationId"]);
  return compact({
    serviceAccountKeyPath,
    serviceAccountKeyId,
    track,
    releaseStatus: record["releaseStatus"],
    changesNotSentForReview,
    rollout: record["rollout"],
    applicationId,
  });
};

export const parseSubmitProfile = (raw: unknown): EasSubmitProfile | undefined => {
  const record = asRecord(raw);
  if (!record) {
    return undefined;
  }
  const extendsName = asStringValue(record["extends"]);
  const ios = parseIosSubmitProfile(record["ios"]);
  const android = parseAndroidSubmitProfile(record["android"]);
  return compact({ extends: extendsName, ios, android });
};

const mergeSubmitProfile = (
  base: EasSubmitProfile,
  overlay: EasSubmitProfile,
): EasSubmitProfile => {
  const ios = shallowMerge(base.ios, overlay.ios);
  const android = shallowMerge(base.android, overlay.android);
  return compact({ extends: overlay.extends, ios, android });
};

export const resolveEasSubmitProfile = (
  profiles: Record<string, EasSubmitProfile> | undefined,
  profileName: string,
  sourceLabel = "eas.json",
): Effect.Effect<EasSubmitProfile, BuildProfileError> =>
  Effect.gen(function* () {
    if (!profiles) {
      return yield* new BuildProfileError({
        message: `${sourceLabel} has no "submit" section. Add at least one submit profile.`,
      });
    }
    const chain = yield* resolveExtendsChain({
      profiles,
      profileName,
      label: "submit",
      maxDepth: MAX_SUBMIT_EXTENDS_DEPTH,
      sourceLabel,
      makeError: (message) => new BuildProfileError({ message }),
    });
    const merged = chain.reduce<EasSubmitProfile>(
      (acc, next, index) => (index === 0 ? next : mergeSubmitProfile(acc, next)),
      {},
    );
    return stripExtends(merged);
  });

const isAndroidReleaseStatus = (value: unknown): value is EasAndroidSubmitReleaseStatus =>
  ANDROID_RELEASE_STATUSES.some((status) => status === value);

/** Google Play takes a fraction strictly between 0 and 1. */
const isRolloutFraction = (value: unknown): value is number =>
  typeof value === "number" && value > 0 && value < 1;

/**
 * The checked `android` section of a resolved submit profile. A bad
 * `releaseStatus` must fail: dropping it would publish a release meant as a
 * draft to every user. Only Android submits call this, so a broken `android`
 * section does not stop the iOS commands that read the same profile.
 */
export const resolveAndroidSubmitProfile = (
  profile: EasSubmitProfile,
  profileName: string,
): Effect.Effect<EasAndroidSubmitProfile | undefined, BuildProfileError> =>
  Effect.gen(function* () {
    if (profile.android === undefined) {
      return undefined;
    }
    const { releaseStatus, rollout, ...rest } = profile.android;
    const key = `submit.${profileName}.android`;
    if (releaseStatus !== undefined && !isAndroidReleaseStatus(releaseStatus)) {
      return yield* new BuildProfileError({
        message: `${key}.releaseStatus in eas.json is ${JSON.stringify(releaseStatus)}. Use one of: ${ANDROID_RELEASE_STATUSES.join(", ")}.`,
      });
    }
    if (rollout !== undefined && !isRolloutFraction(rollout)) {
      return yield* new BuildProfileError({
        message: `${key}.rollout in eas.json is ${JSON.stringify(rollout)}. Use a number greater than 0 and less than 1, or releaseStatus "completed" without a rollout to reach every user.`,
      });
    }
    return { ...rest, ...compact({ releaseStatus, rollout }) };
  });
