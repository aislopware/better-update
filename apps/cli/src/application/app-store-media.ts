/**
 * App Store **store media** (screenshots + preview videos) on the headless ASC
 * (`@expo/apple-utils`) AssetAPI: list, upload, clear, and declaratively sync a
 * `screenshots/<locale>/<device>/*.png` tree. Backs the top-level `metadata`
 * command group. All Token/CI-safe — apple-utils exposes native binary upload
 * (reserve → PUT → commit → poll) for media, unlike the `.ipa` (altool).
 *
 * Media lives on the **editable** App Store version's per-locale localizations,
 * so every op resolves {@link getEditableVersion} first. Screenshot/preview sets
 * are fetched via the localization (which always includes their child assets), so
 * `set.attributes.appScreenshots` / `appPreviews` are populated for counts + clear.
 */
import { compact, toDbNull } from "@better-update/type-guards";
import AppleUtils from "@expo/apple-utils";
import { Effect } from "effect";

import { AppleConnectError, wrapConnect } from "../lib/apple-asc-connect";
import { InvalidArgumentError } from "../lib/exit-codes";
import { collectImages, requireReadableFiles, walkLocalTree } from "./app-store-media-files";
import { getEditableVersion } from "./app-store-versions";

import type { LocalLocale } from "./app-store-media-files";

const screenshotState = (shot: AppleUtils.AppScreenshot): string => {
  if (shot.isFailed()) {
    return "FAILED";
  }
  return shot.isComplete() ? "COMPLETE" : "PROCESSING";
};

const previewState = (preview: AppleUtils.AppPreview): string => {
  if (preview.isFailed()) {
    return "FAILED";
  }
  return preview.isComplete() ? "COMPLETE" : "PROCESSING";
};

/** Find the editable version's localization for `locale`, or `null` when absent. */
const findLocalization = (version: AppleUtils.AppStoreVersion, locale: string) =>
  wrapConnect("apple-list-localizations", async () => version.getLocalizationsAsync()).pipe(
    Effect.map((localizations) =>
      toDbNull(localizations.find((loc) => loc.attributes.locale === locale)),
    ),
  );

/** Resolve the editable version's localization for `locale`, creating it when absent. */
const getOrCreateLocalization = (version: AppleUtils.AppStoreVersion, locale: string) =>
  Effect.gen(function* () {
    const existing = yield* findLocalization(version, locale);
    if (existing !== null) {
      return existing;
    }
    return yield* wrapConnect("apple-create-localization", async () =>
      version.createLocalizationAsync({ locale }),
    );
  });

/** List the localization's screenshot sets (child screenshots are included by apple-utils). */
const listScreenshotSets = (localization: AppleUtils.AppStoreVersionLocalization) =>
  wrapConnect("apple-list-screenshot-sets", async () => localization.getAppScreenshotSetsAsync());

/** Create a fresh (empty) screenshot set for a display type on a localization. */
const createScreenshotSet = (
  localization: AppleUtils.AppStoreVersionLocalization,
  displayType: AppleUtils.ScreenshotDisplayType,
) =>
  wrapConnect("apple-create-screenshot-set", async () =>
    localization.createAppScreenshotSetAsync({ screenshotDisplayType: displayType }),
  );

/** Resolve the preview set for a preview type on a localization, creating it when absent. */
const getOrCreatePreviewSet = (
  localization: AppleUtils.AppStoreVersionLocalization,
  previewType: AppleUtils.PreviewType,
) =>
  Effect.gen(function* () {
    const sets = yield* wrapConnect("apple-list-preview-sets", async () =>
      localization.getAppPreviewSetsAsync(),
    );
    const existing = sets.find((set) => set.attributes.previewType === previewType);
    if (existing !== undefined) {
      return existing;
    }
    return yield* wrapConnect("apple-create-preview-set", async () =>
      localization.createAppPreviewSetAsync({ previewType }),
    );
  });

/**
 * Delete every screenshot in a set (the set itself persists — apple-utils has no
 * set delete). The `set` MUST come from {@link listScreenshotSets}, which includes
 * the child `appScreenshots`; freshly-created sets omit the relationship.
 */
const deleteScreenshotsOf = (ctx: AppleUtils.RequestContext, set: AppleUtils.AppScreenshotSet) =>
  Effect.gen(function* () {
    const shots = set.attributes.appScreenshots;
    yield* Effect.forEach(
      shots,
      (shot) =>
        wrapConnect("apple-delete-screenshot", async () =>
          AppleUtils.AppScreenshot.deleteAsync(ctx, { id: shot.id }),
        ),
      { concurrency: "unbounded" },
    );
    return shots.length;
  });

/** Upload one screenshot file into a set, waiting for Apple to finish processing it. */
const uploadOneScreenshot = (set: AppleUtils.AppScreenshotSet, filePath: string) =>
  wrapConnect("apple-upload-screenshot", async () =>
    // `position` is intentionally omitted: apple-utils' position path re-fetches the
    // set without including appScreenshots and then maps over it (throws). Order
    // follows upload order instead.
    set.uploadScreenshot({ filePath, waitForProcessing: true }),
  );

/** Locales processed at once; uploads within one locale stay in order. */
const LOCALE_CONCURRENCY = 4;

// ── media list ───────────────────────────────────────────────────

/** One media set projected to the fields the CLI surfaces. */
export interface MediaSetView {
  readonly locale: string;
  readonly kind: "screenshot" | "preview";
  readonly device: string;
  readonly count: number;
  readonly setId: string;
}

/** List one localization's screenshot + preview sets. */
const listLocaleMedia = (loc: AppleUtils.AppStoreVersionLocalization) =>
  wrapConnect("apple-list-media-sets", async () =>
    Promise.all([loc.getAppScreenshotSetsAsync(), loc.getAppPreviewSetsAsync()]),
  ).pipe(
    Effect.map(([screenshotSets, previewSets]): readonly MediaSetView[] => [
      ...screenshotSets.map((set) => ({
        locale: loc.attributes.locale,
        kind: "screenshot" as const,
        device: set.attributes.screenshotDisplayType,
        count: set.attributes.appScreenshots.length,
        setId: set.id,
      })),
      ...previewSets.map((set) => ({
        locale: loc.attributes.locale,
        kind: "preview" as const,
        device: set.attributes.previewType,
        count: set.attributes.appPreviews.length,
        setId: set.id,
      })),
    ]),
  );

/** List the editable version's screenshot + preview sets, optionally for one locale. */
export const listMedia = (
  ctx: AppleUtils.RequestContext,
  appId: string,
  platform: AppleUtils.Platform,
  locale: string | undefined,
) =>
  Effect.gen(function* () {
    const version = yield* getEditableVersion(ctx, appId, platform);
    const localizations = yield* wrapConnect("apple-list-localizations", async () =>
      version.getLocalizationsAsync(),
    );
    const targets =
      locale === undefined
        ? localizations
        : localizations.filter((loc) => loc.attributes.locale === locale);
    const rows = yield* Effect.forEach(targets, listLocaleMedia, {
      concurrency: LOCALE_CONCURRENCY,
    });
    return rows.flat();
  });

// ── screenshots upload / clear ───────────────────────────────────

export interface UploadScreenshotsInput {
  readonly locale: string;
  readonly displayType: AppleUtils.ScreenshotDisplayType;
  /** A directory of images (uploaded in sorted name order), and/or explicit files. */
  readonly dir?: string;
  readonly files?: readonly string[];
  /** Clear the set's existing screenshots before uploading. */
  readonly replace: boolean;
}

export interface UploadedScreenshot {
  readonly id: string;
  readonly fileName: string;
  readonly state: string;
}

/** Upload screenshots into a locale + device set on the editable version. */
export const uploadScreenshots = (
  ctx: AppleUtils.RequestContext,
  appId: string,
  platform: AppleUtils.Platform,
  input: UploadScreenshotsInput,
) =>
  Effect.gen(function* () {
    const fromDir = input.dir === undefined ? [] : yield* collectImages(input.dir);
    const filePaths = [...(input.files ?? []), ...fromDir];
    if (filePaths.length === 0) {
      return yield* new InvalidArgumentError({
        message: "No images to upload. Pass --dir <folder of .png/.jpg> or --file <image>.",
      });
    }
    yield* requireReadableFiles(filePaths);
    const version = yield* getEditableVersion(ctx, appId, platform);
    const localization = yield* getOrCreateLocalization(version, input.locale);
    const sets = yield* listScreenshotSets(localization);
    const existing = sets.find((set) => set.attributes.screenshotDisplayType === input.displayType);
    let cleared = 0;
    if (input.replace && existing !== undefined) {
      cleared = yield* deleteScreenshotsOf(ctx, existing);
    }
    const set = existing ?? (yield* createScreenshotSet(localization, input.displayType));
    const uploaded: UploadedScreenshot[] = [];
    for (const filePath of filePaths) {
      const shot = yield* uploadOneScreenshot(set, filePath);
      uploaded.push({
        id: shot.id,
        fileName: shot.attributes.fileName,
        state: screenshotState(shot),
      });
    }
    return {
      locale: input.locale,
      device: input.displayType,
      setId: set.id,
      cleared,
      uploaded,
    };
  });

export interface ClearScreenshotsInput {
  readonly locale: string;
  /** Clear only this device's set; omit to clear every screenshot set for the locale. */
  readonly displayType?: AppleUtils.ScreenshotDisplayType;
}

/** Delete screenshots from a locale's set(s) on the editable version. */
export const clearScreenshots = (
  ctx: AppleUtils.RequestContext,
  appId: string,
  platform: AppleUtils.Platform,
  input: ClearScreenshotsInput,
) =>
  Effect.gen(function* () {
    const version = yield* getEditableVersion(ctx, appId, platform);
    const localization = yield* findLocalization(version, input.locale);
    if (localization === null) {
      return { locale: input.locale, deleted: 0, sets: 0 };
    }
    const sets = yield* listScreenshotSets(localization);
    const targets =
      input.displayType === undefined
        ? sets
        : sets.filter((set) => set.attributes.screenshotDisplayType === input.displayType);
    let deleted = 0;
    for (const set of targets) {
      deleted += yield* deleteScreenshotsOf(ctx, set);
    }
    return { locale: input.locale, deleted, sets: targets.length };
  });

// ── previews upload ──────────────────────────────────────────────

export interface UploadPreviewInput {
  readonly locale: string;
  readonly previewType: AppleUtils.PreviewType;
  readonly filePath: string;
  /** Poster-frame time code, "HH:MM:SS:FF" (e.g. 00:00:05:01). */
  readonly frameTime?: string;
}

/** Upload a preview video into a locale + device set, waiting for Apple's transcode. */
export const uploadPreview = (
  ctx: AppleUtils.RequestContext,
  appId: string,
  platform: AppleUtils.Platform,
  input: UploadPreviewInput,
) =>
  Effect.gen(function* () {
    yield* requireReadableFiles([input.filePath]);
    const version = yield* getEditableVersion(ctx, appId, platform);
    const localization = yield* getOrCreateLocalization(version, input.locale);
    const set = yield* getOrCreatePreviewSet(localization, input.previewType);
    const preview = yield* wrapConnect("apple-upload-preview", async () =>
      set.uploadPreview(
        compact({
          filePath: input.filePath,
          waitForProcessing: true,
          previewFrameTimeCode: input.frameTime,
        }),
      ),
    );
    return {
      locale: input.locale,
      device: input.previewType,
      setId: set.id,
      previewId: preview.id,
      fileName: preview.attributes.fileName,
      state: previewState(preview),
    };
  });

// ── media sync ───────────────────────────────────────────────────

/** One planned/applied sync operation against a locale + device set. */
export interface SyncAction {
  readonly locale: string;
  readonly device: string;
  readonly action: "upload" | "replace" | "prune";
  readonly localFiles: number;
  readonly removedRemote: number;
}

export interface SyncMediaInput {
  readonly rootDir: string;
  /** Empty remote device sets that the local tree does not declare. */
  readonly prune: boolean;
  /** Compute and return the plan without mutating App Store Connect. */
  readonly dryRun: boolean;
}

/** Sync one locale's device sets in order, returning what was (or would be) done. */
const syncLocale = (
  ctx: AppleUtils.RequestContext,
  version: AppleUtils.AppStoreVersion,
  { locale, devices }: LocalLocale,
  input: SyncMediaInput,
) =>
  Effect.gen(function* () {
    const actions: SyncAction[] = [];
    const localization = input.dryRun
      ? yield* findLocalization(version, locale)
      : yield* getOrCreateLocalization(version, locale);
    const remoteSets = localization === null ? [] : yield* listScreenshotSets(localization);
    const localTypes = new Set(devices.map((device) => device.displayType));
    for (const device of devices) {
      const remoteSet = remoteSets.find(
        (set) => set.attributes.screenshotDisplayType === device.displayType,
      );
      const removedRemote =
        remoteSet === undefined ? 0 : remoteSet.attributes.appScreenshots.length;
      actions.push({
        locale,
        device: device.displayType,
        action: remoteSet === undefined ? "upload" : "replace",
        localFiles: device.files.length,
        removedRemote,
      });
      // localization is non-null off the dry-run path (getOrCreate always resolves one).
      if (!input.dryRun && localization !== null) {
        const set = remoteSet ?? (yield* createScreenshotSet(localization, device.displayType));
        if (remoteSet !== undefined) {
          yield* deleteScreenshotsOf(ctx, remoteSet);
        }
        for (const file of device.files) {
          yield* uploadOneScreenshot(set, file);
        }
      }
    }
    if (input.prune) {
      const orphanSets = remoteSets.filter(
        (set) =>
          !localTypes.has(set.attributes.screenshotDisplayType) &&
          set.attributes.appScreenshots.length > 0,
      );
      for (const remoteSet of orphanSets) {
        actions.push({
          locale,
          device: remoteSet.attributes.screenshotDisplayType,
          action: "prune",
          localFiles: 0,
          removedRemote: remoteSet.attributes.appScreenshots.length,
        });
        if (!input.dryRun) {
          yield* deleteScreenshotsOf(ctx, remoteSet);
        }
      }
    }
    return actions;
  });

/**
 * Sync every locale for real. A replacement deletes before it uploads, so a
 * failure must not interrupt the locales beside it: those finish. Locales not
 * started yet stay as they are, because the cause may well hit them too.
 */
const applyLocales = (
  locales: readonly LocalLocale[],
  apply: (locale: LocalLocale) => Effect.Effect<readonly SyncAction[], AppleConnectError>,
) =>
  Effect.gen(function* () {
    const failed: { readonly locale: string; readonly error: AppleConnectError }[] = [];
    const notStarted: string[] = [];
    const actions = yield* Effect.forEach(
      locales,
      (localLocale) =>
        Effect.suspend(() => {
          if (failed.length > 0) {
            notStarted.push(localLocale.locale);
            return Effect.succeed([]);
          }
          return apply(localLocale).pipe(
            Effect.catch((error) => {
              failed.push({ locale: localLocale.locale, error });
              return Effect.succeed([]);
            }),
          );
        }),
      { concurrency: LOCALE_CONCURRENCY },
    );
    const [first] = failed;
    if (first !== undefined) {
      const reasons = failed.map(({ locale, error }) => `${locale} (${error.message})`);
      return yield* new AppleConnectError({
        step: first.error.step,
        message: [
          `Media sync failed for ${reasons.join(", ")}. The screenshots there may be only partly uploaded.`,
          ...(notStarted.length === 0 ? [] : [`Not started: ${notStarted.join(", ")}.`]),
          "Fix the cause and run the command again.",
        ].join(" "),
      });
    }
    return actions.flat();
  });

/**
 * Declaratively sync a `screenshots/<locale>/<device>/*.png` tree to the editable
 * version: each local device set replaces its remote counterpart (the screenshots,
 * not the set, are deleted then re-uploaded). With `--prune`, remote device sets a
 * present locale does not declare locally are emptied. `--dry-run` returns the plan
 * only. Prune is scoped to locales present locally — a locale absent from the tree
 * is never touched. Every file is checked first, so an unreadable or
 * empty one changes no locale; for a failed upload see {@link applyLocales}.
 */
export const syncMedia = (
  ctx: AppleUtils.RequestContext,
  appId: string,
  platform: AppleUtils.Platform,
  input: SyncMediaInput,
) =>
  Effect.gen(function* () {
    const localLocales = yield* walkLocalTree(input.rootDir);
    yield* requireReadableFiles(
      localLocales.flatMap(({ devices }) => devices.flatMap((device) => device.files)),
    );
    const version = yield* getEditableVersion(ctx, appId, platform);
    const sync = (localLocale: LocalLocale) => syncLocale(ctx, version, localLocale, input);
    const actions = input.dryRun
      ? (yield* Effect.forEach(localLocales, sync, { concurrency: LOCALE_CONCURRENCY })).flat()
      : yield* applyLocales(localLocales, sync);
    return { dryRun: input.dryRun, prune: input.prune, actions };
  });
