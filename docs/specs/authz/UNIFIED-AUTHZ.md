# ADR: Unified Authorization — IAM is the single in-org gate; better-auth is authentication

Status: **Accepted & implemented** (branch `feat/iam-unify-authz`); the
single-gate DECISION still holds, but the model behind the gate is now
GitLab-style RBAC — see `GITLAB-RBAC-SPEC.md` (2026-07-03). References to the
Policy+Group engine below are historical.
Supersedes the two-plane split where org-structural ops were gated by better-auth's
org-role AC while resources were gated by the IAM Policy+Group model.

## Decision

There is **one authorization model**: the IAM Policy + Group model
([POLICY-GROUPS-SPEC.md](./POLICY-GROUPS-SPEC.md)), enforced by the single gate
`assertAccess(resource, action, target?)` (`apps/server/src/auth/policy.ts`) with
deny-wins + default-deny, an exact-equality `owner` root bypass, and a superadmin
bypass.

**better-auth is demoted to authentication + identity, NOT authorization.** It keeps:

- Authentication: sessions, OAuth (GitHub/Google), email+password, the `bearer`
  transport, and the `oneTimeToken` browser→CLI handoff.
- Identity & credential STORAGE: the `user` / `session` / `account` / `organization` /
  `member` / `invitation` / `apikey` tables (snake_case column contracts in `auth.ts`).
- **API-key verification** (`verifyApiKey`) — fully decoupled from issuance; it hashes
  the presented key and looks it up. Self-minted rows verify identically.
- `getSession` / `getActiveMember` — the canonical session→member resolver that IAM's
  middleware builds `CurrentActor` on.
- Two intentional authorization exceptions (below).

The IAM `CurrentActor` is a **pure derivation** of better-auth identity:
`auth/middleware.ts` resolves the session/member/api-key, then layers
`policy_attachment`-derived statements on top. The only role string the gate reads is
the exact value `"owner"` (root bypass, `auth/owner.ts`); admin/developer/viewer are
**policy attachments**, never roles.

## What is IAM-gated (every in-org mutation)

| Surface                                                                                                                                          | Endpoint                           | Gate token                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------- | ------------------------------------ |
| Projects / channels / branches / updates / builds / submissions / env-vars / devices / webhooks / vault / credentials / analytics / fingerprints | ManagementApi                      | object-scoped `assertAccess(...)`    |
| Policies / groups / attachments                                                                                                                  | ManagementApi                      | `policy:*` / `group:*`               |
| **API-key mint / revoke / list**                                                                                                                 | `POST/GET/DELETE /api/api-keys`    | `apiKey:create/delete/read`          |
| **Invitation create / cancel / list**                                                                                                            | `POST/GET/DELETE /api/invitations` | `invitation:create/cancel/read`      |
| **Member remove**                                                                                                                                | `DELETE /api/members/:id`          | `member:delete` (+ last-owner guard) |
| **Org settings update**                                                                                                                          | `PATCH /api/organization`          | `organization:update`                |

All are **additive** migrations: the new IAM endpoints write the same rows better-auth
reads. The better-auth routes they replace are disabled (see
[Disabled better-auth routes](#disabled-better-auth-routes)).

## Intentional better-auth exceptions (NOT IAM-gated)

1. **Org CREATE** — a _pre-org_ platform gate (`allowUserToCreateOrganization` +
   superadmin approval). IAM structurally cannot evaluate it: there is no actor /
   active-org / `effectiveStatements` context before the org exists.
2. **Org DELETE** — stays the plugin's own `organization/delete` route, owner-only by its
   access control. The plugin deletes only the member, invitation and organization rows, so
   `auth/organization-deletion.ts` does the real work in its before-hook: it needs a browser
   sign-in from the last 24 hours (a CLI login is refused), removes the organization's
   projects, credentials, vaults, robots and audit log in one transaction, and afterwards
   deletes the stored files. If the transaction fails, nothing is changed.
3. **Invitation accept / reject** — gated by the _invited user's own session_, not a
   role; no IAM change needed. They consume the member-only invitations we write.
4. **Member directory reads** (`authClient.organization.listMembers`) — stays
   membership-gated (better-auth), NOT `member:read`-gated: **any org member sees
   the directory** (names, emails, org role, join date) — the GitHub-organization
   model, deliberate (ROLES-CAPABILITIES-SPEC §8c). IAM-enriched data
   (attachments, access summaries, robot accounts, invitations) stays behind
   `policy:read` / `robotAccount:read` / `invitation:read` on our own endpoints.

These are documented inline in `auth.ts` (org plugin comment) and `auth/permissions.ts`
(the RESERVED note), so the reserved `organization`/`member` tokens are not mistaken for
fully enforced.

## The membership collapse

`member.role` is reduced to **`owner | member`**. admin/developer/viewer are
**managed-policy presets** (`managed:admin` etc.) attached per-member or via groups —
never roles. The Members page dropped the role-change UI; per-member "Manage policies" +
"Remove" are gated by three server-computed capabilities on `/api/me`
(`canInviteMembers` = `invitation:create`, `canRemoveMembers` = `member:delete`,
`canManagePolicies` = `policy:update`), each mirroring its endpoint's exact gate token.

## Disabled better-auth routes

These organization routes of better-auth would skip our own checks (last owner, vault access,
audit log), so `disabledPaths` in `auth.ts` turns them off and they answer `404`:

`invite-member`, `cancel-invitation`, `update-member-role`, `remove-member`, `leave`, `update`,
`list-invitations`, `get-full-organization`.

Our endpoints under `/api/invitations`, `/api/members` and `/api/organization` replace them. A
member leaves with `DELETE /api/members/:id` on their own membership. What stays enabled is create,
delete, set-active, the lists, and what the invited person does with an invitation.

better-auth runs these in separate statements, so our hooks (`auth/org-lifecycle.ts`,
`auth/organization-deletion.ts`) keep a request that failed part of the way repeatable:

- **create**: `production` is protected before the owner's member row exists. If that fails, the
  organization is deleted again, which frees its slug.
- **accept invitation**: a grant only adds or raises a project role. If the grants fail, the invitation
  opens again; accepting it as a member applies them and closes it (the answer is still `409`).
- **delete**: the before-hook deletes all rows in one batch and starts the storage purge itself.

Two failures have no hook and stay: when better-auth cannot insert the owner, or loses the answer to its
insert of the organization, an organization without members keeps its slug (find them with
`SELECT id, slug FROM organization WHERE id NOT IN (SELECT organization_id FROM member)`); when it loses
the answer to closing an invitation, the invitation is spent and an admin has to invite again.

## Key invariants (do not regress)

- `roleIsOwner` is **exact** `=== "owner"` (anti-escalation; pinned by a colocated test).
- Invitations are **member-only** at the contract (`InvitableRole = Schema.Literal("member")`);
  owner/admin are rejected at decode.
- `member:delete` has a **last-owner guard** (`MemberRepo.releaseOwner`, one
  conditional statement → Conflict). Never read a count first: two owners can leave at once.
- Self-minted api-keys hash exactly as better-auth's `defaultKeyHasher`
  (`base64url(SHA-256(plaintext))` unpadded) — pinned by a mint→`verifyApiKey` test.
- A project role is only stored for a principal that is a member at that moment, and goes in the same
  batch as the member row.
- `logAudit` runs after the change it records and never fails the request: an entry that cannot be
  stored is logged in full ("Audit entry not stored"). Handing out a secret uses `logSecretAccess`,
  which does fail, before the secret leaves.
- Org-structural IAM endpoints target the **active org only** (no cross-org id params).
