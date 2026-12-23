import { Effect } from "effect";

import type {
  AndroidUploadKeystore,
  AppleDistributionCertificate,
  AppleProvisioningProfile,
} from "@better-update/api";

import { iosCertificatesOnly, iosProfilesOnly } from "../../../lib/credential-choices";
import { IOS_DISTRIBUTION_TO_TYPE } from "../../../lib/credentials-downloader";
import { MissingCredentialsError } from "../../../lib/exit-codes";
import { InteractiveMode } from "../../../lib/interactive-mode";
import { promptSelect } from "../../../lib/prompts";

/** Which projects may use a credential; an Apple credential takes it from its team. */
export type ProjectBinding = Pick<AndroidUploadKeystore, "boundProjectIds" | "boundToAllProjects">;

/**
 * The credentials this project may take when none is configured for it: those bound to
 * it or to every project, else those bound to nothing. One bound only to other projects
 * is theirs, and one whose binding is unknown could be, so neither is ever a candidate.
 */
export const projectCandidates = <Item>(
  items: readonly Item[],
  projectId: string | undefined,
  bindingOf: (item: Item) => ProjectBinding | undefined,
): readonly Item[] => {
  const bound = items.filter((item) => {
    const binding = bindingOf(item);
    return (
      binding !== undefined &&
      (binding.boundToAllProjects ||
        (projectId !== undefined && binding.boundProjectIds.includes(projectId)))
    );
  });
  return bound.length > 0
    ? bound
    : items.filter((item) => {
        const binding = bindingOf(item);
        return (
          binding !== undefined &&
          !binding.boundToAllProjects &&
          binding.boundProjectIds.length === 0
        );
      });
};

export interface IosSigningPair {
  readonly certificate: AppleDistributionCertificate;
  readonly profile: AppleProvisioningProfile;
}

/**
 * Every iOS profile for the app together with a certificate it can sign with: the one
 * the profile names, or one of its Apple team when it names none. Only a distribution
 * certificate goes with a distribution profile.
 */
export const iosSigningPairs = (params: {
  readonly certificates: readonly AppleDistributionCertificate[];
  readonly profiles: readonly AppleProvisioningProfile[];
  readonly bundleIdentifier: string | undefined;
  readonly distributionType: string | undefined;
}): readonly IosSigningPair[] => {
  const certificates = iosCertificatesOnly(params.certificates);
  return iosProfilesOnly(params.profiles)
    .filter(
      (profile) =>
        (params.bundleIdentifier === undefined ||
          profile.bundleIdentifier === params.bundleIdentifier) &&
        (params.distributionType === undefined ||
          profile.distributionType === params.distributionType),
    )
    .flatMap((profile) =>
      certificates
        .filter(
          (certificate) =>
            certificate.appleTeamId === profile.appleTeamId &&
            (profile.appleDistributionCertificateId === null
              ? certificate.certificateType !== "IOS_DEVELOPMENT" ||
                profile.distributionType === "DEVELOPMENT"
              : certificate.id === profile.appleDistributionCertificateId),
        )
        .map((certificate) => ({ certificate, profile })),
    );
};

/** How a candidate is shown in a prompt and in the list a non-interactive run fails with. */
export interface CandidateLabel {
  readonly ids: string;
  readonly name: string;
}

const PLATFORM_LABELS = { ios: "iOS", android: "Android" } as const;

export const listCandidates = <Item>(
  candidates: readonly Item[],
  describe: (candidate: Item) => CandidateLabel,
): string =>
  candidates
    .map(describe)
    .map(({ ids, name }) => `  - ${ids}: ${name}`)
    .join("\n");

/**
 * The `credentials configure` flag for a distribution type. Always spelled out: without
 * it the command works on the ad-hoc configuration.
 */
export const distributionFlag = (distributionType: string | undefined): string => {
  const names = Object.entries(IOS_DISTRIBUTION_TO_TYPE);
  const name = names.find(([, type]) => type === distributionType)?.[0];
  return `--distribution ${name ?? `<${names.map(([known]) => known).join("|")}>`}`;
};

/** The required signing credentials of `platform` are not determined; nothing was written. */
export const unresolved = (
  platform: "android" | "ios",
  params: {
    readonly message: string;
    readonly hasCredentialsJson: boolean;
    /** The iOS distribution type the pull was for, when it is known. */
    readonly distributionType?: string | undefined;
  },
) =>
  new MissingCredentialsError({
    message: `${PLATFORM_LABELS[platform]}: ${params.message}${
      params.hasCredentialsJson
        ? "\nNothing was written; the existing credentials.json was left unchanged."
        : "\nNothing was written."
    }`,
    hint:
      `Run \`better-update credentials configure --platform ${platform}${platform === "ios" ? ` ${distributionFlag(params.distributionType)}` : ""}\` to choose the credentials of this project, ` +
      "pass --profile <name> to use the iOS distribution type of an eas.json build profile, or --platform to pull one platform only.",
  });

/** The single candidate, or the one the user picks; a run without prompts fails with the list. */
export const chooseCandidate = <Item>(params: {
  readonly platform: "android" | "ios";
  /** What the candidates are, e.g. "keystores for com.example.app". */
  readonly what: string;
  readonly candidates: readonly Item[];
  readonly describe: (candidate: Item) => CandidateLabel;
  readonly hasCredentialsJson: boolean;
  readonly distributionType?: string | undefined;
}) =>
  Effect.gen(function* () {
    const { candidates, describe, what } = params;
    const [only, ...others] = candidates;
    if (only !== undefined && others.length === 0) {
      return only;
    }
    const mode = yield* InteractiveMode;
    if (!mode.allow) {
      return yield* unresolved(params.platform, {
        message: `Several ${what} match, and none is chosen for this project:\n${listCandidates(candidates, describe)}`,
        hasCredentialsJson: params.hasCredentialsJson,
        distributionType: params.distributionType,
      });
    }
    return yield* promptSelect<Item>(
      `Several ${what} match. Which one?`,
      candidates.map((candidate) => {
        const { ids, name } = describe(candidate);
        return { value: candidate, label: name, hint: ids };
      }),
    );
  });

/** An optional key: its id, or why it was left out. Neither when the project has none. */
export interface OptionalKey {
  readonly id?: string;
  readonly warning?: string;
}

/** Which keys a warning lists when none is taken, why, and who can choose one. */
const leftOut = <Item>(params: {
  readonly usable: readonly Item[];
  readonly matching: readonly Item[];
  readonly hidden?: readonly Item[];
}) => {
  const { hidden = [], matching, usable } = params;
  if (matching.length > 0) {
    return { shown: matching, reason: "several match this project", choose: "Choose one" };
  }
  if (hidden.length > 0) {
    return {
      shown: hidden,
      reason:
        "its Apple team is protected, and this account cannot read which projects the team is bound to",
      choose: "A maintainer can choose one",
    };
  }
  return {
    shown: usable,
    reason: "none belongs to the Apple team of the signing certificate",
    choose: "Choose one",
  };
};

/**
 * Pick a key no build needs. An ambiguous one is left out with a warning instead of
 * failing the pull. `usable` is what this project may use, `matching` the part of it
 * that fits the signing credentials, `hidden` those that fit but whose binding this
 * account cannot read.
 */
export const pickOptionalKey = <Item extends { readonly id: string }>(params: {
  readonly what: string;
  readonly usable: readonly Item[];
  readonly matching: readonly Item[];
  readonly hidden?: readonly Item[];
  readonly describe: (item: Item) => string;
  readonly bindFlag: string;
  /** What has to run before `bindFlag` works, when something does. */
  readonly configureFirst?: string | undefined;
}): OptionalKey => {
  const [only, ...others] = params.matching;
  if (only !== undefined && others.length === 0) {
    return { id: only.id };
  }
  const { shown, reason, choose } = leftOut(params);
  if (shown.length === 0) {
    return {};
  }
  const after =
    params.configureFirst === undefined
      ? ""
      : `, after \`credentials configure ${params.configureFirst}\``;
  return {
    warning: `Left out the ${params.what}: ${reason}. ${choose} with \`credentials configure ${params.bindFlag} <id>\`${after}:\n${listCandidates(shown, (item) => ({ ids: item.id, name: params.describe(item) }))}`,
  };
};
