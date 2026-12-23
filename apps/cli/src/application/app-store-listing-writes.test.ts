/**
 * The listing commands write partial updates: whatever the user did not pass must
 * not be in the request, or Apple clears it.
 */
import { it } from "@effect/vitest";
import AppleUtils from "@expo/apple-utils";
import { Effect } from "effect";

import type { RequestContext } from "@expo/apple-utils";

import { setAgeRating } from "./app-store-age-rating";
import { pushConfig } from "./app-store-config";
import { localizeAppInfo, setCategories } from "./app-store-info";
import { setReviewDetail } from "./app-store-review";
import { localizeVersion } from "./app-store-versions";

const ctx = { token: "test-jwt" } as RequestContext;
const { IOS } = AppleUtils.Platform;

const sent = vi.fn<(method: string, path: string, data: unknown) => void>();
const getLocalizations = vi.fn<() => Promise<unknown[]>>();
const getReviewDetail = vi.fn<() => Promise<unknown>>();

const version = {
  id: "version-1",
  getLocalizationsAsync: getLocalizations,
  getAppStoreReviewDetailAsync: getReviewDetail,
};
const appInfo = {
  id: "info-1",
  attributes: { primaryCategory: { id: "GAMES" }, secondaryCategory: { id: "UTILITIES" } },
  getLocalizationsAsync: getLocalizations,
  getAgeRatingDeclarationAsync: async () => ({ id: "rating-1", attributes: {} }),
};

beforeEach(() => {
  sent.mockReset();
  getReviewDetail.mockReset();
  getLocalizations.mockReset();
  getLocalizations.mockResolvedValue([{ id: "loc-en", attributes: { locale: "en-US" } }]);
  vi.spyOn(AppleUtils.App, "infoAsync").mockResolvedValue({
    getEditAppStoreVersionAsync: async () => version,
    getEditAppInfoAsync: async () => appInfo,
  } as unknown as AppleUtils.App);
  vi.spyOn(AppleUtils.AppInfo, "infoAsync").mockResolvedValue(
    appInfo as unknown as AppleUtils.AppInfo,
  );
  vi.stubGlobal("fetch", async (url: string, init: { method: string; body: string }) => {
    const { data } = JSON.parse(init.body) as { data: unknown };
    sent(init.method, new URL(url).pathname, data);
    return Response.json({ data: { id: "created-1" } });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe(localizeVersion, () => {
  it.effect("updates only the field that was passed", () =>
    Effect.gen(function* () {
      yield* localizeVersion(ctx, "app-1", IOS, { locale: "en-US", whatsNew: "Bug fixes" });
      expect(sent.mock.calls).toStrictEqual([
        [
          "PATCH",
          "/v1/appStoreVersionLocalizations/loc-en",
          {
            type: "appStoreVersionLocalizations",
            id: "loc-en",
            attributes: { whatsNew: "Bug fixes" },
          },
        ],
      ]);
    }),
  );

  it.effect("creates a missing locale with its copy in one request", () =>
    Effect.gen(function* () {
      yield* localizeVersion(ctx, "app-1", IOS, { locale: "fr-FR", description: "Bonjour" });
      expect(sent.mock.calls).toStrictEqual([
        [
          "POST",
          "/v1/appStoreVersionLocalizations",
          {
            type: "appStoreVersionLocalizations",
            attributes: { locale: "fr-FR", description: "Bonjour" },
            relationships: {
              appStoreVersion: { data: { type: "appStoreVersions", id: "version-1" } },
            },
          },
        ],
      ]);
    }),
  );
});

describe(pushConfig, () => {
  it.effect("reads the localizations once and writes each locale in document order", () =>
    Effect.gen(function* () {
      const result = yield* pushConfig(ctx, "app-1", IOS, {
        localizations: [
          { locale: "fr-FR", whatsNew: "Un" },
          { locale: "de-DE" },
          { locale: "en-US", whatsNew: "One" },
          { locale: "fr-FR", keywords: "deux" },
        ],
      });
      expect(result).toStrictEqual({
        applied: 3,
        locales: ["fr-FR", "en-US", "fr-FR"],
        skipped: ["de-DE"],
      });
      expect(getLocalizations).toHaveBeenCalledTimes(1);
      expect(sent.mock.calls.map(([method, path]) => `${method} ${path}`)).toStrictEqual([
        "POST /v1/appStoreVersionLocalizations",
        "PATCH /v1/appStoreVersionLocalizations/loc-en",
        "PATCH /v1/appStoreVersionLocalizations/created-1",
      ]);
    }),
  );
});

describe(localizeAppInfo, () => {
  it.effect("updates only the field that was passed", () =>
    Effect.gen(function* () {
      yield* localizeAppInfo(ctx, "app-1", { locale: "en-US", subtitle: "Fast" });
      expect(sent.mock.calls).toStrictEqual([
        [
          "PATCH",
          "/v1/appInfoLocalizations/loc-en",
          { type: "appInfoLocalizations", id: "loc-en", attributes: { subtitle: "Fast" } },
        ],
      ]);
    }),
  );

  it.effect("creates a missing locale under the App Info", () =>
    Effect.gen(function* () {
      yield* localizeAppInfo(ctx, "app-1", { locale: "fr-FR", name: "Appli", subtitle: "Vite" });
      expect(sent.mock.calls).toStrictEqual([
        [
          "POST",
          "/v1/appInfoLocalizations",
          {
            type: "appInfoLocalizations",
            attributes: { locale: "fr-FR", name: "Appli", subtitle: "Vite" },
            relationships: { appInfo: { data: { type: "appInfos", id: "info-1" } } },
          },
        ],
      ]);
    }),
  );

  it.effect("asks for the name that a new locale needs", () =>
    Effect.gen(function* () {
      const error = yield* localizeAppInfo(ctx, "app-1", {
        locale: "fr-FR",
        subtitle: "Vite",
      }).pipe(Effect.flip);
      expect(error._tag).toBe("InvalidArgumentError");
      expect(error.message).toContain("--name");
      expect(sent).not.toHaveBeenCalled();
    }),
  );
});

describe(setCategories, () => {
  it.effect("sends only the selected slots", () =>
    Effect.gen(function* () {
      const result = yield* setCategories(ctx, "app-1", {
        secondaryCategory: AppleUtils.AppCategoryId.UTILITIES,
      });
      expect(sent.mock.calls).toStrictEqual([
        [
          "PATCH",
          "/v1/appInfos/info-1",
          {
            type: "appInfos",
            id: "info-1",
            relationships: {
              secondaryCategory: { data: { type: "appCategories", id: "UTILITIES" } },
            },
          },
        ],
      ]);
      expect(result).toMatchObject({ primaryCategory: "GAMES", secondaryCategory: "UTILITIES" });
    }),
  );
});

describe(setAgeRating, () => {
  it.effect("sends only the fields of the document", () =>
    Effect.gen(function* () {
      yield* setAgeRating(ctx, "app-1", { violenceCartoonOrFantasy: "INFREQUENT_OR_MILD" });
      expect(sent.mock.calls).toStrictEqual([
        [
          "PATCH",
          "/v1/ageRatingDeclarations/rating-1",
          {
            type: "ageRatingDeclarations",
            id: "rating-1",
            attributes: { violenceCartoonOrFantasy: "INFREQUENT_OR_MILD" },
          },
        ],
      ]);
    }),
  );

  it.effect.each(["kidsAgeBand", "developerAgeRatingInfoUrl"])("clears %s with null", (key) =>
    Effect.gen(function* () {
      yield* setAgeRating(ctx, "app-1", { [key]: null });
      expect(sent.mock.calls).toStrictEqual([
        [
          "PATCH",
          "/v1/ageRatingDeclarations/rating-1",
          { type: "ageRatingDeclarations", id: "rating-1", attributes: { [key]: null } },
        ],
      ]);
    }),
  );

  it.effect.each(["violenceRealistic", "gambling"])("refuses null for %s", (key) =>
    Effect.gen(function* () {
      const error = yield* setAgeRating(ctx, "app-1", { [key]: null }).pipe(Effect.flip);
      expect(error.message).toContain(`--from ${key} must be`);
      expect(sent).not.toHaveBeenCalled();
    }),
  );
});

describe(setReviewDetail, () => {
  it.effect("updates only the field that was passed", () =>
    Effect.gen(function* () {
      getReviewDetail.mockResolvedValue({
        id: "detail-1",
        attributes: { demoAccountRequired: true },
      });
      const result = yield* setReviewDetail(ctx, "app-1", IOS, { notes: "Hello" });
      expect(sent.mock.calls).toStrictEqual([
        [
          "PATCH",
          "/v1/appStoreReviewDetails/detail-1",
          { type: "appStoreReviewDetails", id: "detail-1", attributes: { notes: "Hello" } },
        ],
      ]);
      expect(result.demoAccountRequired).toBe(true);
    }),
  );

  it.effect("creates the detail in one request, demo account included", () =>
    Effect.gen(function* () {
      getReviewDetail.mockResolvedValue(null);
      const attributes = {
        contactEmail: "review@example.com",
        demoAccountName: "demo",
        demoAccountPassword: "not-a-real-password",
        demoAccountRequired: false,
      };
      yield* setReviewDetail(ctx, "app-1", IOS, attributes);
      expect(sent.mock.calls).toStrictEqual([
        [
          "POST",
          "/v1/appStoreReviewDetails",
          {
            type: "appStoreReviewDetails",
            attributes,
            relationships: {
              appStoreVersion: { data: { type: "appStoreVersions", id: "version-1" } },
            },
          },
        ],
      ]);
    }),
  );

  it.effect("requires the demo account of a new detail that has full credentials", () =>
    Effect.gen(function* () {
      getReviewDetail.mockResolvedValue(null);
      const result = yield* setReviewDetail(ctx, "app-1", IOS, {
        demoAccountName: "demo",
        demoAccountPassword: "not-a-real-password",
      });
      expect(result.demoAccountRequired).toBe(true);
    }),
  );
});
