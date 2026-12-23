import { safeJsonParse } from "@better-update/safe-json";
import { compact, isRecord } from "@better-update/type-guards";

interface RolloutEntry {
  branchId: string;
  branchMappingLogic: unknown;
}

interface BranchMappingShape {
  data: RolloutEntry[];
}

const isBranchMapping = (value: unknown): value is BranchMappingShape =>
  typeof value === "object" && value !== null && "data" in value && Array.isArray(value.data);

export interface RolloutState {
  readonly targetBranchId: string;
  readonly percentage: number;
  /** Set when only clients on this runtime version take part. */
  readonly runtimeVersion?: string;
}

// The server stores rollout logic as the legacy string `hash_lt(mappingId, 0.NN)`,
// as the node `{ clientKey: "rolloutToken", branchMappingOperator: "hash_lt", operand }`,
// or as that node in an `["and", ...]` with one for the runtime version (see
// apps/server/src/domain/branch-mapping-node.ts).
const rolloutConditions = (logic: unknown): readonly unknown[] =>
  Array.isArray(logic) && logic[0] === "and" ? logic.slice(1) : [logic];

const rolloutOperand = (condition: unknown): number | undefined => {
  if (typeof condition === "string") {
    const match = /^hash_lt\(mappingId,\s*(?<operand>[\d.]+)\)$/u.exec(condition);
    return match?.[1] ? Number.parseFloat(match[1]) : undefined;
  }
  return isRecord(condition) &&
    condition["clientKey"] === "rolloutToken" &&
    condition["branchMappingOperator"] === "hash_lt" &&
    typeof condition["operand"] === "number"
    ? condition["operand"]
    : undefined;
};

const runtimeOperand = (condition: unknown): string | undefined =>
  isRecord(condition) &&
  condition["clientKey"] === "runtimeVersion" &&
  condition["branchMappingOperator"] === "==" &&
  typeof condition["operand"] === "string"
    ? condition["operand"]
    : undefined;

export const parseRolloutState = (json: string): RolloutState | null => {
  const parsed = safeJsonParse(json);
  if (!isBranchMapping(parsed) || parsed.data.length === 0) {
    return null;
  }
  const [first] = parsed.data;
  if (!first) {
    return null;
  }
  const conditions = rolloutConditions(first.branchMappingLogic);
  const operand = conditions.map(rolloutOperand).find((value) => value !== undefined);
  return operand !== undefined && Number.isFinite(operand)
    ? compact({
        targetBranchId: first.branchId,
        percentage: Math.round(operand * 100),
        runtimeVersion: conditions.map(runtimeOperand).find((value) => value !== undefined),
      })
    : null;
};
