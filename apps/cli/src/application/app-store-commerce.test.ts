import { it } from "@effect/vitest";
import AppleUtils from "@expo/apple-utils";
import { Effect } from "effect";

import type { RequestContext } from "@expo/apple-utils";

import { setAvailability, showAvailability, showPricing } from "./app-store-commerce";

const ctx = { token: "test-jwt" } as RequestContext;

/** Replies by "METHOD path"; a missing entry is a 404. */
let routes: Record<string, () => Response> = {};
const sent = vi.fn<(route: string, body: unknown) => void>();
const appInfo = vi.fn<() => Promise<AppleUtils.App>>();

const getPriceSchedule = vi.fn<(options: unknown) => Promise<unknown>>();

beforeEach(() => {
  sent.mockReset();
  appInfo.mockReset();
  appInfo.mockResolvedValue({
    getPriceScheduleAsync: getPriceSchedule,
  } as unknown as AppleUtils.App);
  vi.spyOn(AppleUtils.App, "infoAsync").mockImplementation(appInfo);
  vi.spyOn(AppleUtils.Territory, "getAsync").mockResolvedValue(
    ["USA", "GBR", "FRA"].map((id) => ({ id, attributes: { currency: "" } })) as never,
  );
  vi.stubGlobal("fetch", async (url: string, init: { method: string; body: string }) => {
    const route = `${init.method} ${new URL(url).pathname}`;
    if (init.method !== "GET") {
      sent(route, JSON.parse(init.body));
    }
    return routes[route]?.() ?? Response.json({ errors: [{ detail: "none" }] }, { status: 404 });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const territoryRow = (id: string, available: boolean) => ({
  type: "territoryAvailabilities",
  id: `row-${id}`,
  attributes: { available, preOrderEnabled: false },
  relationships: { territory: { data: { type: "territories", id } } },
});

const availabilityRoutes = {
  "GET /v1/apps/app-1/appAvailabilityV2": () =>
    Response.json({ data: { type: "appAvailabilities", id: "avail-1" } }),
  "GET /v2/appAvailabilities/avail-1/territoryAvailabilities": () =>
    Response.json({
      data: [territoryRow("USA", true), territoryRow("GBR", true), territoryRow("FRA", false)],
      included: [{ type: "territories", id: "USA", attributes: { currency: "USD" } }],
      links: {},
    }),
};

const patched = (id: string, available: boolean) => [
  `PATCH /v1/territoryAvailabilities/row-${id}`,
  { data: { type: "territoryAvailabilities", id: `row-${id}`, attributes: { available } } },
];

describe(showAvailability, () => {
  it.effect("lists the territories the app is on sale in", () =>
    Effect.gen(function* () {
      routes = availabilityRoutes;
      expect(yield* showAvailability(ctx, "app-1")).toStrictEqual([
        { id: "USA", currency: "USD" },
        { id: "GBR", currency: null },
      ]);
    }),
  );

  it.effect("tells an app without availability from an unknown app", () =>
    Effect.gen(function* () {
      routes = {};
      expect(yield* showAvailability(ctx, "app-1")).toStrictEqual([]);
      appInfo.mockRejectedValue(new Error("no such app"));
      const error = yield* showAvailability(ctx, "app-1").pipe(Effect.flip);
      expect(error.message).toBe("no such app");
    }),
  );
});

describe(setAvailability, () => {
  it.effect("writes only the territories that change", () =>
    Effect.gen(function* () {
      const ok = () => Response.json({ data: {} });
      routes = {
        ...availabilityRoutes,
        "PATCH /v1/territoryAvailabilities/row-FRA": ok,
        "PATCH /v1/territoryAvailabilities/row-GBR": ok,
      };
      const result = yield* setAvailability(ctx, "app-1", { replace: ["USA", "FRA"] });
      expect(result).toStrictEqual({ count: 2, territories: ["USA", "FRA"] });
      expect(sent.mock.calls).toStrictEqual([patched("FRA", true), patched("GBR", false)]);
    }),
  );

  it.effect("adjusts the current set with add and remove", () =>
    Effect.gen(function* () {
      routes = {
        ...availabilityRoutes,
        "PATCH /v1/territoryAvailabilities/row-GBR": () => Response.json({ data: {} }),
      };
      const result = yield* setAvailability(ctx, "app-1", { add: ["USA"], remove: ["GBR"] });
      expect(result.territories).toStrictEqual(["USA"]);
      expect(sent.mock.calls).toStrictEqual([patched("GBR", false)]);
    }),
  );

  it.effect("removes nothing when a territory cannot be added", () =>
    Effect.gen(function* () {
      routes = {
        ...availabilityRoutes,
        "PATCH /v1/territoryAvailabilities/row-GBR": () => Response.json({ data: {} }),
        "PATCH /v1/territoryAvailabilities/row-USA": () => Response.json({ data: {} }),
      };
      // The full replacement: with FRA refused, going on would leave the app on sale nowhere.
      const error = yield* setAvailability(ctx, "app-1", { replace: ["FRA"] }).pipe(Effect.flip);
      expect(error.message).toContain("Changed 0 of 3 territories. No territory was removed.");
      expect(error.message).toContain("FRA (App Store Connect returned 404: none)");
      expect(sent.mock.calls).toStrictEqual([patched("FRA", true)]);
    }),
  );

  it.effect("says how much was applied when a territory cannot be removed", () =>
    Effect.gen(function* () {
      routes = {
        ...availabilityRoutes,
        "PATCH /v1/territoryAvailabilities/row-FRA": () => Response.json({ data: {} }),
      };
      const error = yield* setAvailability(ctx, "app-1", { replace: ["USA", "FRA"] }).pipe(
        Effect.flip,
      );
      expect(error.message).toContain("Changed 1 of 2 territories");
      expect(error.message).toContain("GBR (App Store Connect returned 404: none)");
    }),
  );

  it.effect.each([
    { input: { remove: ["USA", "GBR"] }, message: "Refusing to set zero territories" },
    { input: { add: ["XXX"] }, message: "no such territory for this app: XXX" },
    { input: { remove: ["XXX"] }, message: "no such territory for this app: XXX" },
  ])("changes nothing for $input", ({ input, message }) =>
    Effect.gen(function* () {
      routes = availabilityRoutes;
      const error = yield* setAvailability(ctx, "app-1", input).pipe(Effect.flip);
      expect(error.message).toContain(message);
      expect(sent).not.toHaveBeenCalled();
    }),
  );

  it.effect("creates a missing availability with a row for every territory", () =>
    Effect.gen(function* () {
      routes = {
        "POST /v2/appAvailabilities": () => Response.json({ data: {} }, { status: 201 }),
      };
      yield* setAvailability(ctx, "app-1", { replace: ["USA"] });
      expect(sent).toHaveBeenCalledExactlyOnceWith("POST /v2/appAvailabilities", {
        data: {
          type: "appAvailabilities",
          attributes: { availableInNewTerritories: false },
          relationships: {
            app: { data: { type: "apps", id: "app-1" } },
            territoryAvailabilities: {
              data: ["USA", "GBR", "FRA"].map((id) => ({
                type: "territoryAvailabilities",
                id: `\${${id}}`,
              })),
            },
          },
        },
        included: ["USA", "GBR", "FRA"].map((id) => ({
          type: "territoryAvailabilities",
          id: `\${${id}}`,
          attributes: { available: id === "USA" },
          relationships: { territory: { data: { type: "territories", id } } },
        })),
      });
    }),
  );
});

describe(showPricing, () => {
  it.effect("shows each manual price point and counts every automatic price", () =>
    Effect.gen(function* () {
      getPriceSchedule.mockResolvedValue({
        id: "schedule-1",
        attributes: { baseTerritory: { id: "USA" } },
      });
      routes = {
        "GET /v1/appPriceSchedules/schedule-1/manualPrices": () =>
          Response.json({
            data: [
              {
                id: "price-1",
                attributes: { manual: true, startDate: null },
                relationships: {
                  appPricePoint: { data: { type: "appPricePoints", id: "point-1" } },
                  territory: { data: { type: "territories", id: "FRA" } },
                },
              },
            ],
            included: [
              { type: "appPricePoints", id: "point-1", attributes: { customerPrice: "4.99" } },
              { type: "territories", id: "FRA", attributes: { currency: "EUR" } },
            ],
          }),
        "GET /v1/appPriceSchedules/schedule-1/automaticPrices": () =>
          Response.json({
            data: Array.from({ length: 174 }, (_, index) => ({ id: `auto-${String(index)}` })),
          }),
      };
      expect(yield* showPricing(ctx, "app-1")).toStrictEqual({
        hasSchedule: true,
        baseTerritory: "USA",
        manualPrices: [
          { territory: "FRA", pricePoint: "point-1", customerPrice: "4.99", startDate: null },
        ],
        automaticPriceCount: 174,
      });
    }),
  );
});
