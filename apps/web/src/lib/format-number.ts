export const numberFormatter = new Intl.NumberFormat();

/** Ratios read as whole percents — "62%", not "61.8%". */
export const percentFormatter = new Intl.NumberFormat(undefined, {
  style: "percent",
  maximumFractionDigits: 0,
});

const compactFormatter = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumFractionDigits: 1,
});

/** Axis ticks stay legible at any magnitude; the tooltip carries the exact count. */
export const compactNumber = (value: number): string => compactFormatter.format(value);
