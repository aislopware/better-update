import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import AppleUtils from "@expo/apple-utils";
import { Effect } from "effect";

import type { RequestContext } from "@expo/apple-utils";

import { syncMedia, uploadPreview, uploadScreenshots } from "./app-store-media";

const ctx = { token: "test-jwt" } as RequestContext;
const { IOS } = AppleUtils.Platform;
const { APP_IPHONE_67 } = AppleUtils.ScreenshotDisplayType;

/** Every call that would reach App Store Connect, in order. */
const calls: string[] = [];
let dir = "";
/** Locales of the editable version, and those whose uploads Apple refuses. */
let remoteLocales: readonly string[] = [];
let refusedLocales: readonly string[] = [];

/** A localization whose one remote set holds a screenshot. */
const localization = (locale: string) => ({
  id: `loc-${locale}`,
  attributes: { locale },
  getAppScreenshotSetsAsync: async () => [
    {
      id: `set-${locale}`,
      attributes: {
        screenshotDisplayType: APP_IPHONE_67,
        appScreenshots: [{ id: `old-${locale}` }],
      },
      uploadScreenshot: async ({ filePath }: { filePath: string }) => {
        calls.push(`upload ${locale} ${path.basename(filePath)}`);
        if (refusedLocales.includes(locale)) {
          throw new Error(`bad dimensions in ${locale}`);
        }
        // A real upload takes time, so that another locale can fail during it.
        await new Promise((resolve) => {
          setTimeout(resolve, 5);
        });
        return {
          id: "shot",
          attributes: { fileName: path.basename(filePath) },
          isFailed: () => false,
          isComplete: () => true,
        };
      },
    },
  ],
});

beforeEach(async () => {
  calls.length = 0;
  remoteLocales = ["en-US", "fr-FR"];
  refusedLocales = [];
  dir = await mkdtemp(path.join(tmpdir(), "bu-media-"));
  vi.spyOn(AppleUtils.App, "infoAsync").mockImplementation(async () => {
    calls.push("read app");
    return {
      getEditAppStoreVersionAsync: async () => ({
        getLocalizationsAsync: async () => remoteLocales.map(localization),
      }),
    } as unknown as AppleUtils.App;
  });
  vi.spyOn(AppleUtils.AppScreenshot, "deleteAsync").mockImplementation(async (_, { id }) => {
    calls.push(`delete ${id}`);
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

const writeTree = async (files: Record<string, string>) =>
  Promise.all(
    Object.entries(files).map(async ([name, content]) => {
      await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
      await writeFile(path.join(dir, name), content);
    }),
  );

describe(uploadScreenshots, () => {
  const upload = (file: string) =>
    uploadScreenshots(ctx, "app-1", IOS, {
      locale: "en-US",
      displayType: APP_IPHONE_67,
      files: [path.join(dir, file)],
      replace: true,
    }).pipe(Effect.provide(NodeServices.layer));

  it.effect.each(["typo.png", "empty.png", "folder.png"])(
    "touches nothing on App Store Connect for %s",
    (file) =>
      Effect.gen(function* () {
        yield* Effect.promise(async () =>
          writeTree({ "empty.png": "", "folder.png/inner.png": "x" }),
        );
        const error = yield* upload(file).pipe(Effect.flip);
        expect(error._tag).toBe("InvalidArgumentError");
        expect(error.message).toContain(file);
        expect(calls).toStrictEqual([]);
      }),
  );

  it.effect("replaces the set with a readable file", () =>
    Effect.gen(function* () {
      yield* Effect.promise(async () => writeTree({ "shot.png": "x" }));
      const result = yield* upload("shot.png");
      expect(result.cleared).toBe(1);
      expect(calls).toStrictEqual(["read app", "delete old-en-US", "upload en-US shot.png"]);
    }),
  );
});

describe(uploadPreview, () => {
  it.effect("creates nothing for a file that does not exist", () =>
    Effect.gen(function* () {
      const error = yield* uploadPreview(ctx, "app-1", IOS, {
        locale: "de-DE",
        previewType: AppleUtils.PreviewType.IPHONE_67,
        filePath: path.join(dir, "typo.mp4"),
      }).pipe(Effect.provide(NodeServices.layer), Effect.flip);
      expect(error.message).toContain("typo.mp4");
      expect(calls).toStrictEqual([]);
    }),
  );
});

describe(syncMedia, () => {
  const sync = (options: { readonly dryRun: boolean }) =>
    syncMedia(ctx, "app-1", IOS, { rootDir: dir, prune: false, ...options }).pipe(
      Effect.provide(NodeServices.layer),
    );

  it.effect.each([{ dryRun: false }, { dryRun: true }])(
    "changes no locale when a later one has an unreadable image ($dryRun)",
    (options) =>
      Effect.gen(function* () {
        yield* Effect.promise(async () => {
          await writeTree({ "en-US/iphone-67/1.png": "x", "fr-FR/iphone-67/1.png": "x" });
          await symlink(path.join(dir, "gone.png"), path.join(dir, "fr-FR/iphone-67/2.png"));
        });
        const error = yield* sync(options).pipe(Effect.flip);
        expect(error.message).toContain("2.png");
        expect(calls).toStrictEqual([]);
      }),
  );

  it.live("finishes the running locales and starts no other when an upload fails", () =>
    Effect.gen(function* () {
      remoteLocales = ["de-DE", "en-US", "es-ES", "fr-FR", "it", "ja"];
      refusedLocales = ["de-DE"];
      yield* Effect.promise(async () =>
        writeTree(
          Object.fromEntries(
            remoteLocales.flatMap((locale) =>
              ["1.png", "2.png"].map((name) => [`${locale}/iphone-67/${name}`, "x"] as const),
            ),
          ),
        ),
      );
      const error = yield* sync({ dryRun: false }).pipe(Effect.flip);

      expect(error._tag).toBe("AppleConnectError");
      expect(error.message).toContain("de-DE (bad dimensions in de-DE)");
      expect(error.message).toContain("Not started: it, ja.");
      for (const locale of ["en-US", "es-ES", "fr-FR"]) {
        expect(calls.filter((call) => call.includes(locale))).toStrictEqual([
          `delete old-${locale}`,
          `upload ${locale} 1.png`,
          `upload ${locale} 2.png`,
        ]);
        expect(error.message).not.toContain(locale);
      }
      expect(calls).not.toContain("delete old-it");
      expect(calls).not.toContain("delete old-ja");
    }),
  );

  it.effect("keeps the plan and the upload order of each locale", () =>
    Effect.gen(function* () {
      yield* Effect.promise(async () =>
        writeTree({
          "en-US/iphone-67/10.png": "x",
          "en-US/iphone-67/2.png": "x",
          "fr-FR/iphone-67/1.png": "x",
        }),
      );
      const result = yield* sync({ dryRun: false });
      expect(result.actions.map((action) => [action.locale, action.localFiles])).toStrictEqual([
        ["en-US", 2],
        ["fr-FR", 1],
      ]);
      expect(calls.filter((call) => call.includes("en-US"))).toStrictEqual([
        "delete old-en-US",
        "upload en-US 2.png",
        "upload en-US 10.png",
      ]);
    }),
  );
});
