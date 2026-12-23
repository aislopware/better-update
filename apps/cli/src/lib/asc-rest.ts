/**
 * Raw requests to the public App Store Connect REST API, for what the
 * `@expo/apple-utils` entity layer cannot do: its `updateAsync` methods send
 * `null` (or a default) for every attribute the caller left out, its list
 * methods always read every page, and some resources have no model at all.
 */
import { toOptional } from "@better-update/type-guards";
import { Effect, Schema } from "effect";

import type AppleUtils from "@expo/apple-utils";

import { AppleConnectError, messageOf, wrapConnect } from "./apple-asc-connect";
import { formatAscErrors, parseAscErrors } from "./asc-build-upload-parse";

import type { FetchFn } from "./asc-build-upload-parse";

const ASC_ORIGIN = "https://api.appstoreconnect.apple.com";
/** ASC rejects `limit` above 200 on collection endpoints. */
export const ASC_MAX_PAGE_SIZE = 200;
/**
 * Hard stop on `links.next` walks: 10,000 rows. Mostly reachable when a
 * client-side filter keeps discarding whole pages.
 */
const MAX_PAGES = 50;

type AscMethod = "GET" | "POST" | "PATCH";

// ── Transport ────────────────────────────────────────────────────────────────

/** One JSON request with a bearer JWT; `url` is a path on the ASC host or an absolute URL. */
export const sendAscRequest = async (params: {
  readonly jwt: string;
  readonly fetchFn: FetchFn;
  readonly method: AscMethod;
  readonly url: string;
  readonly body?: unknown;
}): Promise<{ readonly status: number; readonly ok: boolean; readonly text: string }> => {
  const response = await params.fetchFn(new URL(params.url, ASC_ORIGIN).toString(), {
    method: params.method,
    headers: {
      authorization: `Bearer ${params.jwt}`,
      ...(params.body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(params.body === undefined ? {} : { body: JSON.stringify(params.body) }),
  });
  return { status: response.status, ok: response.ok, text: await response.text() };
};

/** Parse a response body; an empty one (204) reads as `{}`. */
export const parseAscBody = (text: string): unknown => (text.length > 0 ? JSON.parse(text) : {});

/** A gateway error may carry HTML: then there is no error detail to show, only the status. */
const parseErrorBody = (text: string): unknown => {
  try {
    return parseAscBody(text);
  } catch {
    return {};
  }
};

const defaultFetch: FetchFn = async (input, init) => fetch(input, init);

/** The signed JWT of an API-key session. A cookie (Apple ID) session has none. */
const jwtOf = (
  { token }: AppleUtils.RequestContext,
  step: string,
): Effect.Effect<string, AppleConnectError> =>
  token === undefined
    ? Effect.fail(
        new AppleConnectError({
          step,
          message:
            "This request needs an App Store Connect API key (the session has no signed token).",
        }),
      )
    : wrapConnect(step, async () => (typeof token === "string" ? token : token.getToken()));

// ── Requests ─────────────────────────────────────────────────────────────────

interface AscRequestParams {
  readonly ctx: AppleUtils.RequestContext;
  /** Names the request in an {@link AppleConnectError}. */
  readonly step: string;
  /** Injectable for tests; defaults to global fetch. */
  readonly fetchFn?: FetchFn | undefined;
}

/** Send one request and decode a 2xx body against `schema`; anything else fails. */
export const ascRequest = <Decoded, Encoded>(
  params: AscRequestParams & {
    readonly method?: AscMethod;
    /** A path such as `/v1/apps/…`, or the absolute URL of a `links.next`. */
    readonly url: string;
    readonly body?: unknown;
    readonly schema: Schema.Codec<Decoded, Encoded>;
  },
): Effect.Effect<Decoded, AppleConnectError> => {
  const { step } = params;
  return Effect.gen(function* () {
    const jwt = yield* jwtOf(params.ctx, step);
    const response = yield* wrapConnect(step, async () =>
      sendAscRequest({
        jwt,
        fetchFn: params.fetchFn ?? defaultFetch,
        method: params.method ?? "GET",
        url: params.url,
        body: params.body,
      }),
    );
    if (!response.ok) {
      const detail = formatAscErrors(parseAscErrors(parseErrorBody(response.text)));
      return yield* new AppleConnectError({
        step,
        message: `App Store Connect returned ${String(response.status)}: ${detail}`,
        status: response.status,
      });
    }
    const body = yield* Effect.try({
      try: () => parseAscBody(response.text),
      catch: (cause) => new AppleConnectError({ step, message: messageOf(cause) }),
    });
    const decoded = Schema.decodeUnknownOption(params.schema, { onExcessProperty: "ignore" })(body);
    return decoded._tag === "Some"
      ? decoded.value
      : yield* new AppleConnectError({
          step,
          message: "App Store Connect returned an unexpected response shape.",
        });
  });
};

/** A to-one JSON:API relationship value. */
export const ascRelation = (type: string, id: string) => ({ data: { type, id } });

/** What a create or update writes: exactly these members, nothing filled in. */
interface AscWrite {
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly relationships?: Readonly<Record<string, unknown>>;
}

const CreatedResource = Schema.Struct({ data: Schema.Struct({ id: Schema.String }) });

/** Create a `/v1` resource and return its id. */
export const createAscResource = (
  params: AscRequestParams & { readonly type: string } & AscWrite,
): Effect.Effect<string, AppleConnectError> => {
  const { type, attributes, relationships, ...request } = params;
  return ascRequest({
    ...request,
    method: "POST",
    url: `/v1/${type}`,
    body: { data: { type, attributes, relationships } },
    schema: CreatedResource,
  }).pipe(Effect.map(({ data }) => data.id));
};

/**
 * Update a `/v1` resource with only the given attributes and relationships.
 * Apple keeps the value of every member the request does not name.
 */
export const patchAscResource = (
  params: AscRequestParams & { readonly type: string; readonly id: string } & AscWrite,
): Effect.Effect<void, AppleConnectError> => {
  const { type, id, attributes, relationships, ...request } = params;
  return ascRequest({
    ...request,
    method: "PATCH",
    url: `/v1/${type}/${id}`,
    body: { data: { type, id, attributes, relationships } },
    schema: Schema.Unknown,
  }).pipe(Effect.asVoid);
};

// ── Collections ──────────────────────────────────────────────────────────────

/** The `links` member of a paged response; every page schema carries it. */
export const AscPageLinks = Schema.optional(
  Schema.Struct({ next: Schema.optional(Schema.NullOr(Schema.String)) }),
);

/** The `relationships.<name>` value of a resource that names at most one other resource. */
export const AscRelation = Schema.optional(
  Schema.Struct({
    data: Schema.optional(Schema.NullOr(Schema.Struct({ id: Schema.String }))),
  }),
);

/**
 * Walk a collection's pages and return the rows `rowsOf` projects from each. Stops
 * at `limit` rows (all of them when omitted), at the end of the `links.next`
 * chain, or at {@link MAX_PAGES}.
 */
export const collectAscPages = <
  Page extends { readonly links?: typeof AscPageLinks.Type },
  Encoded,
  Row,
>(
  params: AscRequestParams & {
    readonly url: string;
    readonly schema: Schema.Codec<Page, Encoded>;
    readonly rowsOf: (page: Page) => readonly Row[];
    readonly limit?: number;
  },
): Effect.Effect<readonly Row[], AppleConnectError> =>
  Effect.gen(function* () {
    const limit = params.limit ?? Infinity;
    const rows: Row[] = [];
    let url: string | undefined = params.url;
    for (let page = 1; page <= MAX_PAGES && url !== undefined && rows.length < limit; page += 1) {
      const response: Page = yield* ascRequest({ ...params, url });
      rows.push(...params.rowsOf(response));
      url = toOptional(response.links?.next);
    }
    return rows.slice(0, limit);
  });
