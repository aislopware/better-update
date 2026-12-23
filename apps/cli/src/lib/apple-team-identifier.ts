/**
 * Apple's 10-character Team ID. Stored credentials reference their team by the
 * internal `apple_teams` row id instead, which Apple knows nothing about, so
 * every hand-over between the two goes through {@link applePortalTeamId}.
 */
import { Effect } from "effect";

import { promptText } from "./prompts";

import type { ApiClient } from "../services/api-client";

const APPLE_TEAM_ID_PATTERN = /^[A-Z0-9]{10}$/u;

export const normalizeAppleTeamId = (value: string): string => value.trim().toUpperCase();

export const isAppleTeamId = (value: string): boolean => APPLE_TEAM_ID_PATTERN.test(value);

/** The Team ID of a stored team row, or `undefined` for no team or one this account cannot see. */
export const applePortalTeamId = (api: ApiClient, teamRowId: string | null | undefined) =>
  teamRowId === null || teamRowId === undefined
    ? Effect.succeed(undefined)
    : api.appleTeams
        .list()
        .pipe(Effect.map(({ items }) => items.find((team) => team.id === teamRowId)?.appleTeamId));

/** Ask for a Team ID until it is well-formed, offering `defaultTeamId` when one is known. */
export const promptAppleTeamId = (defaultTeamId: string | undefined) =>
  promptText("Apple Team ID (10 uppercase alphanumeric)", {
    ...(defaultTeamId === undefined ? {} : { defaultValue: defaultTeamId }),
    validate: (value) =>
      value !== undefined && isAppleTeamId(normalizeAppleTeamId(value))
        ? undefined
        : "Must be 10 uppercase alphanumeric characters.",
  }).pipe(Effect.map(normalizeAppleTeamId));

/** {@link promptAppleTeamId} that accepts an empty answer as "no team". */
export const promptOptionalAppleTeamId = (message: string, defaultTeamId: string | undefined) =>
  promptText(message, {
    ...(defaultTeamId === undefined ? {} : { defaultValue: defaultTeamId }),
    validate: (value) => {
      const teamId = value === undefined ? undefined : normalizeAppleTeamId(value);
      return teamId === undefined || teamId.length === 0 || isAppleTeamId(teamId)
        ? undefined
        : "Must be 10 uppercase alphanumeric characters, or empty.";
    },
  }).pipe(
    Effect.map((value) => {
      const teamId = normalizeAppleTeamId(value);
      return teamId.length === 0 ? undefined : teamId;
    }),
  );
