import type { AnalyticsPeriod } from "../models";

const PERIOD_TO_DAYS: Record<AnalyticsPeriod, string> = {
  "1d": "1",
  "7d": "7",
  "30d": "30",
  "90d": "90",
};

export const periodToDays = (period: AnalyticsPeriod | undefined): string =>
  PERIOD_TO_DAYS[period ?? "7d"];

const UUID_RE = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/iu;

export const isUuid = (value: string): boolean => UUID_RE.test(value);

/** A value for a UUID literal; `''`, which matches no project, when it is not one. */
export const sanitizeUuid = (value: string): string => (isUuid(value) ? value : "");

const QUOTABLE_RE = /^[^'\\\p{Cc}]+$/u;

/**
 * Whether free text (a channel name such as `feature/login` or `QA Team`) can
 * go into the SQL as a string literal. Analytics Engine documents no escape for
 * one, so text holding a character that could end or alter the literal is
 * refused rather than escaped.
 */
export const isQuotable = (value: string): boolean => QUOTABLE_RE.test(value);

const AE_DATETIME_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/u;

/**
 * Analytics Engine answers in UTC but writes `YYYY-MM-DD hh:mm:ss` with no
 * zone, which `new Date()` reads as local time. Anything else passes through.
 */
export const toIsoUtc = (value: string): string =>
  AE_DATETIME_RE.test(value) ? `${value.replace(" ", "T")}Z` : value;
