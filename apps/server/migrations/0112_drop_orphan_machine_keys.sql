-- End the vault access of robots that are already gone. Revoking a robot, or
-- deleting its project, used to remove only the robot row: its machine key
-- stayed a recipient of both vaults, and every rotation wrapped the new vault
-- key to it again. The server now drops those wraps together with the robot.
--
-- An orphan is a machine key with no live robot, a revoked but not deleted robot
-- row included. This deliberately does NOT flag the vaults for rotation: the
-- flag blocks credential reads for the whole organization, and these robots'
-- bearers are already dead. The audit row per dropped recipient tells an admin
-- which organizations should plan a rotation.

-- A regular table, because D1 has no temporary ones. Dropped at the end.
CREATE TABLE "orphan_machine_keys_0112" AS
SELECT
  k."id" AS "id",
  k."organization_id" AS "organization_id",
  k."label" AS "label",
  EXISTS (
    SELECT 1 FROM "org_vault_key_wraps" w
    WHERE w."user_encryption_key_id" = k."id"
  ) AS "credentials_vault",
  EXISTS (
    SELECT 1 FROM "org_env_vault_key_wraps" w
    WHERE w."recipient_kind" = 'machine' AND w."recipient_id" = k."id"
  ) AS "env_vault"
FROM "user_encryption_keys" k
WHERE k."kind" = 'machine'
  AND NOT EXISTS (
    SELECT 1 FROM "robot_account" r
    WHERE r."user_encryption_key_id" = k."id" AND r."revoked_at" IS NULL
  );

INSERT INTO "audit_logs"
  ("id", "organization_id", "actor_id", "actor_email", "action", "resource_type", "resource_id", "metadata", "source")
SELECT
  lower(hex(randomblob(16))),
  "organization_id",
  NULL,
  'migration:0112',
  'vault.recipient.dropped',
  'vaultAccess',
  "organization_id",
  json_object(
    'reason', 'orphan-machine-key',
    'droppedMachineKeyIds', json_array("id"),
    'label', "label",
    'credentialsVault', json(iif("credentials_vault", 'true', 'false')),
    'envVault', json(iif("env_vault", 'true', 'false')),
    'rotationPending', json('false'),
    'rotationRecommended', json('true')
  ),
  'session'
FROM "orphan_machine_keys_0112"
WHERE "credentials_vault" OR "env_vault";

DELETE FROM "org_vault_key_wraps"
WHERE "user_encryption_key_id" IN (SELECT "id" FROM "orphan_machine_keys_0112");

DELETE FROM "org_env_vault_key_wraps"
WHERE "recipient_kind" = 'machine'
  AND "recipient_id" IN (SELECT "id" FROM "orphan_machine_keys_0112");

UPDATE "user_encryption_keys"
SET "revoked_at" = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE "revoked_at" IS NULL
  AND "id" IN (SELECT "id" FROM "orphan_machine_keys_0112");

DROP TABLE "orphan_machine_keys_0112";
