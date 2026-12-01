import { Effect } from "effect";

import { ConfigStore } from "../services/config-store";
import { printWarn } from "./warning-style";

/**
 * Build-time check of the Expo config's `updates.url`.
 *
 * The build bakes the profile's channel into the binary (the
 * `expo-channel-name` request header), but the URL the binary fetches updates
 * from is whatever the app config says, and EAS does not rewrite it either.
 * A config still pointing at `u.expo.dev`, or at another project, builds
 * cleanly and then never receives an update published here. The build does
 * not rewrite the URL: a dynamic config may point at a proxy on purpose, and a
 * native file the user did not write would hide the real setting. It warns.
 */

const normalizeUrl = (raw: string): string | undefined => {
  if (!URL.canParse(raw)) {
    return undefined;
  }
  const url = new URL(raw);
  return `${url.origin}${url.pathname.replace(/\/+$/u, "")}`;
};

/** This project's manifest URL on the configured server (what `update configure` writes). */
export const expectedManifestUrl = (baseUrl: string, projectId: string): string =>
  `${baseUrl.replace(/\/+$/u, "")}/manifest/${projectId}`;

/**
 * The warning to print for `updatesUrl`, or `undefined` when it already is
 * this project's manifest URL (origin and path compared, trailing slash and
 * host case ignored).
 */
export const updatesUrlWarning = (params: {
  readonly updatesUrl: string | undefined;
  readonly baseUrl: string;
  readonly projectId: string;
  readonly channel: string;
}): string | undefined => {
  const expected = expectedManifestUrl(params.baseUrl, params.projectId);
  if (params.updatesUrl === undefined || params.updatesUrl.trim() === "") {
    return (
      `The Expo config has no updates.url, so this binary will never check for OTA updates. ` +
      `Run \`better-update update configure\` to point it at ${expected}.`
    );
  }
  if (normalizeUrl(params.updatesUrl) === normalizeUrl(expected)) {
    return undefined;
  }
  return (
    `updates.url is ${params.updatesUrl}, not this project's Better Update manifest URL ` +
    `${expected}. The binary fetches updates from the configured URL, so updates published ` +
    `to channel "${params.channel}" with better-update will not reach it. Run ` +
    `\`better-update update configure --force\` to fix it, or ignore this if that URL is a ` +
    `proxy in front of this server.`
  );
};

/**
 * Print {@link updatesUrlWarning} for an Expo build that ships expo-updates
 * (the only kind that resolves a `channel`). Non-Expo projects keep the URL in
 * their native files, which this does not read.
 */
export const warnOnUpdatesUrl = (params: {
  readonly isExpo: boolean;
  readonly updatesUrl: string | undefined;
  readonly projectId: string;
  readonly channel: string | undefined;
}) =>
  Effect.gen(function* () {
    if (!params.isExpo || params.channel === undefined) {
      return;
    }
    const configStore = yield* ConfigStore;
    const warning = updatesUrlWarning({
      updatesUrl: params.updatesUrl,
      baseUrl: yield* configStore.getBaseUrl,
      projectId: params.projectId,
      channel: params.channel,
    });
    if (warning !== undefined) {
      yield* printWarn(warning);
    }
  });
