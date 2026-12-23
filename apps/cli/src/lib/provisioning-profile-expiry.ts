/** Days a stored profile must still be valid for a build to rely on it. */
const MIN_VALID_DAYS = 7;

/** Whether a stored profile is valid for long enough to build with; one with no recorded date is. */
export const isProfileUsable = (validUntil: string | null): boolean =>
  validUntil === null || Date.parse(validUntil) > Date.now() + MIN_VALID_DAYS * 86_400_000;
