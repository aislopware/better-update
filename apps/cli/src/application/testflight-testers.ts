/**
 * TestFlight beta-tester operations on the headless ASC (`@expo/apple-utils`)
 * entity layer. Backs the `testflight tester` command group. In v2.1.21 a
 * `BetaGroup` has no tester getters/removers — testers are listed via
 * `BetaTester.getAsync` with a group/app filter, added and imported via
 * `BetaTester.createAsync`, and removed via the tester instance. Each function
 * returns plain data for the JSON envelope.
 */
import { compact, toDbNull } from "@better-update/type-guards";
import AppleUtils from "@expo/apple-utils";
import { Effect } from "effect";

import { wrapConnect } from "../lib/apple-asc-connect";
import { AppStoreError } from "../lib/exit-codes";

import type { AppleConnectError } from "../lib/apple-asc-connect";

/** A beta tester projected to the fields the CLI surfaces. */
export interface BetaTesterView {
  readonly id: string;
  readonly email: string | null;
  readonly firstName: string | null;
  readonly lastName: string | null;
  readonly state: string | null;
  readonly inviteType: string | null;
}

const toView = (tester: AppleUtils.BetaTester): BetaTesterView => ({
  id: tester.id,
  email: toDbNull(tester.attributes.email),
  firstName: tester.attributes.firstName,
  lastName: tester.attributes.lastName,
  state: toDbNull(tester.attributes.betaTesterState ?? tester.attributes.state),
  inviteType: toDbNull(tester.attributes.inviteType),
});

/**
 * List testers, scoped to a beta group when `groupId` is given, otherwise to the
 * whole app. (`BetaGroup` exposes no tester getter — filter `BetaTester.getAsync`.)
 */
export const listTesters = (
  ctx: AppleUtils.RequestContext,
  appId: string,
  groupId: string | undefined,
) => {
  const filter = groupId === undefined ? { apps: [appId] } : { betaGroups: [groupId] };
  return wrapConnect("apple-list-beta-testers", async () =>
    AppleUtils.BetaTester.getAsync(ctx, { query: { filter } }),
  ).pipe(Effect.map((testers) => testers.map(toView)));
};

/**
 * Resolve a beta tester *entity* by email, failing with a clear message when
 * Apple knows no such tester. Shared by `tester remove` and the `feedback list`
 * `--tester-email` filter (ASC filters feedback by tester id, never by email).
 *
 * The address is trimmed and matched case-insensitively: apple-utils' own
 * `findAsync` post-filters the ASC result with an exact `===`, so a value pasted
 * with trailing whitespace (CRLF files, `read -r` loops) or in a different case
 * than Apple stores would report a missing tester that plainly exists.
 */
export const findTesterByEmail = (ctx: AppleUtils.RequestContext, email: string) =>
  Effect.gen(function* () {
    const wanted = email.trim().toLowerCase();
    const candidates = yield* wrapConnect("apple-find-beta-tester", async () =>
      AppleUtils.BetaTester.getAsync(ctx, { query: { filter: { email: email.trim() } } }),
    );
    const tester = candidates.find(
      (candidate) => candidate.attributes.email?.trim().toLowerCase() === wanted,
    );
    if (tester === undefined) {
      return yield* new AppStoreError({
        message: `No TestFlight tester found with email ${email.trim()}.`,
      });
    }
    return tester;
  });

export interface AddTesterInput {
  readonly email: string;
  readonly firstName: string | undefined;
  readonly lastName: string | undefined;
  /** Send the TestFlight email invitation immediately after creating the tester. */
  readonly invite: boolean;
}

/** Add a single tester to a beta group, optionally emailing the invite. */
export const addTester = (
  ctx: AppleUtils.RequestContext,
  appId: string,
  betaGroupId: string,
  input: AddTesterInput,
) =>
  Effect.gen(function* () {
    const tester = yield* wrapConnect("apple-create-beta-tester", async () =>
      AppleUtils.BetaTester.createAsync(ctx, {
        betaGroupId,
        email: input.email,
        ...compact({ firstName: input.firstName, lastName: input.lastName }),
      }),
    );
    if (input.invite) {
      yield* wrapConnect("apple-invite-beta-tester", async () =>
        AppleUtils.BetaTesterInvitation.createAsync(ctx, { id: appId, betaTesterId: tester.id }),
      );
    }
    return toView(tester);
  });

export interface ImportTesterRow {
  readonly email: string;
  readonly firstName: string;
  readonly lastName: string;
}

/** One row of {@link importTesters}'s result. */
export interface ImportResultRow {
  readonly email: string;
  readonly result: "ASSIGNED" | "FAILED";
  readonly errors: readonly string[];
}

/** Apple rate-limits a key per hour, so a large file goes out a few rows at a time. */
const IMPORT_CONCURRENCY = 4;

/**
 * Add each tester to a beta group. One request per tester, because the bulk
 * endpoint (`bulkBetaTesterAssignments`) takes an Apple ID session only: it is
 * not in the public API, which is all an API key reaches. A refused tester is a
 * row of the result; when Apple refuses every one of them, the import fails.
 */
export const importTesters = (
  ctx: AppleUtils.RequestContext,
  betaGroupId: string,
  rows: readonly ImportTesterRow[],
) =>
  Effect.gen(function* () {
    const failures: AppleConnectError[] = [];
    const results = yield* Effect.forEach(
      rows,
      (row) =>
        wrapConnect("apple-create-beta-tester", async () =>
          AppleUtils.BetaTester.createAsync(ctx, { betaGroupId, ...row }),
        ).pipe(
          Effect.as<ImportResultRow>({ email: row.email, result: "ASSIGNED", errors: [] }),
          Effect.catchTag("AppleConnectError", (error) => {
            failures.push(error);
            return Effect.succeed<ImportResultRow>({
              email: row.email,
              result: "FAILED",
              errors: [error.message],
            });
          }),
        ),
      { concurrency: IMPORT_CONCURRENCY },
    );
    const [firstFailure] = failures;
    if (firstFailure !== undefined && failures.length === rows.length) {
      return yield* firstFailure;
    }
    return results;
  });

export interface RemoveTesterInput {
  readonly email: string;
  /** When deleting from a group only, the resolved group id; ignored if `deleteAccount`. */
  readonly groupId: string | undefined;
  /** Delete the tester account entirely (from every group + the app). */
  readonly deleteAccount: boolean;
}

/** Remove a tester from a single group, or delete the tester account entirely. */
export const removeTester = (ctx: AppleUtils.RequestContext, input: RemoveTesterInput) =>
  Effect.gen(function* () {
    const tester = yield* findTesterByEmail(ctx, input.email);
    if (input.deleteAccount) {
      yield* wrapConnect("apple-delete-beta-tester", async () => tester.deleteAsync());
      return { id: tester.id, email: input.email, removed: "account" };
    }
    const { groupId } = input;
    if (groupId === undefined) {
      return yield* new AppStoreError({
        message:
          "Specify --group/--group-id to remove the tester from a group, or --delete to remove the tester entirely.",
      });
    }
    yield* wrapConnect("apple-remove-beta-tester-from-group", async () =>
      tester.deleteBetaGroupsAsync({ betaGroups: [groupId] }),
    );
    return { id: tester.id, email: input.email, removed: "group" };
  });
