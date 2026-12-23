import { safeJsonParse } from "@better-update/safe-json";
import { isRecord } from "@better-update/type-guards";
import { Effect } from "effect";

import {
  conditionHolds,
  isRolloutTokenCondition,
  NEVER_MATCH,
  parseConditions,
} from "./branch-mapping-node";
import { CryptoService } from "./crypto-service";

import type {
  BranchMappingCondition,
  BranchMappingLogic,
  EvaluationContext,
} from "./branch-mapping-node";
import type { CryptoError } from "./crypto-service";

// -- Mapping container (parse) ----------------------------------------------

interface BranchMappingEntry {
  branchId: string;
  // Read through parseConditions: stored JSON may hold anything.
  branchMappingLogic: unknown;
}

interface BranchMapping {
  data: BranchMappingEntry[];
  // `salt` is a better-update local extension (EAS is saltless). Kept REQUIRED
  // so already-written rows still parse, and re-emitted by the builder.
  salt: string;
}

const isBranchMapping = (value: unknown): value is BranchMapping =>
  isRecord(value) && Array.isArray(value["data"]) && typeof value["salt"] === "string";

const emptyMapping: BranchMapping = { data: [], salt: "" };

const parseBranchMapping = (json: string): BranchMapping => {
  const raw = safeJsonParse(json);
  return isBranchMapping(raw) ? raw : emptyMapping;
};

// -- Builder functions (management API) ------------------------------------

// 2-decimal operand to match the legacy hash_lt(mappingId, 0.NN) precision.
const rolloutHashLtNode = (percentage: number): BranchMappingCondition => ({
  clientKey: "rolloutToken",
  branchMappingOperator: "hash_lt",
  operand: Number((percentage / 100).toFixed(2)),
});

export const buildBranchMapping = (params: {
  newBranchId: string;
  oldBranchId: string;
  percentage: number;
  salt: string;
  runtimeVersion?: string | undefined;
}): string => {
  const hashNode = rolloutHashLtNode(params.percentage);
  const firstLogic: BranchMappingLogic =
    params.runtimeVersion === undefined
      ? hashNode
      : [
          "and",
          {
            clientKey: "runtimeVersion",
            branchMappingOperator: "==",
            operand: params.runtimeVersion,
          },
          hashNode,
        ];
  const mapping: BranchMapping = {
    data: [
      { branchId: params.newBranchId, branchMappingLogic: firstLogic },
      { branchId: params.oldBranchId, branchMappingLogic: "true" },
    ],
    salt: params.salt,
  };
  return JSON.stringify(mapping);
};

// Rewrite ONLY the operand of the rolloutToken condition inside a first-entry
// logic, preserving a runtimeVersion constraint. Logic without that condition
// becomes a fresh canonical hash_lt leaf.
const withUpdatedHashOperand = (logic: unknown, percentage: number): BranchMappingLogic => {
  const conditions = parseConditions(logic);
  if (conditions === NEVER_MATCH || !conditions.some(isRolloutTokenCondition)) {
    return rolloutHashLtNode(percentage);
  }
  const updated = conditions.map((condition) =>
    isRolloutTokenCondition(condition) ? rolloutHashLtNode(percentage) : condition,
  );
  const [only, ...others] = updated;
  return only !== undefined && others.length === 0 ? only : ["and", ...updated];
};

export const updateBranchMappingPercentage = (existing: string, percentage: number): string => {
  const mapping = parseBranchMapping(existing);
  const [first, ...rest] = mapping.data;
  if (!first) {
    return JSON.stringify(mapping);
  }
  const nextLogic = withUpdatedHashOperand(first.branchMappingLogic, percentage);
  const updated: BranchMapping = {
    ...mapping,
    data: [{ ...first, branchMappingLogic: nextLogic }, ...rest],
  };
  return JSON.stringify(updated);
};

export const extractNewBranchId = (branchMappingJson: string): string | null => {
  const mapping = parseBranchMapping(branchMappingJson);
  const branchId = mapping.data[0]?.branchId;
  return branchId === undefined ? null : branchId;
};

// -- Reachable branch ids (cache invalidation + reaper liveness) ------------

// SUPERSET of what evaluateBranchMapping can return. Every entry whose logic is
// understood counts, INCLUDING hash_lt 0.00: over-counting is safe, while
// under-counting would let the reaper delete a still-routable branch's updates.
// An entry whose logic is not understood never matches, so it is left out —
// EXCEPT the last one, which the evaluator routes to unconditionally as the
// anti-brick fallback.
export const extractReachableBranchIds = (branchMappingJson: string): readonly string[] => {
  const mapping = parseBranchMapping(branchMappingJson);
  const fallbackBranchId = mapping.data.at(-1)?.branchId;
  const normalizedReachable = mapping.data.reduce<readonly string[]>((branchIds, entry) => {
    const conditions = parseConditions(entry.branchMappingLogic);
    return conditions !== NEVER_MATCH && !branchIds.includes(entry.branchId)
      ? [...branchIds, entry.branchId]
      : branchIds;
  }, []);
  return fallbackBranchId !== undefined && !normalizedReachable.includes(fallbackBranchId)
    ? [...normalizedReachable, fallbackBranchId]
    : normalizedReachable;
};

// -- Evaluator (manifest resolution) ---------------------------------------

export const evaluateBranchMapping = (
  branchMappingJson: string,
  ctx: {
    easClientId?: string | undefined;
    runtimeVersion?: string | undefined;
  },
): Effect.Effect<string | null, CryptoError, CryptoService> =>
  Effect.gen(function* () {
    const mapping = parseBranchMapping(branchMappingJson);
    // INTENTIONAL EAS DIVERGENCE: EAS branchMappingLogic is first-match-wins and
    // yields NO branch (no-update) when nothing matches and there is no explicit
    // 'true' entry. better-update instead always routes to the LAST entry's
    // branchId as an anti-brick fallback (matches the legacy implementation;
    // every first-party builder writes a 'true' last entry, so it is benign in
    // practice). This fallback is UNCONDITIONAL — it applies even if the last
    // entry's logic is not understood (NEVER_MATCH) — so extractReachableBranchIds
    // ALWAYS includes the last branchId to stay a strict superset of routes.
    const last = mapping.data.at(-1)?.branchId;
    const fallback = last === undefined ? null : last;

    const entries = mapping.data.flatMap((entry) => {
      const conditions = parseConditions(entry.branchMappingLogic);
      return conditions === NEVER_MATCH ? [] : [{ branchId: entry.branchId, conditions }];
    });

    // Compute the rolloutToken fraction ONCE — only with an easClientId AND at
    // least one rolloutToken condition.
    const { easClientId } = ctx;
    const needsRolloutToken = entries.some((entry) =>
      entry.conditions.some(isRolloutTokenCondition),
    );
    const evalCtx: EvaluationContext = {
      rolloutToken:
        easClientId !== undefined && needsRolloutToken
          ? yield* (yield* CryptoService).sha256Fraction(mapping.salt, easClientId)
          : undefined,
      runtimeVersion: ctx.runtimeVersion,
    };

    // First entry (top-to-bottom) whose conditions all hold.
    const matched = entries.find((entry) =>
      entry.conditions.every((condition) => conditionHolds(condition, evalCtx)),
    );

    return matched?.branchId ?? fallback;
  });
