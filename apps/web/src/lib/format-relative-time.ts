import { differenceInDays, differenceInSeconds, formatDistanceStrict } from "date-fns";

import { asDate, formatShortDate } from "./format-date";

import type { DateInput } from "./format-date";

// Both take the time to measure from, so that a component has to pass
// `useNow()`: a clock read in here would be invisible to React Compiler.

export const formatRelativeTime = (value: DateInput, now: number): string => {
  const date = asDate(value);
  if (differenceInSeconds(now, date) < 60) {
    return "just now";
  }
  // Beyond a month, an absolute date reads better than "2 months ago".
  if (differenceInDays(now, date) >= 30) {
    return formatShortDate(date);
  }
  return formatDistanceStrict(date, now, { addSuffix: true });
};

export const formatRelativeFuture = (value: DateInput, now: number): string => {
  const date = asDate(value);
  if (date.getTime() <= now) {
    return "expired";
  }
  return formatDistanceStrict(date, now, { addSuffix: true });
};
