import { sql } from "kysely";

import type { RawBuilder } from "kysely";

// Aliased so that a `branches.id` passed in still means the caller's table: an
// unaliased `branches` here would shadow it and compare each id with itself.
const projectOfBranch = (branchId: RawBuilder<string>) =>
  sql<string>`(SELECT "referenced_branch"."project_id" FROM "branches" AS "referenced_branch" WHERE "referenced_branch"."id" = ${branchId})`;

/**
 * A channel references a branch either as its current `branch_id` or as a
 * rollout target inside `branch_mapping_json`. The one definition of that link,
 * for every query that asks which channels a branch reaches: it takes the
 * channel table's name or alias and how the branch id is supplied (a bound value
 * for one branch, a column reference when correlating per row).
 *
 * The mapping half reads JSON, so no index serves the OR. A channel only ever
 * points at branches of its own project, and the project test in front narrows
 * the scan from every channel of the instance to that project's. Pass
 * `projectId` when the outer query already has it, to save the lookup.
 */
export const channelReferencesBranch = (
  channel: string,
  branchId: RawBuilder<string>,
  projectId: RawBuilder<string> = projectOfBranch(branchId),
) => {
  const mapping = sql.ref(`${channel}.branch_mapping_json`);
  return sql<boolean>`(${sql.ref(`${channel}.project_id`)} = ${projectId} AND (${sql.ref(`${channel}.branch_id`)} = ${branchId} OR (${mapping} IS NOT NULL AND EXISTS (SELECT 1 FROM json_each(${mapping}, '$.data') AS "branch_mapping_entry" WHERE json_extract("branch_mapping_entry"."value", '$.branchId') = ${branchId}))))`;
};
