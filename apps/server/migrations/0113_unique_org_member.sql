-- One membership per person per organization. Two accepted invitations used to
-- leave two rows: the server read one of them, and removing the person deleted
-- one of them, so the other kept the access.
--
-- The row that stays is the owner row, else the lowest rowid, which is the row
-- every lookup returns today. Nothing moves over from the dropped rows: their
-- roles have had no effect, and merging them would grant access nobody has. The
-- audit entry records them, so that an admin can grant them again.

-- A regular table, because D1 has no temporary ones. Dropped at the end.
CREATE TABLE "member_merge_0113" AS
SELECT "id", "organization_id", "user_id", "role", "keep_id"
FROM (
  SELECT
    "id",
    "organization_id",
    "user_id",
    "role",
    first_value("id") OVER (
      PARTITION BY "organization_id", "user_id"
      ORDER BY "role" <> 'owner', rowid
    ) AS "keep_id"
  FROM "member"
)
WHERE "id" <> "keep_id";

INSERT INTO "audit_logs"
  ("id", "organization_id", "actor_id", "actor_email", "action", "resource_type", "resource_id", "metadata", "source")
SELECT
  lower(hex(randomblob(16))),
  d."organization_id",
  NULL,
  'migration:0113',
  'member.delete',
  'member',
  d."id",
  json_object(
    'reason', 'duplicate-membership',
    'userId', d."user_id",
    'keptMemberId', d."keep_id",
    'keptRole', (SELECT k."role" FROM "member" k WHERE k."id" = d."keep_id"),
    'droppedRole', d."role",
    'droppedAllProjectsRole', (
      SELECT o."role" FROM "org_project_member" o
      WHERE o."organization_id" = d."organization_id"
        AND o."principal_type" = 'member' AND o."principal_id" = d."id"
    ),
    'droppedProjectRoles', json((
      SELECT json_group_array(json_object('projectId', p."project_id", 'role', p."role"))
      FROM "project_member" p
      WHERE p."organization_id" = d."organization_id"
        AND p."principal_type" = 'member' AND p."principal_id" = d."id"
    ))
  ),
  'session'
FROM "member_merge_0113" d;

DELETE FROM "project_member"
WHERE "principal_type" = 'member'
  AND "principal_id" IN (SELECT "id" FROM "member_merge_0113");

DELETE FROM "org_project_member"
WHERE "principal_type" = 'member'
  AND "principal_id" IN (SELECT "id" FROM "member_merge_0113");

DELETE FROM "member"
WHERE "id" IN (SELECT "id" FROM "member_merge_0113");

DROP TABLE "member_merge_0113";

-- Also serves the lookups by organization alone.
CREATE UNIQUE INDEX "member_organization_user_uidx" ON "member" ("organization_id", "user_id");
DROP INDEX "member_organization_id_idx";
