import { Effect } from "effect";
import { zipObject } from "es-toolkit";

import { printHuman, printHumanKeyValue, printHumanList } from "../../lib/output";

import type { OutputMode } from "../../lib/output-mode";

/**
 * Every analytics endpoint answers 200 even when the server could not reach
 * Analytics Engine — a telemetry outage must not fail the command — and flags
 * it with `unavailable`. Without saying so, the zeros below read as "no traffic"
 * and send people looking for a rollout problem they do not have.
 */
export const ANALYTICS_UNAVAILABLE_MESSAGE =
  "Analytics unavailable — the server could not query Cloudflare Analytics Engine. " +
  "On a self-hosted instance this is usually a missing CLOUDFLARE_API_TOKEN worker secret.";

/**
 * Print a metrics block and return it for `--json`. The JSON object has the same
 * keys, and `unavailable` in place of the human notice.
 */
export const reportMetrics = (
  pairs: readonly (readonly [string, string])[],
  unavailable: boolean,
): Effect.Effect<Record<string, string | boolean>, never, OutputMode> =>
  Effect.gen(function* () {
    if (unavailable) {
      yield* printHuman(ANALYTICS_UNAVAILABLE_MESSAGE);
    }
    yield* printHumanKeyValue(pairs);
    return { ...Object.fromEntries(pairs), unavailable };
  });

/**
 * Print a metrics table and return it for `--json`, each item keyed by header.
 * An empty table says why it is empty.
 */
export const reportTable = (table: {
  readonly headers: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly whenEmpty: string;
  readonly unavailable: boolean;
}): Effect.Effect<
  { readonly items: readonly Record<string, string>[]; readonly unavailable: boolean },
  never,
  OutputMode
> =>
  Effect.gen(function* () {
    const { headers, rows, whenEmpty, unavailable } = table;
    yield* printHumanList(headers, rows, unavailable ? ANALYTICS_UNAVAILABLE_MESSAGE : whenEmpty);
    return { items: rows.map((row) => zipObject(headers, row)), unavailable };
  });
