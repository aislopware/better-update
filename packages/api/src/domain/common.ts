import { Schema, SchemaGetter } from "effect";

export const Id = Schema.String.annotate({
  description: "UUIDv7 identifier",
});

/**
 * A strict lowercase UUID (8-4-4-4-12 hex), mirroring the `IssuerId` UUID
 * pattern. Lowercase-only is deliberate: an embedded baseline's id MUST equal
 * the `expo-embedded-update-id` the device reports, which both
 * `FileDownloader.swift`/`.kt` send `.lowercased()` and `selectPatchCandidates`
 * lowercases before building the patch R2 key — so the stored id must already be
 * lowercase for the patch key to match. Distinct from `Id` (which stays
 * permissive for server-minted ids of every shape) to avoid collateral contract
 * changes.
 */
export const UuidLower = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u, {
    message: "embedded update id must be a lowercase UUID",
  }),
);

/** Shared `:id` path parameter for resource endpoints. */
export const idParam = { id: Schema.String };

/** Standard "rows affected" response for delete endpoints. */
export const DeletedResult = Schema.Struct({ deleted: Schema.Number });

export const DateTimeString = Schema.String.annotate({
  description: "ISO 8601 datetime",
});

export const Platform = Schema.Literals(["ios", "android"]);

const ISO_DATE_TIME =
  /^\d{4}(?:-\d{2}(?:-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?)?)?$/u;

const isIsoInstant = (value: string): boolean => {
  if (!ISO_DATE_TIME.test(value) || Number.isNaN(Date.parse(value))) {
    return false;
  }
  // `Date` reads 30 February as 2 March.
  const day = value.slice(0, 10);
  return new Date(day).toISOString().startsWith(day);
};

/**
 * A point in time in a query, decoded to the form rows are stored with
 * (`2026-01-01T00:00:00.000Z`): the database compares them as text, so another
 * offset or a missing fraction would match other rows. A value without a time is
 * midnight, one without an offset is UTC.
 */
export const TimestampParam = Schema.String.check(
  Schema.makeFilter(
    (value) =>
      isIsoInstant(value) || "must be an ISO 8601 date or datetime, such as 2026-01-01T00:00:00Z",
  ),
).pipe(
  Schema.decode({
    decode: SchemaGetter.transform((value: string) => new Date(value).toISOString()),
    encode: SchemaGetter.passthrough(),
  }),
  Schema.annotateEncoded({
    description: "ISO 8601 date or datetime; UTC unless it carries an offset",
  }),
);

const MAX_JSON_DEPTH = 64;

/** Never looks deeper than `levels`, so it is safe on any input. */
const nestsWithin = (value: unknown, levels: number): boolean =>
  typeof value !== "object" ||
  value === null ||
  (levels > 0 && Object.values(value).every((nested) => nestsWithin(nested, levels - 1)));

/**
 * Free-form JSON from a client. Nesting is bounded because storing and comparing
 * it recurses, and some thousand levels overflow the call stack.
 */
export const JsonRecord = Schema.Record(Schema.String, Schema.Unknown).check(
  Schema.makeFilter(
    (value) =>
      nestsWithin(value, MAX_JSON_DEPTH) ||
      `must not be nested deeper than ${String(MAX_JSON_DEPTH)} levels`,
  ),
);

/** Non-empty, user-facing resource name capped at 120 chars. */
export const Name120 = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120));

/**
 * Comma-separated multi-value filter param (e.g. `?platform=ios,android`).
 * Decodes the CSV wire string into a validated array of `item`; a single bare
 * value stays wire-compatible with the scalar params these filters replaced.
 * Repeats are dropped: each value ends up as a bound parameter, and D1 limits those.
 */
export const csvList = <Value extends string>(item: Schema.Codec<Value, string>) =>
  Schema.String.pipe(
    Schema.decodeTo(Schema.Array(item), {
      // The split is unvalidated on purpose: `Schema.Array(item)` narrows each
      // element to `Value` right after this getter runs.
      decode: SchemaGetter.split().pipe(
        SchemaGetter.compose(
          SchemaGetter.transform((values: readonly string[]) => [...new Set(values)]),
        ),
      ),
      encode: SchemaGetter.transform((values: readonly string[]) => values.join(",")),
    }),
  );

/**
 * A `page` / `limit` query value. No maximum here: the server lowers a large
 * `limit` to what the list allows, so a client asking for more still gets a page
 * instead of an error. The OpenAPI document renders the string on the wire, which
 * carries none of these checks, so the bounds are described on that side.
 */
const positiveIntFromString = (description: string) =>
  Schema.FiniteFromString.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1)).pipe(
    Schema.annotateEncoded({ description }),
  );

const PageParam = positiveIntFromString("Page number: a whole number, at least 1");
const LimitParam = positiveIntFromString(
  "Items per page: a whole number, at least 1; values above 100 are lowered to 100",
);

export const PaginationParams = Schema.Struct({
  page: Schema.optional(PageParam),
  limit: Schema.optional(LimitParam),
});

export const CursorPaginationParams = Schema.Struct({
  cursor: Schema.optional(Schema.String),
  limit: Schema.optional(LimitParam),
});

export const cursorPageResult = <T, Encoded>(itemSchema: Schema.Codec<T, Encoded>) =>
  Schema.Struct({
    items: Schema.Array(itemSchema),
    nextCursor: Schema.NullOr(Schema.String),
  });

export const pageResult = <T, Encoded>(itemSchema: Schema.Codec<T, Encoded>) =>
  Schema.Struct({
    items: Schema.Array(itemSchema),
    total: Schema.Number,
    page: Schema.Number,
    limit: Schema.Number,
  });

/**
 * Sort param: a column name optionally prefixed with `-` for descending.
 * Example: `name` (asc), `-lastActivityAt` (desc).
 */
// Built one member at a time rather than as `TemplateLiteral(["-", column])`
// over the whole `Literals`: v4's JSON-schema compiler can only turn `Literal`,
// `String`, `Number`, `TemplateLiteral` and `Union` parts into a pattern, and a
// `Literals` part makes the whole OpenAPI document fail to render.
export const sortParam = <const Columns extends readonly string[]>(
  column: Schema.Literals<Columns>,
) =>
  Schema.Union([
    ...column.members,
    ...column.members.map((member) => Schema.TemplateLiteral(["-", member])),
  ]);

export const UpdateRolloutBody = Schema.Struct({
  percentage: Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 1, maximum: 100 })),
});

export const UploadHeaders = Schema.Record(Schema.String, Schema.String);

/**
 * `"true"`/`"false"` query-string flag decoded to a boolean. v4 dropped
 * `Schema.BooleanFromString`, so the codec is spelled out here and shared.
 */
export const BooleanFromString = Schema.Literals(["true", "false"]).pipe(
  Schema.decodeTo(Schema.Boolean, {
    decode: SchemaGetter.transform((value: "true" | "false") => value === "true"),
    encode: SchemaGetter.transform((value: boolean) =>
      value ? ("true" as const) : ("false" as const),
    ),
  }),
);
