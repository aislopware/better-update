/**
 * Whether `value` is the one timestamp form that is safe in a served manifest
 * `createdAt` or directive `commitTime`: `2026-01-01T00:00:00.000Z`.
 *
 * Both native clients parse those fields with a fixed format. Without
 * milliseconds iOS gets a nil date (a native crash for a manifest) and Android
 * aborts the load or falls back to the current time; Android also refuses
 * numeric offsets. The server stores the value as `created_at` and compares it
 * as text, which orders correctly only when every row uses this same form.
 */
export const isCanonicalTimestamp = (value: unknown): value is string => {
  if (typeof value !== "string") {
    return false;
  }
  const ms = Date.parse(value);
  // `toISOString` throws on an invalid date.
  return !Number.isNaN(ms) && new Date(ms).toISOString() === value;
};
