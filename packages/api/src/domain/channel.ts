import { Schema } from "effect";

import { DateTimeString, DeletedResult, Id, PaginationParams, sortParam } from "./common";

export const Channel = Schema.Struct({
  id: Id,
  projectId: Id,
  name: Schema.String,
  branchId: Id,
  // Branch names resolved server-side so channel surfaces never need a
  // separate branches fetch to label the linked branch or an active rollout's
  // target. Optional for wire compatibility with older servers; absent = fall
  // back to the raw ids. `rolloutTargetBranchName` is present only while a
  // branch rollout is active (branchMappingJson non-null with a target).
  branchName: Schema.optional(Schema.String),
  rolloutTargetBranchName: Schema.optional(Schema.String),
  branchMappingJson: Schema.NullOr(Schema.String),
  cacheVersion: Schema.Number,
  isPaused: Schema.Boolean,
  isBuiltin: Schema.Boolean,
  createdAt: DateTimeString,
}).annotate({ identifier: "Channel" });
export type Channel = typeof Channel.Type;

export const ChannelSortColumn = Schema.Literals(["name", "createdAt"]);

export const ChannelSort = sortParam(ChannelSortColumn);

export const ListChannelsParams = Schema.Struct({
  projectId: Id,
  ...PaginationParams.fields,
  query: Schema.optional(Schema.String),
  // Restrict to channels whose linked (default) branch is this branch.
  branchId: Schema.optional(Id),
  sort: Schema.optional(ChannelSort),
});

/**
 * The name of a channel about to be created. Devices ask for it in the
 * `expo-channel-name` header, so a name that no header value can carry would never
 * be reached. Channels stored before this rule may break it.
 */
export const NewChannelName = Schema.String.check(
  Schema.isMinLength(1),
  Schema.makeFilter(
    (name) =>
      // eslint-disable-next-line no-control-regex -- the point is to reject control characters
      (name.trim() === name && !/[\u0000-\u001F\u007F]/u.test(name)) ||
      "A channel name must not start or end with whitespace or contain control characters",
  ),
);

export const CreateChannelBody = Schema.Struct({
  projectId: Id,
  name: NewChannelName,
  branchId: Id,
});

export const UpdateChannelBody = Schema.Struct({
  branchId: Id,
});

export const CreateBranchRolloutBody = Schema.Struct({
  newBranchId: Id,
  percentage: Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 1, maximum: 100 })),
  runtimeVersion: Schema.optional(Schema.String.check(Schema.isMinLength(1))),
});

export const DeleteChannelResult = DeletedResult;
