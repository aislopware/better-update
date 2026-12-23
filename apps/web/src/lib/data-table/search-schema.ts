import { z } from "zod";

export const pageParam = () => z.coerce.number().int().min(1).catch(1).default(1);

export const sortParam = (defaultSort: string) =>
  z.string().catch(defaultSort).default(defaultSort);

export const queryParam = () => z.string().catch("").default("");

export const optionalStringParam = () => z.string().optional().catch(undefined);

/**
 * An instant as `toISOString()` writes it. Anything else means "no filter": the
 * server refuses what is no date, and a date picker cannot draw it.
 */
export const optionalDateTimeParam = () => z.iso.datetime().optional().catch(undefined);

export const enumParam = <T extends string>(values: readonly [T, ...T[]], defaultValue: T) =>
  z.enum(values).catch(defaultValue).default(defaultValue);

/**
 * A free-form string-array search param (no fixed enum). For filters whose set is
 * dynamic (e.g. user-defined environments); an empty array means "no filter".
 */
export const freeStringArrayParam = () => z.array(z.string()).catch([]).default([]);

/**
 * Multi-value enum search param for faceted filters. An empty array means
 * "no filter"; pass `defaultValue` when the page should start pre-filtered
 * (e.g. projects default to `["active"]`).
 */
export const enumArrayParam = <T extends string>(
  values: readonly [T, ...T[]],
  defaultValue: readonly T[] = [],
) =>
  z
    .array(z.enum(values))
    .catch([...defaultValue])
    .default([...defaultValue]);
