/**
 * App Store **sandbox testers** (IAP testing accounts). Backs
 * `apple sandbox list/create/delete`.
 *
 * **List** prefers the PUBLIC ASC REST API (`GET /v2/sandboxTesters`, JWT auth,
 * CI-safe) — apple-utils has no model for the v2 resource, so it is a raw read
 * ({@link listSandboxTestersV2}) — with the cookie (Apple ID) path as fallback.
 * **Create/delete** stay cookie-only: the public API exposes no
 * create/delete for sandbox testers (spec 4.4.1 has only GET + PATCH on `/v2`),
 * so those go through the apple-utils `SandboxTester` model (Iris v1).
 */
import { compact, toDbNull } from "@better-update/type-guards";
import AppleUtils from "@expo/apple-utils";
import { Effect, Schema } from "effect";

import { buildAscToken, wrapConnect } from "../lib/apple-asc-connect";
import { ASC_MAX_PAGE_SIZE, AscPageLinks, collectAscPages } from "../lib/asc-rest";

import type { AppleConnectError } from "../lib/apple-asc-connect";
import type { FetchFn } from "../lib/asc-build-upload";
import type { AscCredentials } from "../lib/asc-credentials";

/** A sandbox tester projected to the (non-secret) fields the CLI surfaces. */
export interface SandboxTesterView {
  readonly id: string;
  readonly email: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly territory: string | null;
  readonly applePayCompatible: boolean;
}

const toView = (tester: AppleUtils.SandboxTester): SandboxTesterView => ({
  id: tester.id,
  email: tester.attributes.email,
  firstName: tester.attributes.firstName,
  lastName: tester.attributes.lastName,
  territory: toDbNull(tester.attributes.appStoreTerritory?.id),
  applePayCompatible: tester.attributes.applePayCompatible,
});

/** List the team's sandbox testers over the cookie (Apple ID) session. */
export const listSandboxTesters = (ctx: AppleUtils.RequestContext) =>
  wrapConnect("apple-list-sandbox-testers", async () =>
    AppleUtils.SandboxTester.getAsync(ctx),
  ).pipe(Effect.map((testers) => testers.map(toView)));

// ── Public-API list (`GET /v2/sandboxTesters`, JWT auth) ─────────────────────

/**
 * SandboxTesterV2 attributes (spec 4.4.1), decoded leniently — absent fields
 * default at the schema so both auth paths render the same empty values.
 */
const SandboxTesterV2Attributes = Schema.Struct({
  firstName: Schema.String.pipe(Schema.withDecodingDefaultType(Effect.succeed(""))),
  lastName: Schema.String.pipe(Schema.withDecodingDefaultType(Effect.succeed(""))),
  /** The tester's Apple Account email — the v2 name for v1's `email`. */
  acAccountName: Schema.String.pipe(Schema.withDecodingDefaultType(Effect.succeed(""))),
  territory: Schema.optional(Schema.NullOr(Schema.String)),
  applePayCompatible: Schema.Boolean.pipe(Schema.withDecodingDefaultType(Effect.succeed(false))),
});

const EMPTY_V2_ATTRIBUTES: typeof SandboxTesterV2Attributes.Type = {
  firstName: "",
  lastName: "",
  acAccountName: "",
  territory: null,
  applePayCompatible: false,
};

const SandboxTestersV2Response = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      attributes: SandboxTesterV2Attributes.pipe(
        Schema.withDecodingDefaultType(Effect.succeed(EMPTY_V2_ATTRIBUTES)),
      ),
    }),
  ),
  links: AscPageLinks,
});

type SandboxTesterV2Resource = (typeof SandboxTestersV2Response.Type)["data"][number];

/**
 * Project a v2 resource onto the same {@link SandboxTesterView} the cookie path
 * produces, so both auth paths keep one output/JSON contract. Every v1 field has
 * a v2 counterpart (`email` ← `acAccountName`); absent attributes render empty.
 */
const toViewFromV2 = (resource: SandboxTesterV2Resource): SandboxTesterView => ({
  id: resource.id,
  email: resource.attributes.acAccountName,
  firstName: resource.attributes.firstName,
  lastName: resource.attributes.lastName,
  territory: toDbNull(resource.attributes.territory),
  applePayCompatible: resource.attributes.applePayCompatible,
});

/**
 * List sandbox testers over the public ASC REST API. Fails with
 * {@link AppleConnectError} on any HTTP/decode error so the caller can fall
 * back to the cookie path.
 */
export const listSandboxTestersV2 = (params: {
  readonly credentials: AscCredentials;
  /** Injectable for tests; defaults to global fetch. */
  readonly fetchFn?: FetchFn;
}): Effect.Effect<readonly SandboxTesterView[], AppleConnectError> =>
  collectAscPages({
    ctx: { token: buildAscToken(params.credentials) },
    fetchFn: params.fetchFn,
    step: "apple-list-sandbox-testers-v2",
    url: `/v2/sandboxTesters?limit=${ASC_MAX_PAGE_SIZE}`,
    schema: SandboxTestersV2Response,
    rowsOf: (page) => page.data.map(toViewFromV2),
  });

export interface CreateSandboxTesterInput {
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string;
  readonly password: string;
  readonly secretQuestion?: string;
  readonly secretAnswer?: string;
  /** Birth date, YYYY-MM-DD. */
  readonly birthDate?: string;
}

/** Create a sandbox tester. `confirmPassword` is mirrored from `password` automatically. */
export const createSandboxTester = (
  ctx: AppleUtils.RequestContext,
  input: CreateSandboxTesterInput,
) =>
  wrapConnect("apple-create-sandbox-tester", async () =>
    AppleUtils.SandboxTester.createAsync(ctx, {
      attributes: compact({
        firstName: input.firstName,
        lastName: input.lastName,
        email: input.email,
        password: input.password,
        confirmPassword: input.password,
        secretQuestion: input.secretQuestion,
        secretAnswer: input.secretAnswer,
        birthDate: input.birthDate,
      }),
    }),
  ).pipe(Effect.map(toView));

/** Delete a sandbox tester by id. */
export const deleteSandboxTester = (ctx: AppleUtils.RequestContext, id: string) =>
  wrapConnect("apple-delete-sandbox-tester", async () =>
    AppleUtils.SandboxTester.deleteAsync(ctx, { id }),
  );
