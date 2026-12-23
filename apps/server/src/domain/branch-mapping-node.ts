import { isRecord } from "@better-update/type-guards";

// -- Branch mapping conditions ----------------------------------------------
//
// A mapping entry applies to a device when all of its conditions hold. Only the
// shapes the channel handlers write or have written are understood: `"true"` (no
// condition), a rolloutToken `hash_lt` leaf, that leaf under `and` with a
// runtimeVersion `==` leaf, and the older `hash_lt(mappingId, 0.NN)` string. The
// JSON uses EAS's names (expo/eas-cli src/channel/branch-mapping.ts), but not
// its wider grammar: a shape nobody can write is an entry that never matches.

interface RolloutTokenCondition {
  readonly clientKey: "rolloutToken";
  readonly branchMappingOperator: "hash_lt";
  readonly operand: number;
}

interface RuntimeVersionCondition {
  readonly clientKey: "runtimeVersion";
  readonly branchMappingOperator: "==";
  readonly operand: string;
}

export type BranchMappingCondition = RolloutTokenCondition | RuntimeVersionCondition;

export type BranchMappingLogic =
  | "true"
  | BranchMappingCondition
  | readonly ["and", ...BranchMappingCondition[]];

// Logic that is not understood. Kept apart from the empty list, which matches
// every device.
export const NEVER_MATCH = Symbol("branch-mapping-never-match");

export const isRolloutTokenCondition = (
  condition: BranchMappingCondition,
): condition is RolloutTokenCondition => condition.clientKey === "rolloutToken";

const isCondition = (value: unknown): value is BranchMappingCondition =>
  isRecord(value) &&
  ((value["clientKey"] === "rolloutToken" &&
    value["branchMappingOperator"] === "hash_lt" &&
    typeof value["operand"] === "number") ||
    (value["clientKey"] === "runtimeVersion" &&
      value["branchMappingOperator"] === "==" &&
      typeof value["operand"] === "string"));

const legacyHashLtRe = /^hash_lt\(mappingId,\s*(?<operand>[\d.]+)\)$/u;

const parseLegacyLogic = (
  logic: string,
): readonly BranchMappingCondition[] | typeof NEVER_MATCH => {
  const digits = legacyHashLtRe.exec(logic)?.groups?.["operand"];
  const operand = digits === undefined ? Number.NaN : Number.parseFloat(digits);
  return Number.isFinite(operand)
    ? [{ clientKey: "rolloutToken", branchMappingOperator: "hash_lt", operand }]
    : NEVER_MATCH;
};

const isUnknownArray = (value: unknown): value is readonly unknown[] => Array.isArray(value);

/** The conditions of one stored entry, all of which must hold, in stored order. */
export const parseConditions = (
  logic: unknown,
): readonly BranchMappingCondition[] | typeof NEVER_MATCH => {
  if (logic === "true") {
    return [];
  }
  if (typeof logic === "string") {
    return parseLegacyLogic(logic);
  }
  if (!isUnknownArray(logic)) {
    return isCondition(logic) ? [logic] : NEVER_MATCH;
  }
  const [head, ...members] = logic;
  return head === "and" && members.length > 0 && members.every(isCondition) ? members : NEVER_MATCH;
};

export interface EvaluationContext {
  /** The device's rollout bucket in [0, 1), or undefined when it sent no client id. */
  readonly rolloutToken: number | undefined;
  readonly runtimeVersion: string | undefined;
}

export const conditionHolds = (
  condition: BranchMappingCondition,
  ctx: EvaluationContext,
): boolean =>
  isRolloutTokenCondition(condition)
    ? ctx.rolloutToken !== undefined && ctx.rolloutToken < condition.operand
    : ctx.runtimeVersion === condition.operand;
