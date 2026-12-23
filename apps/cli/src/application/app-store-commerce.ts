/**
 * App Store Connect **pricing & availability**. Backs `app-store pricing show`,
 * `app-store availability show/set`, and `app-store territories`. All Token/CI-safe.
 * Pricing stays read-only (set requires a signed Paid Apps Agreement and replaces
 * the whole schedule — out of scope). Availability uses the v2 REST resources:
 * apple-utils only knows the `availableTerritories` relationship of the app, which
 * Apple no longer documents.
 */
import { toDbNull } from "@better-update/type-guards";
// @expo/apple-utils is ncc-bundled CJS; the `Territory`/`App` managers are read off
// the default import (see apple-asc-connect.ts for the rationale).
import AppleUtils from "@expo/apple-utils";
import { Effect, Schema } from "effect";

import { AppleConnectError, wrapConnect } from "../lib/apple-asc-connect";
import {
  ASC_MAX_PAGE_SIZE,
  AscPageLinks,
  AscRelation,
  ascRelation,
  ascRequest,
  collectAscPages,
  patchAscResource,
} from "../lib/asc-rest";
import { AppStoreError, InvalidArgumentError } from "../lib/exit-codes";
import { getApp } from "./app-store-versions";

// ── Pricing ──────────────────────────────────────────────────────

/** One manual price row of a price schedule. */
export interface PriceRow {
  readonly territory: string | null;
  readonly pricePoint: string | null;
  /** What the customer pays, in the territory's currency. */
  readonly customerPrice: string | null;
  readonly startDate: string | null;
}

/** An app's current price schedule, or `hasSchedule=false` when never priced. */
export interface PricingView {
  readonly hasSchedule: boolean;
  readonly baseTerritory: string | null;
  readonly manualPrices: readonly PriceRow[];
  readonly automaticPriceCount: number;
}

const PricesPage = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      attributes: Schema.optional(
        Schema.Struct({ startDate: Schema.optional(Schema.NullOr(Schema.String)) }),
      ),
      relationships: Schema.optional(
        Schema.Struct({ appPricePoint: AscRelation, territory: AscRelation }),
      ),
    }),
  ),
  included: Schema.optional(
    Schema.Array(
      Schema.Struct({
        type: Schema.String,
        id: Schema.String,
        attributes: Schema.optional(
          Schema.Struct({ customerPrice: Schema.optional(Schema.NullOr(Schema.String)) }),
        ),
      }),
    ),
  ),
  links: AscPageLinks,
});

const priceRows = (page: typeof PricesPage.Type): readonly PriceRow[] => {
  const customerPrices = new Map(
    (page.included ?? [])
      .filter((entry) => entry.type === "appPricePoints")
      .map((entry) => [entry.id, entry.attributes?.customerPrice]),
  );
  return page.data.map(({ attributes, relationships }) => {
    const pricePoint = toDbNull(relationships?.appPricePoint?.data?.id);
    return {
      territory: toDbNull(relationships?.territory?.data?.id),
      pricePoint,
      customerPrice: pricePoint === null ? null : toDbNull(customerPrices.get(pricePoint)),
      startDate: toDbNull(attributes?.startDate),
    };
  });
};

/**
 * Read the app's current price schedule (base territory + manually-set prices).
 * The schedule itself can include neither the price points nor more than 50
 * prices, so the prices are read from their own collections.
 */
export const showPricing = (ctx: AppleUtils.RequestContext, appId: string) =>
  Effect.gen(function* () {
    const app = yield* getApp(ctx, appId);
    const schedule = yield* wrapConnect("apple-get-price-schedule", async () =>
      app.getPriceScheduleAsync({ query: { includes: ["baseTerritory"] } }),
    );
    if (schedule === null) {
      return {
        hasSchedule: false,
        baseTerritory: null,
        manualPrices: [],
        automaticPriceCount: 0,
      } satisfies PricingView;
    }
    const listPrices = (kind: "manualPrices" | "automaticPrices", query: string) =>
      collectAscPages({
        ctx,
        step: "apple-list-prices",
        url: `/v1/appPriceSchedules/${schedule.id}/${kind}?limit=${ASC_MAX_PAGE_SIZE}${query}`,
        schema: PricesPage,
        rowsOf: priceRows,
      });
    const [manualPrices, automaticPrices] = yield* Effect.all(
      [
        listPrices("manualPrices", "&include=appPricePoint,territory"),
        listPrices("automaticPrices", ""),
      ],
      { concurrency: 2 },
    );
    return {
      hasSchedule: true,
      baseTerritory: toDbNull(schedule.attributes.baseTerritory?.id),
      manualPrices,
      automaticPriceCount: automaticPrices.length,
    } satisfies PricingView;
  });

// ── Availability ─────────────────────────────────────────────────

/** One territory the app is (or can be) available in. */
export interface TerritoryRow {
  readonly id: string;
  readonly currency: string | null;
}

const AvailabilityResponse = Schema.Struct({
  data: Schema.NullOr(Schema.Struct({ id: Schema.String })),
});

const TerritoryAvailabilitiesPage = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      attributes: Schema.Struct({ available: Schema.Boolean }),
      relationships: Schema.Struct({
        territory: Schema.Struct({ data: Schema.Struct({ id: Schema.String }) }),
      }),
    }),
  ),
  included: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        attributes: Schema.optional(Schema.Struct({ currency: Schema.optional(Schema.String) })),
      }),
    ),
  ),
  links: AscPageLinks,
});

/** The app's sale status in one territory; `id` addresses the row for an update. */
interface TerritoryAvailability {
  readonly id: string;
  readonly territory: TerritoryRow;
  readonly available: boolean;
}

/** Read every territory row of the app, or `null` when its availability was never set. */
const getAvailability = (
  ctx: AppleUtils.RequestContext,
  appId: string,
): Effect.Effect<readonly TerritoryAvailability[] | null, AppleConnectError> =>
  Effect.gen(function* () {
    const { data } = yield* ascRequest({
      ctx,
      step: "apple-get-availability",
      url: `/v1/apps/${appId}/appAvailabilityV2`,
      schema: AvailabilityResponse,
    }).pipe(
      Effect.catchIf(
        (error) => error.status === 404,
        // An unknown app is a 404 too: `getApp` fails for that one.
        () => getApp(ctx, appId).pipe(Effect.as({ data: null })),
      ),
    );
    if (data === null) {
      return null;
    }
    return yield* collectAscPages({
      ctx,
      step: "apple-list-territory-availabilities",
      url: `/v2/appAvailabilities/${data.id}/territoryAvailabilities?include=territory&limit=${ASC_MAX_PAGE_SIZE}`,
      schema: TerritoryAvailabilitiesPage,
      rowsOf: (page) => {
        const currencies = new Map(
          (page.included ?? []).map((entry) => [entry.id, entry.attributes?.currency]),
        );
        return page.data.map((row): TerritoryAvailability => {
          const { id } = row.relationships.territory.data;
          return {
            id: row.id,
            territory: { id, currency: toDbNull(currencies.get(id)) },
            available: row.attributes.available,
          };
        });
      },
    });
  });

/** List the territories the app is currently available in (~175 worldwide). */
export const showAvailability = (
  ctx: AppleUtils.RequestContext,
  appId: string,
): Effect.Effect<readonly TerritoryRow[], AppleConnectError> =>
  getAvailability(ctx, appId).pipe(
    Effect.map((rows) => (rows ?? []).filter((row) => row.available).map((row) => row.territory)),
  );

/** List every App Store territory id + currency (the reference set for `availability set`). */
export const listAllTerritories = (ctx: AppleUtils.RequestContext) =>
  wrapConnect("apple-list-territories", async () => AppleUtils.Territory.getAsync(ctx)).pipe(
    Effect.map((territories) =>
      territories.map((territory): TerritoryRow => ({
        id: territory.id,
        currency: territory.attributes.currency,
      })),
    ),
  );

export interface SetAvailabilityInput {
  /** Full replacement set of territory ids. Mutually exclusive with add/remove. */
  readonly replace?: readonly string[];
  readonly add?: readonly string[];
  readonly remove?: readonly string[];
}

export interface SetAvailabilityResult {
  readonly count: number;
  readonly territories: readonly string[];
}

/** Territory updates in flight at once: a full replace can change ~175 of them. */
const AVAILABILITY_CONCURRENCY = 5;

/**
 * Create the availability of an app that has none. It gets a row for every App
 * Store territory, because later updates can only flip rows that exist.
 */
const createAvailability = (
  ctx: AppleUtils.RequestContext,
  appId: string,
  allTerritories: readonly string[],
  next: ReadonlySet<string>,
) => {
  // The new rows have no id yet: Apple links them to the relationship by a local one.
  const rows = allTerritories.map((territory) => ({
    type: "territoryAvailabilities",
    id: `\${${territory}}`,
    attributes: { available: next.has(territory) },
    relationships: { territory: ascRelation("territories", territory) },
  }));
  return ascRequest({
    ctx,
    step: "apple-create-availability",
    method: "POST",
    url: "/v2/appAvailabilities",
    body: {
      data: {
        type: "appAvailabilities",
        // The caller named the territories, so one that Apple adds later is not among them.
        attributes: { availableInNewTerritories: false },
        relationships: {
          app: ascRelation("apps", appId),
          territoryAvailabilities: { data: rows.map(({ type, id }) => ({ type, id })) },
        },
      },
      included: rows,
    },
    schema: Schema.Unknown,
  }).pipe(Effect.asVoid);
};

/**
 * Flip the territories whose availability differs from `next`. Each one is its own
 * request, so a failure can leave some of them applied: the error counts them.
 * Territories are switched on first, and none is switched off unless all of those
 * succeeded: otherwise a refused one could leave the app on sale nowhere.
 */
const updateAvailability = (
  ctx: AppleUtils.RequestContext,
  rows: readonly TerritoryAvailability[],
  next: ReadonlySet<string>,
) =>
  Effect.gen(function* () {
    const step = "apple-update-availability";
    const changes = rows.filter((row) => row.available !== next.has(row.territory.id));
    const flip = (batch: readonly TerritoryAvailability[]) =>
      Effect.partition(
        batch,
        (row) =>
          patchAscResource({
            ctx,
            step,
            type: "territoryAvailabilities",
            id: row.id,
            attributes: { available: !row.available },
          }).pipe(Effect.mapError((error) => `${row.territory.id} (${error.message})`)),
        { concurrency: AVAILABILITY_CONCURRENCY },
      );
    const toDisable = changes.filter((row) => row.available);
    const [enabled, notEnabled] = yield* flip(changes.filter((row) => !row.available));
    if (notEnabled.length > 0) {
      const kept = toDisable.length > 0 ? " No territory was removed." : "";
      return yield* new AppleConnectError({
        step,
        message: `Changed ${enabled.length} of ${changes.length} territories.${kept} Fix the cause or run the command again to retry: ${notEnabled.join(", ")}`,
      });
    }
    const [, notDisabled] = yield* flip(toDisable);
    if (notDisabled.length > 0) {
      return yield* new AppleConnectError({
        step,
        message: `Changed ${changes.length - notDisabled.length} of ${changes.length} territories. Run the command again to retry the rest: ${notDisabled.join(", ")}`,
      });
    }
    return undefined;
  });

/** The territory ids the app should end up available in. */
const nextTerritories = (
  current: readonly string[],
  input: SetAvailabilityInput,
): ReadonlySet<string> => {
  const removed = new Set(input.remove);
  return new Set(
    input.replace ?? [...current, ...(input.add ?? [])].filter((id) => !removed.has(id)),
  );
};

/**
 * Set the app's territory availability: replace the whole set (`replace`) or adjust
 * the current one (`add`/`remove`). Only the territories that change are written, so
 * pre-orders, release dates and the new-territories setting stay as they are.
 * Refuses an empty result (which would delist the app worldwide).
 */
export const setAvailability = (
  ctx: AppleUtils.RequestContext,
  appId: string,
  input: SetAvailabilityInput,
) =>
  Effect.gen(function* () {
    const rows = yield* getAvailability(ctx, appId);
    const current = (rows ?? []).filter((row) => row.available).map((row) => row.territory.id);
    const next = nextTerritories(current, input);
    if (next.size === 0) {
      return yield* new AppStoreError({
        message:
          "Refusing to set zero territories (that would delist the app everywhere). Pass at least one territory.",
      });
    }
    const territories = [...next];
    const known = (rows?.map((row) => row.territory) ?? (yield* listAllTerritories(ctx))).map(
      (territory) => territory.id,
    );
    // Every id the caller named: a mistyped removal would otherwise pass for a success.
    const named = new Set([
      ...(input.replace ?? []),
      ...(input.add ?? []),
      ...(input.remove ?? []),
    ]);
    const unknown = [...named].filter((id) => !known.includes(id));
    if (unknown.length > 0) {
      return yield* new InvalidArgumentError({
        message: `App Store Connect has no such territory for this app: ${unknown.join(", ")}. Take the ids from \`app-store territories list\`.`,
      });
    }
    yield* rows === null
      ? createAvailability(ctx, appId, known, next)
      : updateAvailability(ctx, rows, next);
    return { count: territories.length, territories } satisfies SetAvailabilityResult;
  });
