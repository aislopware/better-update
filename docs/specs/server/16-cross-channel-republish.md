# 16. Cross-Channel Republish (Promote)

## Overview

Promote a tested update from one channel/branch to another without rebuilding. The server creates new update rows on the destination branch pointing to the same content-addressed assets — no R2 upload needed.

This extends the existing within-branch republish (spec 09) to work across branches. EAS CLI supports this via `eas update:republish --destination-channel production`.

## Endpoint

`POST /api/updates/republish` (`application/json`):

**Single update republish:**

| Field                 | Type   | Required | Description                                                                                                                 |
| --------------------- | ------ | -------- | --------------------------------------------------------------------------------------------------------------------------- |
| `sourceUpdateId`      | string | \*       | ID of the update to republish                                                                                               |
| `sourceGroupId`       | string | \*       | Group ID — republish all updates in the group                                                                               |
| `destinationBranchId` | string | \*\*     | Target branch ID                                                                                                            |
| `destinationChannel`  | string | \*\*     | Target channel name (resolved to its linked branch)                                                                         |
| `message`             | string | No       | Override publish message (defaults to source update's message)                                                              |
| `rolloutPercentage`   | number | No       | 1-100, the rollout of every copy from the moment it exists (default 100)                                                    |
| `signedUpdates`       | array  | No       | Replacement signed manifests, one per signed source update: `{ sourceUpdateId, manifestBody, signature, certificateChain }` |

\* Exactly one of `sourceUpdateId` or `sourceGroupId` must be provided.

\*\* Exactly one of `destinationBranchId` or `destinationChannel` must be provided.

**Response** (`200 OK`):

```json
{
  "updates": [
    {
      "id": "<new-uuidv7>",
      "branchId": "<destination-branch-id>",
      "groupId": "<new-group-id>",
      "platform": "ios",
      "runtimeVersion": "1.0.0",
      "message": "...",
      "createdAt": "..."
    }
  ]
}
```

Auth: API key (`Authorization: Bearer <key>`).

### Code Signing Guard

A signature covers the exact manifest, its id and its date included, so it cannot be copied to a new update. For every source update that is signed or has a stored body, the request must carry a replacement in `signedUpdates`; without one the endpoint returns **`400 Bad Request`** and names the source updates.

For each replacement the server:

- checks the manifest against the source update's runtime version, assets and `extra`, and verifies the signature against the certificate;
- takes the new update's id from the manifest's own `id`. It must be a lower-case UUID that no update has yet, the source included (`409`), and `launchAsset.url` must name this project and that id (`400`);
- requires its `createdAt` to be newer than the destination's live update, as on publish (`409`).

`better-update update promote --private-key-path <key>` signs the replacement manifests.

## Processing Flow

```mermaid
flowchart TD
    Start["POST /api/updates/republish"] --> Parse["1 · Parse & validate request body"]
    Parse --> Fetch["2 · Fetch source update(s) + assets from D1"]
    Fetch --> Guard{"3 · Source is_rollback?"}
    Guard -->|Yes| Reject["400: Cannot republish a rollback directive"]
    Guard -->|No| Resolve["4 · Resolve destination"]
    Resolve --> ByBranch{"destinationBranchId<br/>or destinationChannel?"}
    ByBranch -->|"destinationBranchId"| BranchLookup{"5a · Branch exists?"}
    BranchLookup -->|No| R404["404: Branch not found"]
    BranchLookup -->|Yes| Continue["Continue"]
    ByBranch -->|"destinationChannel"| ChanLookup{"5b · Channel exists?"}
    ChanLookup -->|Yes| UseChanBranch["Use channel.branch_id"]
    ChanLookup -->|No| R404b["404: Channel not found"]
    UseChanBranch --> Continue
    Continue --> DO["6 · Route to PublishCoordinator DO<br/>(destination branch)"]
    DO --> GenID["7a · New ids<br/>(from the signed manifest, else generated)"]
    GenID --> GenGroup["7b · Generate new group_id"]
    GenGroup --> InsUpd["7c · INSERT INTO updates<br/>(new id, destination branch_id,<br/>same runtime_version, platform,<br/>metadata_json, extra_json)"]
    InsUpd --> InsAssets["7d · INSERT INTO update_assets<br/>(same asset_key, asset_hash, is_launch)"]
    InsAssets --> Purge["8 · ctx.waitUntil:<br/>Cache Purge API (destination branch)<br/>KV.delete if channel changed"]
    InsAssets --> Response["9 · Return new update record(s)"]
```

### Transaction Boundary

Steps 7a–7d execute within a **single D1 transaction**. For group republish (multiple source updates), all new `updates` rows and their `update_assets` mappings are inserted atomically. If any insert fails, the entire republish is rolled back — no partial group is created on the destination branch.

```sql
BEGIN TRANSACTION;
-- For each source update in the group:
INSERT INTO updates (...) VALUES (...);       -- new id, destination branch
INSERT INTO update_assets (...) VALUES (...); -- copied asset mappings
COMMIT;
```

### Step Details

**Step 2 — Fetch source:**

- If `sourceUpdateId`: fetch single update + its `update_assets` rows
- If `sourceGroupId`: fetch all updates with matching `group_id` + their `update_assets` rows. Reject if group is empty (no matching updates).

**Step 4/5 — Resolve destination:**

- If `destinationBranchId`: look up branch by ID in D1. Return `404` if branch does not exist. **No auto-creation** — a branch ID references a specific existing resource; auto-creating from an ID alone is not actionable (no name available).
- If `destinationChannel`: look up channel by name in D1, use its `branch_id`. Return `404` if channel does not exist. **No auto-creation** — unlike the publish endpoint which creates branch+channel on first publish, republish targets existing infrastructure.

**Step 7 — Create new records:**

For each source update in the group:

| Field                | Value                                                                                        |
| -------------------- | -------------------------------------------------------------------------------------------- |
| `id`                 | The signed replacement's own `id`, or a generated one                                        |
| `branch_id`          | Destination branch                                                                           |
| `runtime_version`    | Copied from source                                                                           |
| `platform`           | Copied from source                                                                           |
| `message`            | Override from request body, or copied from source                                            |
| `metadata_json`      | Copied from source                                                                           |
| `extra_json`         | Copied from source                                                                           |
| `group_id`           | New UUIDv7 (shared across all updates in this republish)                                     |
| `is_rollback`        | `0`                                                                                          |
| `rollout_percentage` | `rolloutPercentage` from the request, or `100`                                               |
| `manifest_body`      | From the signed replacement, or `NULL`                                                       |
| `signature`          | From the signed replacement, or `NULL`                                                       |
| `certificate_chain`  | From the signed replacement, or `NULL`                                                       |
| `created_at`         | The signed manifest's `createdAt`, or the server clock (at least 1 ms after the live update) |

`update_assets` rows are copied verbatim — same `asset_key`, `asset_hash`, `is_launch` — pointing to the new `update_id`. No new rows in the `assets` table; no new R2 objects.

## Code Signing Implications

Signatures are never copied from the source update. An unsigned source is republished as it is; a signed one needs a replacement manifest that the publisher signed for the new update (see [Code Signing Guard](#code-signing-guard)). The server signs nothing itself.

## Cache Impact

After republish, the destination branch/channel has new updates that must be visible immediately.

| Action                        | Trigger                                              |
| ----------------------------- | ---------------------------------------------------- |
| Cache Purge API (global)      | Purge manifest cache for destination branch/channels |
| KV.delete (if channel target) | Invalidate channel mapping if channel was resolved   |

Purge is dispatched via `ctx.waitUntil` (fire-and-forget), following the same pattern as the publish endpoint (spec 10).

## Edge Cases

| Case                                                                                                 | Behavior                                                                                                                         |
| ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Republish to **same branch**                                                                         | Equivalent to within-branch republish (spec 09). Creates a new update row.                                                       |
| Source is a **rollback directive**                                                                   | Return `400`. Rollback directives are branch-specific and cannot be promoted.                                                    |
| Source is **signed** and has no entry in `signedUpdates`                                             | Return `400` with the ids of those source updates.                                                                               |
| Source is an **embedded baseline**                                                                   | Return `400`. It lists only its launch bundle, so a copy would miss images and fonts.                                            |
| Source group spans **several branches**, or has several updates for one platform and runtime version | Return `400`. Republish its updates one at a time.                                                                               |
| Source update **not found**                                                                          | Return `404`.                                                                                                                    |
| Source group **empty** (no updates)                                                                  | Return `404`.                                                                                                                    |
| Destination branch **does not exist** (`destinationBranchId`)                                        | Return `404`. No auto-creation — branch IDs reference specific existing resources.                                               |
| Destination channel **does not exist** (`destinationChannel`)                                        | Return `404`. No auto-creation — republish targets existing infrastructure.                                                      |
| Destination channel has **active rollout**                                                           | Republish targets the channel's `branch_id` (default branch), not the rollout branch. The rollout configuration is not modified. |
| **Duplicate republish** (same source, same destination)                                              | Allowed. Creates another new update row. Idempotency is the caller's responsibility.                                             |
| Source and destination on **different projects**                                                     | Not supported. Both must belong to the same project. Return `400` if mismatched, `404` for a branch of another organization.     |

## Group Republish

When `sourceGroupId` is provided, the server republishes all updates in the group as an atomic operation:

```mermaid
flowchart LR
    Group["Source group<br/>(ios + android)"] --> FetchAll["Fetch all updates<br/>with group_id"]
    FetchAll --> NewGroup["Generate new group_id"]
    NewGroup --> RepubIOS["Create ios update<br/>on destination branch"]
    NewGroup --> RepubAndroid["Create android update<br/>on destination branch"]
    RepubIOS --> Done["Return both updates"]
    RepubAndroid --> Done
```

All updates in the group are republished to the **same destination branch** with a **shared new group_id**. This preserves the iOS + Android pairing on the destination.

If any update in the source group is a rollback directive, the entire operation is rejected with `400`.
