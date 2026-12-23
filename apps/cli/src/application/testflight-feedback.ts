/**
 * TestFlight **beta feedback** — the screenshot feedback and crash feedback
 * testers send from the TestFlight app (App Store Connect › TestFlight ›
 * Feedback). Backs `testflight feedback list`.
 *
 * Read over the PUBLIC ASC REST API (JWT auth, CI-safe) rather than the
 * apple-utils entity layer: `App.getBetaFeedback*Async` routes through `fetchAllModelsAsync` ->
 * `fetchAllPagesAsync()`, which walks EVERY `links.next` page, so a `--limit 5`
 * on a busy app would drain the whole collection. Here paging stops as soon as
 * `limit` rows are collected.
 *
 * Apple splits feedback into two sibling collections that share every attribute
 * but the attachment (`screenshots` vs. a crash log), so both are fetched
 * concurrently with the same filter and merged newest-first. Read-only: the API
 * has no reply endpoint. A crash submission's log text IS reachable
 * (`GET /v1/betaFeedbackCrashSubmissions/{id}/crashLog`, or apple-utils'
 * `BetaCrashLog.getCrashLogAsync`) at one request per row — deliberately not
 * fetched by a list command.
 */
import { toDbNull } from "@better-update/type-guards";
import { Effect, Schema, SchemaGetter } from "effect";

import type AppleUtils from "@expo/apple-utils";

import {
  ASC_MAX_PAGE_SIZE,
  ascRequest,
  AscPageLinks,
  AscRelation,
  collectAscPages,
} from "../lib/asc-rest";
import { AppStoreError } from "../lib/exit-codes";
import { ambiguousBuildVersion } from "./app-store-versions";

import type { AppleConnectError } from "../lib/apple-asc-connect";
import type { FetchFn } from "../lib/asc-build-upload";
import type { BuildMatch } from "./app-store-versions";

/** Which of the two ASC feedback collections a submission came from. */
export type FeedbackKind = "screenshot" | "crash";

const COLLECTIONS: Readonly<Record<FeedbackKind, string>> = {
  screenshot: "betaFeedbackScreenshotSubmissions",
  crash: "betaFeedbackCrashSubmissions",
};

/** A screenshot attached to tester feedback; Apple's `url` expires at `expiresAt`. */
export interface FeedbackScreenshotView {
  readonly url: string;
  readonly width: number;
  readonly height: number;
  readonly expiresAt: string;
}

/** The build a submission came from, resolved from the response's `included`. */
export interface FeedbackBuildView {
  readonly id: string;
  readonly version: string | null;
}

/** A feedback submission projected to the fields the CLI surfaces. */
export interface FeedbackView {
  readonly id: string;
  readonly kind: FeedbackKind;
  readonly createdDate: string;
  readonly comment: string | null;
  readonly email: string | null;
  readonly deviceModel: string;
  readonly deviceFamily: string;
  readonly osVersion: string;
  readonly appPlatform: string;
  readonly devicePlatform: string;
  readonly locale: string;
  readonly timeZone: string;
  readonly architecture: string;
  readonly connectionType: string;
  readonly batteryPercentage: number | null;
  readonly appUptimeInMilliseconds: number | null;
  readonly buildBundleId: string | null;
  /** Null when Apple returned no `build` relationship for the submission. */
  readonly build: FeedbackBuildView | null;
  /** Always empty for `crash` feedback — Apple attaches images to screenshot feedback only. */
  readonly screenshots: readonly FeedbackScreenshotView[];
}

// ── Response schemas ─────────────────────────────────────────────────────────

const ScreenshotImage = Schema.Struct({
  url: Schema.String.pipe(Schema.withDecodingDefaultType(Effect.succeed(""))),
  width: Schema.Number.pipe(Schema.withDecodingDefaultType(Effect.succeed(0))),
  height: Schema.Number.pipe(Schema.withDecodingDefaultType(Effect.succeed(0))),
  expirationDate: Schema.String.pipe(Schema.withDecodingDefaultType(Effect.succeed(""))),
});

/**
 * Decoded leniently — ASC omits null-valued attributes rather than sending them,
 * so every field carries its own default and the projection below reads them
 * straight through.
 */
// v4's decoding defaults only cover a MISSING key — v3's `nullable: true` option
// is gone — so an explicitly-null attribute is folded into the fallback by an
// extra decode step before the default applies.
const textAttribute = Schema.NullOr(Schema.String).pipe(
  Schema.decodeTo(Schema.String, {
    decode: SchemaGetter.transform((value: string | null) => (value === null ? "" : value)),
    encode: SchemaGetter.passthroughSubtype(),
  }),
  Schema.withDecodingDefaultType(Effect.succeed("")),
);
const nullableText = Schema.NullOr(Schema.String).pipe(
  Schema.withDecodingDefaultType(Effect.succeed(null)),
);
const nullableNumber = Schema.NullOr(Schema.Number).pipe(
  Schema.withDecodingDefaultType(Effect.succeed(null)),
);

const FeedbackAttributes = Schema.Struct({
  createdDate: textAttribute,
  comment: nullableText,
  email: nullableText,
  deviceModel: textAttribute,
  deviceFamily: textAttribute,
  osVersion: textAttribute,
  appPlatform: textAttribute,
  devicePlatform: textAttribute,
  locale: textAttribute,
  timeZone: textAttribute,
  architecture: textAttribute,
  connectionType: textAttribute,
  batteryPercentage: nullableNumber,
  appUptimeInMilliseconds: nullableNumber,
  buildBundleId: nullableText,
  screenshots: Schema.NullOr(Schema.Array(ScreenshotImage)).pipe(
    Schema.withDecodingDefaultType(Effect.succeed([])),
  ),
});

/** Stand-in for a resource that arrived without an `attributes` object at all. */
const EMPTY_ATTRIBUTES = Schema.decodeUnknownSync(FeedbackAttributes)({});

const FeedbackResource = Schema.Struct({
  id: Schema.String,
  attributes: Schema.optional(FeedbackAttributes),
  relationships: Schema.optional(Schema.Struct({ build: AscRelation })),
});

const IncludedResource = Schema.Struct({
  type: Schema.optional(Schema.String),
  id: Schema.String,
  attributes: Schema.optional(
    Schema.Struct({ version: Schema.optional(Schema.NullOr(Schema.String)) }),
  ),
});

const FeedbackResponse = Schema.Struct({
  data: Schema.Array(FeedbackResource),
  included: Schema.optional(Schema.Array(IncludedResource)),
  links: AscPageLinks,
});

const BuildLookupResponse = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      relationships: Schema.optional(Schema.Struct({ preReleaseVersion: AscRelation })),
    }),
  ),
  /** The pre-release versions: which platform and marketing version a build is of. */
  included: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        attributes: Schema.optional(
          Schema.Struct({
            platform: Schema.optional(Schema.NullOr(Schema.String)),
            version: Schema.optional(Schema.NullOr(Schema.String)),
          }),
        ),
      }),
    ),
  ),
});

/** Name the builds of a lookup by platform and marketing version, in response order. */
const toBuildMatches = ({
  data,
  included = [],
}: typeof BuildLookupResponse.Type): readonly BuildMatch[] =>
  data.map(({ id, relationships }) => {
    const versionId = relationships?.preReleaseVersion?.data?.id;
    const version = included.find((entry) => entry.id === versionId)?.attributes;
    return { id, platform: version?.platform, appVersion: version?.version };
  });

// ── Projection ───────────────────────────────────────────────────────────────

type FeedbackResourceType = (typeof FeedbackResponse.Type)["data"][number];
type IncludedResourceType = (typeof FeedbackResponse.Type)["included"];

const toScreenshots = (
  images: readonly (typeof ScreenshotImage.Type)[],
): readonly FeedbackScreenshotView[] =>
  images.map((image) => ({
    url: image.url,
    width: image.width,
    height: image.height,
    expiresAt: image.expirationDate,
  }));

/** Project one decoded resource; every attribute already carries a schema default. */
const toView = (
  kind: FeedbackKind,
  resource: FeedbackResourceType,
  builds: ReadonlyMap<string, string | null>,
): FeedbackView => {
  const attributes = resource.attributes ?? EMPTY_ATTRIBUTES;
  const buildId = resource.relationships?.build?.data?.id;
  return {
    ...attributes,
    id: resource.id,
    kind,
    build: buildId === undefined ? null : { id: buildId, version: toDbNull(builds.get(buildId)) },
    screenshots: kind === "crash" ? [] : toScreenshots(attributes.screenshots ?? []),
  };
};

/** Index the response's `included` builds by id so each row can name its build. */
const indexBuilds = (included: IncludedResourceType): ReadonlyMap<string, string | null> =>
  new Map(
    (included ?? [])
      .filter((entry) => entry.type === undefined || entry.type === "builds")
      .map((entry) => [entry.id, toDbNull(entry.attributes?.version)]),
  );

// ── Build selector ───────────────────────────────────────────────────────────

export interface FeedbackBuildSelector {
  readonly buildId: string | undefined;
  readonly buildVersion: string | undefined;
  /** ASC `Platform` name (e.g. `IOS`); disambiguates a build number shared across platforms. */
  readonly platform: string | undefined;
}

/**
 * Resolve `--build` / `--build-version` to an ASC build id **owned by this app**.
 * Both paths query `/v1/builds` scoped by `filter[app]`, so a wrong or foreign
 * build id fails loudly instead of silently filtering the feedback list down to
 * nothing, and `--platform` disambiguates a build number that exists on more
 * than one platform. One that still matches several builds fails and lists them:
 * the feedback of a guessed build would look like the answer.
 *
 * Deliberately not `app-store-versions`' `resolveBuild`: that one is for
 * commands acting *on* a build, so it trusts `--build` unchecked, ignores
 * platform, and fails when no selector was given. Here the selector is an
 * optional filter (absent -> `undefined`, list everything) and a bad id must be
 * an error rather than an empty table.
 */
export const resolveFeedbackBuildId = (
  ctx: AppleUtils.RequestContext,
  appId: string,
  selector: FeedbackBuildSelector,
  fetchFn?: FetchFn,
): Effect.Effect<string | undefined, AppleConnectError | AppStoreError> => {
  const { buildId, buildVersion } = selector;
  if (buildId === undefined && buildVersion === undefined) {
    return Effect.succeed(undefined);
  }
  const params = new URLSearchParams({
    "filter[app]": appId,
    // More than one only to detect and list an ambiguous build number.
    limit: "10",
    sort: "-uploadedDate",
    include: "preReleaseVersion",
  });
  if (buildId !== undefined) {
    params.set("filter[id]", buildId);
  } else if (buildVersion !== undefined) {
    params.set("filter[version]", buildVersion);
  }
  if (selector.platform !== undefined) {
    params.set("filter[preReleaseVersion.platform]", selector.platform);
  }
  return ascRequest({
    ctx,
    fetchFn,
    step: "apple-resolve-feedback-build",
    url: `/v1/builds?${params.toString()}`,
    schema: BuildLookupResponse,
  }).pipe(
    Effect.flatMap((response) => {
      const [match, ...others] = response.data;
      if (match !== undefined && others.length > 0) {
        return Effect.fail(ambiguousBuildVersion(String(buildVersion), toBuildMatches(response)));
      }
      if (match !== undefined) {
        return Effect.succeed(match.id);
      }
      const platform = selector.platform === undefined ? "" : ` on platform ${selector.platform}`;
      return Effect.fail(
        new AppStoreError({
          message:
            buildId === undefined
              ? `No uploaded build with version ${String(buildVersion)} found for this app${platform}.`
              : `Build ${buildId} does not belong to this app${platform}.`,
        }),
      );
    }),
  );
};

// ── Listing ──────────────────────────────────────────────────────────────────

export interface ListFeedbackInput {
  /** Which collections to read. */
  readonly kinds: readonly FeedbackKind[];
  /** Already resolved + validated by {@link resolveFeedbackBuildId}. */
  readonly buildId: string | undefined;
  readonly deviceModel: string | undefined;
  readonly osVersion: string | undefined;
  /** ASC `Platform` name (e.g. `IOS`). */
  readonly platform: string | undefined;
  readonly testerId: string | undefined;
  readonly limit: number;
  /** Injectable for tests; defaults to global fetch. */
  readonly fetchFn?: FetchFn;
}

const firstPageUrl = (appId: string, kind: FeedbackKind, input: ListFeedbackInput): string => {
  // `--device-model` drops rows after they arrive, so it needs full pages: small
  // ones would use up the page cap before a match further back is reached.
  const pageSize =
    input.deviceModel === undefined ? Math.min(input.limit, ASC_MAX_PAGE_SIZE) : ASC_MAX_PAGE_SIZE;
  const params = new URLSearchParams({
    limit: String(pageSize),
    sort: "-createdDate",
    include: "build",
  });
  if (input.buildId !== undefined) {
    params.set("filter[build]", input.buildId);
  }
  if (input.osVersion !== undefined) {
    params.set("filter[osVersion]", input.osVersion);
  }
  if (input.platform !== undefined) {
    params.set("filter[appPlatform]", input.platform);
  }
  if (input.testerId !== undefined) {
    params.set("filter[tester]", input.testerId);
  }
  // `--device-model` is matched client-side on purpose: ASC treats a comma in a
  // filter value as the multi-value OR separator, and every device model
  // identifier contains one (`iPhone14,2` would ask for "iPhone14" OR "2").
  return `/v1/apps/${appId}/${COLLECTIONS[kind]}?${params.toString()}`;
};

/** Newest-first ordering by parsed instant; unparseable dates sort last. */
const byNewest = (left: FeedbackView, right: FeedbackView): number => {
  const leftTime = Date.parse(left.createdDate);
  const rightTime = Date.parse(right.createdDate);
  if (Number.isNaN(leftTime)) {
    return Number.isNaN(rightTime) ? 0 : 1;
  }
  return Number.isNaN(rightTime) ? -1 : rightTime - leftTime;
};

/** Collect up to `limit` matching rows of one collection. */
const listCollection = (
  ctx: AppleUtils.RequestContext,
  appId: string,
  kind: FeedbackKind,
  input: ListFeedbackInput,
): Effect.Effect<readonly FeedbackView[], AppleConnectError> => {
  const wanted = input.deviceModel?.trim().toLowerCase();
  return collectAscPages({
    ctx,
    fetchFn: input.fetchFn,
    step: `apple-list-beta-feedback-${kind}`,
    url: firstPageUrl(appId, kind, input),
    schema: FeedbackResponse,
    limit: input.limit,
    rowsOf: (page) => {
      const builds = indexBuilds(page.included);
      return page.data
        .map((resource) => toView(kind, resource, builds))
        .filter((view) => wanted === undefined || view.deviceModel.toLowerCase() === wanted);
    },
  });
};

/**
 * List an app's TestFlight feedback, newest first. The two collections are read
 * concurrently and merged; `limit` caps both the per-collection walk and the
 * merged result.
 */
export const listFeedback = (
  ctx: AppleUtils.RequestContext,
  appId: string,
  input: ListFeedbackInput,
): Effect.Effect<readonly FeedbackView[], AppleConnectError> =>
  Effect.all(
    input.kinds.map((kind) => listCollection(ctx, appId, kind, input)),
    { concurrency: 2 },
  ).pipe(Effect.map((pages) => pages.flat().toSorted(byNewest).slice(0, input.limit)));
