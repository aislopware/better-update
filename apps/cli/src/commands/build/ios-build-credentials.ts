import { compact } from "@better-update/type-guards";
import { Effect } from "effect";

import {
  ensureIosCredentials,
  makeIosSetupSession,
} from "../../application/credentials-interactive";
import { downloadIosCredentials, IOS_DISTRIBUTION_TO_TYPE } from "../../lib/credentials-downloader";
import { InteractiveMode } from "../../lib/interactive-mode";
import { loadLocalIosCredentials } from "../../lib/local-credentials";
import { APP_CLIP_PRODUCT_TYPE } from "../../lib/xcode-targets";

import type { IosSetupSession } from "../../application/credentials-interactive";
import type { CredentialsSource, IosProfile } from "../../lib/build-profile";
import type { IosBuildStrategy } from "../../lib/build-strategy";
import type { CustomCommandSpec } from "../../lib/eas-config";
import type { TargetVersionSettings } from "../../lib/ios-codesign-pbxproj";
import type { PackageManager } from "../../lib/project-staging";
import type { DiscoveredTarget } from "../../lib/xcode-targets";
import type { ApiClient } from "../../services/api-client";

export interface RunIosBuildInput {
  readonly api: ApiClient;
  readonly tempDir: string;
  readonly projectRoot: string;
  readonly iosProfile: IosProfile;
  readonly bundleId: string;
  readonly envVars: Record<string, string>;
  readonly projectId: string;
  readonly credentialsSource: CredentialsSource;
  /** Hand a custom command no signing credentials: it builds something that needs none. */
  readonly skipCredentials: boolean;
  /** How to produce the artifact (prebuild+xcodebuild / xcodebuild / custom). */
  readonly strategy: IosBuildStrategy;
  /** Custom build command, required when `strategy === "custom"`. */
  readonly customCommand?: CustomCommandSpec;
  /** Package manager of the staged workspace — used to run lifecycle hooks. */
  readonly packageManager: PackageManager;
  readonly rawOutput?: boolean | undefined;
  readonly freezeCredentials?: boolean | undefined;
  /** The answers given while the credentials of `bundleId` were ensured. */
  readonly setupSession?: IosSetupSession | undefined;
  /** OTA channel baked into Expo.plist before the archive; undefined skips injection. */
  readonly updateChannel?: string | undefined;
  /**
   * Version build settings to write into the signed targets' pbxproj config(s)
   * alongside signing (app + extensions, so bundled extension versions match the
   * host app). Set by non-Expo callers when eas.json carries an explicit
   * version / buildNumber override; undefined leaves the native version as-is.
   */
  readonly nativeVersion?: TargetVersionSettings | undefined;
}

/**
 * Whether a target can be left to the credentials download as it is: it is
 * ready, or the server does not know it at all and the download provisions it
 * with the main app's certificate and App Store Connect key (or names what is
 * missing when there is no key). Anything else, a half-configured bundle
 * included, is for `ensureIosCredentials` to handle or refuse.
 */
const isReadyOrProvisionable = (
  api: ApiClient,
  input: { readonly projectId: string; readonly bundleIdentifier: string },
  distribution: IosProfile["distribution"],
) =>
  api.buildCredentials
    .resolve({
      params: { projectId: input.projectId },
      payload: {
        platform: "ios",
        bundleIdentifier: input.bundleIdentifier,
        distributionType: IOS_DISTRIBUTION_TO_TYPE[distribution],
      },
    })
    .pipe(
      Effect.match({
        onSuccess: (resolved) => resolved.platform === "ios" && !resolved.profileStale,
        onFailure: (cause) => cause._tag === "NotFound",
      }),
    );

/**
 * Ensure every signed target has credentials, the main app first and one target
 * at a time: all bundles (main + extensions) need setup in the same session; one
 * setup session so the shared answers (setup path, cert, ASC key) are asked
 * once, not per target.
 *
 * A run that cannot prompt lets an extension the server does not know pass, for
 * the download to provision. `--freeze-credentials` promises to create nothing.
 */
export const ensurePerTargetCredentials = (params: {
  readonly api: ApiClient;
  readonly projectId: string;
  readonly distribution: IosProfile["distribution"];
  readonly signedTargets: readonly DiscoveredTarget[];
  readonly mainBundleIdentifier: string;
  /** Bundle id the platform build has already ensured. */
  readonly ensuredBundleIdentifier: string;
  /** The answers of that bundle, reused when it is the main app of this build. */
  readonly setupSession?: IosSetupSession | undefined;
  readonly freezeCredentials: boolean;
}) =>
  Effect.gen(function* () {
    const setupSession =
      params.setupSession !== undefined &&
      params.ensuredBundleIdentifier === params.mainBundleIdentifier
        ? params.setupSession
        : yield* makeIosSetupSession;
    const mode = yield* InteractiveMode;
    const provisions = !mode.allow && !params.freezeCredentials;
    const isMain = (target: DiscoveredTarget) => target.bundleId === params.mainBundleIdentifier;
    const targets = [
      ...params.signedTargets.filter(isMain),
      ...params.signedTargets.filter((target) => !isMain(target)),
    ].filter((target) => target.bundleId !== params.ensuredBundleIdentifier);
    for (const target of targets) {
      const input = {
        projectId: params.projectId,
        bundleIdentifier: target.bundleId,
        distribution: params.distribution,
        appClip: target.productType === APP_CLIP_PRODUCT_TYPE,
      };
      const settled =
        provisions &&
        !isMain(target) &&
        (yield* isReadyOrProvisionable(params.api, input, params.distribution));
      if (!settled) {
        yield* ensureIosCredentials(params.api, input, {
          freezeCredentials: params.freezeCredentials,
          setupSession,
        });
      }
    }
  });

/** Resolve the p12 + provisioning profiles, from the local tree or the server. */
export const fetchAllCredentials = (params: {
  readonly api: ApiClient;
  readonly input: RunIosBuildInput;
  readonly mainBundleIdentifier: string;
  readonly allBundleIdentifiers: readonly string[];
  readonly appClipBundleIdentifiers?: readonly string[];
}) =>
  params.input.credentialsSource === "local"
    ? loadLocalIosCredentials({
        projectRoot: params.input.projectRoot,
        mainBundleIdentifier: params.mainBundleIdentifier,
      })
    : downloadIosCredentials(params.api, {
        projectId: params.input.projectId,
        mainBundleIdentifier: params.mainBundleIdentifier,
        bundleIdentifiers: params.allBundleIdentifiers,
        ...compact({ appClipBundleIdentifiers: params.appClipBundleIdentifiers }),
        distribution: params.input.iosProfile.distribution,
        tempDir: params.input.tempDir,
      });
