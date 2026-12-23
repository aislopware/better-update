import { Schema } from "effect";

import {
  BooleanFromString,
  csvList,
  DateTimeString,
  DeletedResult,
  Id,
  JsonRecord,
  PaginationParams,
  Platform,
  sortParam,
} from "./common";

export const Update = Schema.Struct({
  id: Id,
  branchId: Id,
  // Branch name resolved server-side (join at read time) so list/detail
  // surfaces never need a separate branches fetch to label rows. Optional for
  // wire compatibility with older servers; absent = fall back to the id.
  branchName: Schema.optional(Schema.String),
  runtimeVersion: Schema.String,
  platform: Platform,
  message: Schema.String,
  metadataJson: Schema.String,
  extraJson: Schema.NullOr(Schema.String),
  groupId: Schema.String,
  rolloutPercentage: Schema.Number,
  isRollback: Schema.Boolean,
  signature: Schema.NullOr(Schema.String),
  certificateChain: Schema.NullOr(Schema.String),
  manifestBody: Schema.NullOr(Schema.String),
  directiveBody: Schema.NullOr(Schema.String),
  fingerprintHash: Schema.NullOr(Schema.String),
  // Git provenance captured at publish time (mirrors EAS gitCommitHash +
  // isGitWorkingTreeDirty, and the Build read schema). `gitCommit` is the
  // resolved HEAD SHA or null on a non-git project / empty repo; `gitDirty`
  // flags an uncommitted working tree (false when clean or unknown).
  gitCommit: Schema.NullOr(Schema.String),
  gitDirty: Schema.Boolean,
  // True for embedded-baseline registrations (bsdiff patch bases baked into a
  // native build) — never served as OTA updates and excluded from plain lists.
  isEmbedded: Schema.Boolean,
  totalAssetSize: Schema.Number,
  createdAt: DateTimeString,
}).annotate({ identifier: "Update" });
export type Update = typeof Update.Type;

export const UpdateSortColumn = Schema.Literals([
  "createdAt",
  "runtimeVersion",
  "platform",
  "rolloutPercentage",
]);

export const UpdateSort = sortParam(UpdateSortColumn);

export const ListUpdatesParams = Schema.Struct({
  projectId: Id,
  branchId: Schema.optional(csvList(Id)),
  platform: Schema.optional(Platform),
  runtimeVersion: Schema.optional(Schema.String),
  fingerprintHash: Schema.optional(Schema.String),
  // Case-insensitive substring match on the publish message or git commit SHA.
  query: Schema.optional(Schema.String),
  // Omitted/false = published updates only; true = embedded baselines only.
  isEmbedded: Schema.optional(BooleanFromString),
  ...PaginationParams.fields,
  sort: Schema.optional(UpdateSort),
});

/**
 * A candidate base update the CLI can diff a new bundle against to produce a
 * bsdiff patch. One row per recent published update (+ the embedded baseline),
 * carrying the launch-asset hash so the CLI can fetch the exact base bytes.
 */
export const PatchBaseCandidate = Schema.Struct({
  updateId: Id,
  launchAssetHash: Schema.String,
  runtimeVersion: Schema.String,
  platform: Platform,
  isEmbedded: Schema.Boolean,
  createdAt: DateTimeString,
}).annotate({ identifier: "PatchBaseCandidate" });
export type PatchBaseCandidate = typeof PatchBaseCandidate.Type;

/**
 * Query params for listing patch-base candidates. Scoped to a single
 * (project, branch|channel, runtimeVersion, platform). `branchId` and `channel`
 * are mutually exclusive resolution inputs; the server resolves `channel` to a
 * branch. `limit` bounds the recent window (defaulted + capped server-side).
 */
export const ListPatchBasesParams = Schema.Struct({
  projectId: Id,
  branchId: Schema.optional(Id),
  channel: Schema.optional(Schema.String.check(Schema.isMinLength(1))),
  runtimeVersion: Schema.String.check(Schema.isMinLength(1)),
  platform: Platform,
  limit: Schema.optional(Schema.NumberFromString),
});

export const AssetRef = Schema.Struct({
  hash: Schema.String,
  key: Schema.String,
  isLaunch: Schema.Boolean,
  contentChecksum: Schema.optional(Schema.String),
});

export const UpdateAssetEntry = Schema.Struct({
  hash: Schema.String,
  key: Schema.String,
  isLaunch: Schema.Boolean,
  contentChecksum: Schema.NullOr(Schema.String),
});

const RolloutPercentage = Schema.Number.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: 1, maximum: 100 }),
);

export const CreateUpdateBody = Schema.Struct({
  branch: Schema.String.check(Schema.isMinLength(1)),
  // Destination branch by id. When present it is AUTHORITATIVE: `branch` is
  // ignored, and no branch or channel is created. A name cannot target a branch
  // that was renamed, or that a channel of another name serves. Send `branch`
  // too, for servers that do not know this field.
  branchId: Schema.optional(Id),
  // Destination project. `projectId` is AUTHORITATIVE and always wins: it is the
  // same id every read command (`status`, `branches`, `env`) resolves through, so
  // reads and writes can no longer disagree about which project is being touched.
  //
  // `slug` is the legacy locator, kept only so a CLI predating `projectId` still
  // publishes against a current server. It is a WEAK identifier: Expo derives it
  // from the app `name` when `slug` is unset, so two sibling apps in one org can
  // easily resolve to a THIRD project that happens to own that slug — a
  // cross-tenant publish the CLI reported as success. Never resolve by slug when
  // a projectId is present, and never add a new caller that sends slug alone.
  projectId: Schema.optional(Id),
  slug: Schema.optional(Schema.String.check(Schema.isMinLength(1))),
  runtimeVersion: Schema.String.check(Schema.isMinLength(1)),
  platform: Platform,
  message: Schema.String,
  // One id per publish, shared by its platforms. A group stays on one branch and
  // holds one update per platform and runtime version; anything else is a 409.
  groupId: Schema.String.check(Schema.isMinLength(1)),
  metadata: JsonRecord,
  extra: Schema.optional(JsonRecord),
  assets: Schema.Array(AssetRef),
  // Client-supplied deterministic update id. Two distinct contracts share this
  // one optional field; which one applies is decided by `isEmbedded`:
  //
  //  • render-then-sign (isEmbedded:false): the launchAsset.url + the manifest's
  //    own `id` field must be known BEFORE signing, so the CLI generates the id
  //    and the server persists THAT id (rather than generating one), keeping the
  //    served row id, the manifest id, and the bundle-route id all equal to the
  //    signed value. The server takes the row id from `manifestBody.id`, so this
  //    field may be omitted, and a different value is refused. Permissive shape
  //    (any `Id`); omitted on the unsigned path (server generates).
  //
  //  • embedded baseline (isEmbedded:true): id MUST be the lowercase
  //    `app.manifest` UUID baked into the native binary at build time (the value
  //    the device reports as `expo-embedded-update-id`). It is REQUIRED and
  //    lowercase-UUID-validated server-side (see UuidLower /
  //    domain/embedded-baseline-validation.ts) so first-launch bsdiff patches
  //    keyed by the embedded id resolve against this row.
  //
  // The schema-level shape stays `Schema.optional(Id)` because both contracts
  // coexist on one body; the embedded-only strictness lives in the handler,
  // where `id` and `isEmbedded` are correlated.
  id: Schema.optional(Id),
  manifestBody: Schema.optional(Schema.String),
  // Needed for a signed rollback, or one with a chosen commitTime. Without it the
  // server dates the rollback just after the live update and renders the directive.
  directiveBody: Schema.optional(Schema.String),
  isRollback: Schema.optional(Schema.Boolean),
  // The FULL `expo-signature` SFV string (sig/keyid/alg), not bare base64.
  signature: Schema.optional(Schema.String),
  certificateChain: Schema.optional(Schema.String),
  rolloutPercentage: Schema.optional(RolloutPercentage),
  fingerprintHash: Schema.optional(Schema.String.check(Schema.isMinLength(1))),
  // Git provenance captured at publish time (mirrors EAS gitCommitHash +
  // isGitWorkingTreeDirty, and the builds path). Both optional — present only
  // when the project root is a readable git repo. `gitCommit` is the resolved
  // HEAD SHA; `gitDirty` flags an uncommitted working tree. Sent ALWAYS when
  // git is readable (not gated on --auto), matching EAS.
  gitCommit: Schema.optional(Schema.String.check(Schema.isMinLength(1))),
  gitDirty: Schema.optional(Schema.Boolean),
  // When true, this update becomes the embedded baseline for
  // (project, runtimeVersion, platform) — the patch base for first-launch
  // bsdiff patches (the client sends its id as `expo-embedded-update-id`).
  // Exactly one embedded baseline exists per (runtime, platform); publishing a
  // new one flips the flag. The embedded bundle's launch asset is uploaded via
  // the normal assets flow — no separate bytes field.
  isEmbedded: Schema.optional(Schema.Boolean),
});

export const RepublishBody = Schema.Struct({
  sourceUpdateId: Schema.optional(Id),
  sourceGroupId: Schema.optional(Schema.String.check(Schema.isMinLength(1))),
  destinationBranchId: Schema.optional(Id),
  destinationChannel: Schema.optional(Schema.String.check(Schema.isMinLength(1))),
  message: Schema.optional(Schema.String),
  // Rollout of every copy from the moment it exists; absent means 100.
  rolloutPercentage: Schema.optional(RolloutPercentage),
  // Each replacement manifest's own `id` becomes the new update's id, so it must
  // not belong to an existing update (the source included).
  signedUpdates: Schema.optional(
    Schema.Array(
      Schema.Struct({
        sourceUpdateId: Id,
        manifestBody: Schema.String.check(Schema.isMinLength(1)),
        signature: Schema.String.check(Schema.isMinLength(1)),
        certificateChain: Schema.String.check(Schema.isMinLength(1)),
      }),
    ),
  ),
});

export const RepublishResult = Schema.Struct({
  updates: Schema.Array(Update),
});

export const DeleteUpdateResult = DeletedResult;
