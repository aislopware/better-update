import { Data, Effect } from "effect";
import { sql } from "kysely";

import type { Compilable, Expression, SqlBool } from "kysely";

import { Conflict } from "../errors";

/** Compile Kysely queries into bound D1 statements for `session.batch`. */
export const bindForBatch = (
  session: D1DatabaseSession,
  queries: readonly Compilable[],
): D1PreparedStatement[] =>
  queries.map((query) => {
    const compiled = query.compile();
    return session.prepare(compiled.sql).bind(...compiled.parameters);
  });

/**
 * Case-insensitive substring test for a search box, usable on any column.
 *
 * `instr` rather than `LIKE`: D1 refuses a `LIKE` pattern over 50 bytes, which a
 * pasted commit message or branch name exceeds, and `%` / `_` in the term would
 * match anything. Both sides are folded by SQLite, whose `lower()` only knows
 * ASCII: a term lowercased in JS would never match its own accented capitals.
 * Other letters therefore match in the case they were typed in.
 */
export const containsText = (column: Expression<string | null>, term: string) =>
  sql<SqlBool>`instr(lower(${column}), lower(${term})) > 0`;

/**
 * `column` is one of `values`, all bound as a single parameter: D1 allows 100 per
 * statement, and a list of ids from a caller or a role can be longer.
 */
export const isOneOf = (column: Expression<string | null>, values: readonly string[]) =>
  sql<SqlBool>`${column} in (select "value" from json_each(${JSON.stringify(values)}))`;

// The `trigram` FTS5 tokenizer cuts text into three code points, hence the `u`.
const HOLDS_A_TRIGRAM = /.{3}/su;

/**
 * A search term as an FTS5 phrase, so operators and punctuation in it stay
 * literal text, or `null` when the trigram index cannot hold it: too short, or with
 * a NUL, where FTS5 stops reading the phrase.
 */
export const trigramPhrase = (term: string): string | null =>
  HOLDS_A_TRIGRAM.test(term) && !term.includes("\0") ? `"${term.replaceAll('"', '""')}"` : null;

export class D1StatementError extends Data.TaggedError("D1StatementError")<{
  readonly message: string;
  readonly cause: unknown;
}> {}

/**
 * Run a statement or batch. `conflictMessage` gets the database's error text and
 * returns the message of the `Conflict` it stands for; any other error is a defect.
 */
export const d1WithConstraintCheck = <T>(
  run: () => Promise<T>,
  conflictMessage: (failure: string) => string | undefined,
): Effect.Effect<T, Conflict> =>
  Effect.tryPromise({
    try: run,
    catch: (cause) =>
      new D1StatementError({
        message: "D1 statement execution failed",
        cause,
      }),
  }).pipe(
    Effect.catch((error) => {
      const message = conflictMessage(String(error.cause));
      return message === undefined ? Effect.die(error) : Effect.fail(new Conflict({ message }));
    }),
  );

export const d1WithUniqueCheck = <T>(
  run: () => Promise<T>,
  conflictMessage: string,
): Effect.Effect<T, Conflict> =>
  d1WithConstraintCheck(run, (failure) =>
    failure.includes("UNIQUE constraint failed") ? conflictMessage : undefined,
  );

export const d1RunWithUniqueCheck = (
  run: () => Promise<unknown>,
  conflictMessage: string,
): Effect.Effect<void, Conflict> => Effect.asVoid(d1WithUniqueCheck(run, conflictMessage));

/** Fail with `refusal` when the database's error text contains `constraintFailure`. */
export const onConstraintFailure =
  <Refusal>(constraintFailure: string, refusal: Refusal) =>
  <Success, Failure, Requirements>(
    write: Effect.Effect<Success, Failure, Requirements>,
  ): Effect.Effect<Success, Failure | Refusal, Requirements> =>
    write.pipe(
      Effect.catchDefect((defect) => {
        const failure = defect instanceof D1StatementError ? defect.cause : defect;
        return String(failure).includes(constraintFailure)
          ? Effect.fail(refusal)
          : Effect.die(defect);
      }),
    );

/**
 * Fail with `refusal` when a write finds that a row it refers to is gone. The
 * handlers check their parents first, but a delete can land in between: that is
 * a lost race, not a defect.
 */
export const onMissingParent = <Refusal>(refusal: Refusal) =>
  onConstraintFailure("FOREIGN KEY constraint failed", refusal);
