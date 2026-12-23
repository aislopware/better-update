# 21. Authentication & Authorization

Better Auth integration for multi-organization authentication, role-based access control, and API key management — modeled after the EAS dashboard access model.

---

## 1. Overview

The current system uses a single shared API key (Worker secret) for all management API access. This spec replaces that with:

- **Session-based auth** for the dashboard (email/password + OAuth)
- **Organization-scoped API keys** for CLI/CI (replacing the global API key)
- **Role-based access control** at the organization level
- **Organization → Project ownership** (projects belong to orgs, not individual users)

```mermaid
graph TB
    subgraph Auth["Better Auth (Worker)"]
        BA["Better Auth Handler<br/>/api/auth/*"]
        D1A[(D1 — auth tables)]
        KVS[(KV — session cache)]
        BA --> D1A
        BA --> KVS
    end

    subgraph API["Management API"]
        MW["Auth Middleware"]
        Handlers["API Handlers"]
        MW --> Handlers
    end

    Dashboard -->|"Cookie session"| BA
    Dashboard -->|"Cookie session"| MW
    CLI -->|"API key header"| MW
    CI -->|"API key header"| MW
```

Protocol endpoints (`/manifest/:projectId`, `/assets/*`) remain **unauthenticated** — no change from current behavior.

---

## 2. Organization Model

### Hierarchy

```mermaid
erDiagram
    users ||--o{ members : "belongs to orgs via"
    organizations ||--o{ members : has
    organizations ||--o{ projects : owns
    organizations ||--o{ invitations : has
    organizations ||--o{ api_keys : has
    projects ||--o{ branches : has
    projects ||--o{ channels : has

    users {
        TEXT id PK "UUIDv7"
        TEXT name
        TEXT email UK
        TEXT email_verified_at
        TEXT image "nullable, avatar URL"
        TEXT created_at
        TEXT updated_at
    }

    organizations {
        TEXT id PK "UUIDv7"
        TEXT name
        TEXT slug UK
        TEXT logo "nullable"
        TEXT metadata_json "nullable"
        TEXT created_at
        TEXT updated_at
    }

    members {
        TEXT id PK "UUIDv7"
        TEXT organization_id FK
        TEXT user_id FK
        TEXT role "owner | admin | developer | viewer"
        TEXT created_at
    }

    invitations {
        TEXT id PK "UUIDv7"
        TEXT organization_id FK
        TEXT inviter_id FK "user who sent"
        TEXT email
        TEXT role "role to assign on accept"
        TEXT status "pending | accepted | rejected | cancelled"
        TEXT expires_at
        TEXT created_at
    }

    projects {
        TEXT id PK "UUIDv7"
        TEXT organization_id FK "NEW — replaces unscoped projects"
        TEXT name
        TEXT scope_key UK
        TEXT created_at
    }
```

### Key Change: Projects Belong to Organizations

The existing `projects` table gains an `organization_id` foreign key. All projects must belong to exactly one organization.

Migration: `ALTER TABLE projects ADD COLUMN organization_id TEXT REFERENCES organizations(id);`

After creating the first organization, backfill existing projects and add `NOT NULL` constraint.

---

## 3. Roles & Permissions

Four roles, modeled after EAS:

| Role          | Projects | Branches/Channels | Publish | Rollback/Rollout | Members | Org Settings |
| ------------- | -------- | ----------------- | ------- | ---------------- | ------- | ------------ |
| **Owner**     | CRUD     | CRUD              | Yes     | Yes              | CRUD    | Yes          |
| **Admin**     | CRUD     | CRUD              | Yes     | Yes              | CRU\*   | Read         |
| **Developer** | Create   | CRUD              | Yes     | Yes              | Read    | No           |
| **Viewer**    | Read     | Read              | No      | No               | Read    | No           |

\* Admins can invite/remove members up to Admin role. Cannot grant Owner.

### Permission Map (Better Auth format)

```typescript
const permissions = {
  owner: {
    organization: ["read", "update", "delete"],
    member: ["read", "create", "update", "delete"],
    invitation: ["read", "create", "cancel"],
    project: ["read", "create", "update", "delete"],
    channel: ["read", "create", "update", "delete"],
    branch: ["read", "create", "update", "delete"],
    update: ["read", "create", "delete"],
    rollout: ["read", "create", "update", "delete"],
    apiKey: ["read", "create", "delete"],
  },
  admin: {
    organization: ["read"],
    member: ["read", "create", "update", "delete"],
    invitation: ["read", "create", "cancel"],
    project: ["read", "create", "update", "delete"],
    channel: ["read", "create", "update", "delete"],
    branch: ["read", "create", "update", "delete"],
    update: ["read", "create", "delete"],
    rollout: ["read", "create", "update", "delete"],
    apiKey: ["read", "create", "delete"],
  },
  developer: {
    project: ["read", "create"],
    channel: ["read", "create", "update", "delete"],
    branch: ["read", "create", "update", "delete"],
    update: ["read", "create", "delete"],
    rollout: ["read", "create", "update", "delete"],
    apiKey: ["read"],
  },
  viewer: {
    organization: ["read"],
    member: ["read"],
    project: ["read"],
    channel: ["read"],
    branch: ["read"],
    update: ["read"],
    rollout: ["read"],
  },
} as const;
```

### No Per-Project Access Control

Like EAS, roles are organization-wide. A Developer in an org has Developer access to **all** projects in that org. Per-project restrictions are out of scope — use separate organizations for project-level isolation.

---

## 4. Authentication Methods

### 4.1 Session Auth (Dashboard)

Better Auth handles the full auth flow. The Worker mounts Better Auth at `/api/auth/*`.

```typescript
import { apiKey } from "@better-auth/api-key";
import { betterAuth } from "better-auth";
import { organization } from "better-auth/plugins";

type Env = {
  DB: D1Database;
  SESSION_KV: KVNamespace;
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
};

export function createAuth(env: Env) {
  return betterAuth({
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    database: {
      db: new Kysely({ dialect: new D1Dialect({ database: env.DB }) }),
      type: "sqlite",
    },

    emailAndPassword: { enabled: true },
    // Each provider is feature-gated: included only when both its client ID
    // and secret are present, so an unconfigured provider stays disabled.
    socialProviders: {
      github: {
        clientId: env.GITHUB_CLIENT_ID,
        clientSecret: env.GITHUB_CLIENT_SECRET,
      },
      google: {
        clientId: env.GOOGLE_CLIENT_ID,
        clientSecret: env.GOOGLE_CLIENT_SECRET,
      },
    },

    session: {
      expiresIn: 60 * 60 * 24 * 7, // 7 days
      updateAge: 60 * 60 * 24, // refresh daily
      cookieCache: {
        enabled: true,
        maxAge: 300, // 5 min cookie cache
        strategy: "compact",
      },
    },

    secondaryStorage: {
      get: (key) => env.SESSION_KV.get(key),
      set: (key, value, ttl) => env.SESSION_KV.put(key, value, { expirationTtl: ttl }),
      delete: (key) => env.SESSION_KV.delete(key),
    },

    plugins: [
      organization({
        allowUserToCreateOrganization: true,
        organizationLimit: 5,
        membershipLimit: 99, // the member list binds one parameter per member plus its LIMIT, and D1 takes 100
        creatorRole: "owner",
      }),
      apiKey([
        {
          configId: "org-secret",
          defaultPrefix: "bu_",
          references: "organization",
          enableMetadata: true,
          keyExpiration: {
            defaultExpiresIn: null, // no default expiry
            minExpiresIn: 86_400, // min 1 day
          },
          rateLimit: {
            enabled: true,
            timeWindow: 60_000, // 1 min window
            maxRequests: 120,
          },
        },
      ]),
    ],

    advanced: {
      database: { disableTransactions: true }, // D1 limitation
      useSecureCookies: true,
      backgroundTasks: {
        handler: (promise) => globalThis.waitUntilPromises?.push(promise),
      },
    },
  });
}
```

### 4.2 API Key Auth (CLI/CI)

Organization-scoped API keys replace the current global Worker secret. Keys are created via the dashboard or management API, scoped to an organization with specific permissions.

**Header:** `Authorization: Bearer bu_...`

**Creation flow:**

```mermaid
sequenceDiagram
    participant U as User (Dashboard)
    participant W as Worker
    participant BA as Better Auth
    participant D1

    U->>W: POST /api/auth/api-key/create<br/>{ name, permissions, expiresIn }
    W->>BA: Validate session + org membership
    BA->>D1: INSERT api_key (hashed)
    D1-->>BA: OK
    BA-->>W: { key: "bu_..." } (raw, shown once)
    W-->>U: Display key (copy prompt)
```

**Verification flow (on every management API request):**

```mermaid
flowchart LR
    Req["Request with<br/>Authorization: Bearer bu_..."] --> Hash["SHA-256 hash key"]
    Hash --> Lookup["DB lookup by hash"]
    Lookup -->|Found| Check["Check: enabled,<br/>not expired,<br/>permissions,<br/>rate limit"]
    Lookup -->|Not found| R401["401 Unauthorized"]
    Check -->|Pass| Org["Load organization<br/>from referenceId"]
    Check -->|Fail| R403["403 Forbidden"]
    Org --> Ctx["Set ctx.organizationId<br/>+ ctx.permissions"]
```

### 4.3 Auth Middleware

A unified middleware resolves the caller identity from a session cookie, a CLI session or a robot token, then enforces organization membership and permissions.

- **The CLI has its own session.** `better-update login` opens the browser, which asks `/api/auth/one-time-token/generate` for a token that lives 3 minutes; the CLI exchanges it at `/api/auth/one-time-token/verify` for a new session that carries a server-side CLI mark. The browser sign-in must be from the last 24 hours, and an impersonated or CLI session cannot start another one. Signing out in the browser, or switching organization there, does not touch the CLI session, and the other way round.
- **One resolver.** Cookie and bearer sessions go through the same code. Better Auth validates the session, and one D1 query then reads the user's approval, superadmin flag and membership. Project roles take a second query, only for a plain member.
- **A bearer must be a CLI session or a robot token.** The token of a browser session sent as a bearer is a `401`, although Better Auth itself would accept it.
- **`401` means the credential was refused.** A failure to read KV or D1 is a `500`, so an outage does not tell clients to sign in again. With a valid session, a missing approval, no active organization and no membership are each a `403`.

```mermaid
flowchart TD
    Req[Request] --> HasCookie{"Has session cookie?"}
    HasCookie -->|Yes| Session["getSession()"]
    HasCookie -->|No| HasKey{"Has Authorization<br/>Bearer header?"}
    HasKey -->|Yes| Verify["verifyApiKey()"]
    HasKey -->|No| R401["401 Unauthorized"]

    Session -->|Valid| LoadOrg["Resolve active org<br/>from session"]
    Session -->|Invalid| R401
    Verify -->|Valid| LoadOrgKey["Resolve org<br/>from key.referenceId"]
    Verify -->|Invalid| R401

    LoadOrg --> CheckPerm{"Has required<br/>permission?"}
    LoadOrgKey --> CheckPerm
    CheckPerm -->|Yes| Handler["Route Handler"]
    CheckPerm -->|No| R403["403 Forbidden"]
```

**Organization resolution for management API:**

| Auth method | Organization resolution                                             |
| ----------- | ------------------------------------------------------------------- |
| Session     | Active organization from session (set via `organization.setActive`) |
| API key     | `referenceId` on the API key record (always an organization ID)     |

All management API endpoints require an organization context. Requests without one return `400 Bad Request`.

---

## 4.4 Superadmin Approval Gate (dev phase)

While the app is in development it must not be publicly usable. New users default to **not approved** and a **superadmin** must verify them before they can use any feature.

- **`approved` (user column)** — Better Auth `additionalFields`, `defaultValue: false`, `input: false`. New sign-ups are unapproved; the column is never client-settable.
- **Superadmin** — the Better Auth `admin` plugin adds a global `role` (`admin` | `user`). `role = "admin"` marks a superadmin (distinct from per-org membership roles). Bootstrapped on first sign-up for any email in `SUPERADMIN_EMAILS` (comma-separated `wrangler.jsonc` var, rendered from `BU_SUPERADMIN_EMAILS`; empty by default).
- **Gate location** — `resolveSession` reads `approved`/`role` **straight from D1** (not the compact cookie cache, which may omit custom fields) right after `getSession`, before the active-org check. An unapproved, non-superadmin session → `403 Forbidden` ("Account pending superadmin approval"). Applies to both transports (browser cookie + CLI session bearer); API keys are minted by already-approved users.
- **Organization routes** — Better Auth's own `/organization/*` routes do not pass through the HttpApi middleware, so a plugin (`auth/approval-gate.ts`) gates them. An unapproved user may only accept, reject, read and list invitations, and list and select organizations; `organization.allowUserToCreateOrganization` checks approval for creation. Every other route, new ones included, answers `403`.
- **Member list** — `/organization/list-members` returns at most 99 members, whatever `limit` asks for, oldest membership first (`auth/member-list-limit.ts`). `sortBy`, `filterField` and a `limit` or `offset` that is not a whole number answer 400 (`auth/input-checks.ts`). `total` counts all of them; a client reads on with `offset`.
- **Test mode** — email/password sign-ups (only enabled when `TEST_MODE=true`) are auto-approved so the e2e/integration suites run as approved users. Real (OAuth) sign-ups stay gated.
- **`isSuperadmin`** is surfaced on `AuthContext`; `assertSuperadmin` gates the `/api/admin/*` group (`listUsers`, `approveUser`, `revokeUser`). The dashboard `/admin` page lets a superadmin approve/revoke users; unapproved users are held at `/pending-approval`.

---

## 5. API Key Permissions for Management Endpoints

Each management API endpoint maps to a required permission. The middleware checks the API key's stored permissions against the required permission before allowing the request.

| Endpoint                               | Required Permission |
| -------------------------------------- | ------------------- |
| `POST /api/projects`                   | `project:create`    |
| `GET /api/projects`                    | `project:read`      |
| `POST /api/branches`                   | `branch:create`     |
| `GET /api/branches`                    | `branch:read`       |
| `PATCH /api/branches/:id`              | `branch:update`     |
| `POST /api/channels`                   | `channel:create`    |
| `PATCH /api/channels/:id`              | `channel:update`    |
| `GET /api/channels`                    | `channel:read`      |
| `POST /api/channels/:id/pause`         | `channel:update`    |
| `POST /api/channels/:id/resume`        | `channel:update`    |
| `POST /api/assets/upload`              | `update:create`     |
| `POST /api/updates`                    | `update:create`     |
| `GET /api/updates`                     | `update:read`       |
| `DELETE /api/updates/:groupId`         | `update:delete`     |
| `POST /api/updates/republish`          | `update:create`     |
| `POST /api/channels/:id/rollout`       | `rollout:create`    |
| `PATCH /api/channels/:id/rollout`      | `rollout:update`    |
| `DELETE /api/channels/:id/rollout`     | `rollout:delete`    |
| `PATCH /api/updates/:id/rollout`       | `rollout:update`    |
| `POST /api/updates/:id/revert-rollout` | `rollout:update`    |
| `DELETE /api/updates/:id/rollout`      | `rollout:delete`    |
| `GET /api/analytics/adoption`          | `project:read`      |
| `GET /api/analytics/updates`           | `project:read`      |
| `GET /api/analytics/channels`          | `project:read`      |
| `GET /api/analytics/platforms`         | `project:read`      |

The middleware also enforces **project ownership** — the requested project must belong to the caller's organization. This prevents cross-org access even if permissions are satisfied.

---

## 6. Cloudflare Integration

### D1 Considerations

| Concern                            | Solution                                                                                                             |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| No interactive transactions        | `disableTransactions: true` in Better Auth config                                                                    |
| D1 binding only in request context | Factory function `createAuth(env)` — lazy singleton per isolate                                                      |
| Schema migration                   | Programmatic via `getMigrations(auth.options).runMigrations()` on first deploy, or export SQL and apply via Wrangler |
| `nodejs_compat` required           | Better Auth uses `AsyncLocalStorage` — add `compatibility_flags = ["nodejs_compat"]` in `wrangler.toml`              |

### KV for Session Storage

Sessions are stored only in KV, via `secondaryStorage`, not in D1.

| KV Key            | Value               | TTL                          |
| ----------------- | ------------------- | ---------------------------- |
| `session:{token}` | JSON session object | `session.expiresIn` (7 days) |

### Cookie Cache

With `cookieCache.strategy: "compact"`, the session is cached in a signed cookie for 5 minutes. During this window a browser request needs no KV read for its session. A CLI session arrives as a bearer without that cookie, so each of its requests reads KV. Approval and membership are read from D1 on every request, whatever the transport.

So a browser session that was ended elsewhere can act for up to 5 more minutes. Requests that would leave access behind after the session is gone do not trust the cookie and read KV again: creating or rotating a robot, inviting, changing the role of a member, a project member or a robot (all projects included), approving an account, minting a CLI session, unlocking the vault in the browser and deleting an organization. They refuse an ended session: the CLI login at its exchange with `400`, the others with `403`. KV itself can show a deleted session for up to a minute at another location.

### Wrangler Bindings

New bindings required:

```toml
compatibility_flags = ["nodejs_compat"]

[[kv_namespaces]]
binding = "SESSION_KV"
id = "<kv-namespace-id>"

[vars]
BETTER_AUTH_URL = "https://api.updates.example.com"

# Secrets (via `wrangler secret put`):
# BETTER_AUTH_SECRET
# GITHUB_CLIENT_ID
# GITHUB_CLIENT_SECRET
# GOOGLE_CLIENT_ID
# GOOGLE_CLIENT_SECRET
```

---

## 7. Auth Endpoints

Better Auth mounts at `/api/auth/*`. Key endpoints:

### Session Auth

| Method | Path                       | Purpose                      |
| ------ | -------------------------- | ---------------------------- |
| POST   | `/api/auth/sign-up/email`  | Register with email/password |
| POST   | `/api/auth/sign-in/email`  | Login with email/password    |
| POST   | `/api/auth/sign-in/social` | OAuth login (GitHub)         |
| GET    | `/api/auth/session`        | Get current session          |
| POST   | `/api/auth/sign-out`       | Logout                       |
| GET    | `/api/auth/ok`             | Health check                 |

### Organization Management

| Method | Path                                       | Purpose                    |
| ------ | ------------------------------------------ | -------------------------- |
| POST   | `/api/auth/organization/create`            | Create organization        |
| POST   | `/api/auth/organization/set-active`        | Set active org for session |
| GET    | `/api/auth/organization/list`              | List user's organizations  |
| POST   | `/api/auth/organization/accept-invitation` | Accept invitation          |
| GET    | `/api/auth/organization/has-permission`    | Check caller permission    |

The plugin's own routes to invite, update or remove a member, to edit the organization and to read it
whole answer `404`. `/api/invitations`, `/api/members` and `/api/organization` replace them (see
[Disabled better-auth routes](../authz/UNIFIED-AUTHZ.md#disabled-better-auth-routes)).

There are no API key routes: robot accounts took the place of API keys.

---

## 8. Data Model Changes

### New Tables (managed by Better Auth)

Better Auth auto-creates these tables via migration:

| Table           | Purpose                                 | Managed By          |
| --------------- | --------------------------------------- | ------------------- |
| `users`         | User accounts                           | Better Auth core    |
| `sessions`      | Session records (backup, primary in KV) | Better Auth core    |
| `accounts`      | OAuth provider links                    | Better Auth core    |
| `verifications` | Email verification tokens               | Better Auth core    |
| `organizations` | Organizations                           | Organization plugin |
| `members`       | Org membership + role                   | Organization plugin |
| `invitations`   | Pending invitations                     | Organization plugin |
| `api_keys`      | Hashed API keys with permissions        | API key plugin      |

### Modified Tables

| Table      | Change                                                                                                       | Migration                                               |
| ---------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------- |
| `projects` | Add `organization_id TEXT REFERENCES organizations(id)`                                                      | `ALTER TABLE projects ADD COLUMN organization_id TEXT;` |
| `user`     | Add `approved` (gate) + `role`/`banned`/`ban_reason`/`ban_expires` (admin plugin); `session.impersonated_by` | `0053_user_approval_and_admin.sql`                      |

### New Index

| Index              | Columns           | Purpose                       |
| ------------------ | ----------------- | ----------------------------- |
| `idx_projects_org` | `organization_id` | List projects by organization |

---

## 9. Migration Strategy

### Phase 1: Add Better Auth (non-breaking)

1. Add Better Auth dependencies and configure with D1 + KV
2. Run schema migration (creates auth tables)
3. Mount `/api/auth/*` endpoints on the Worker
4. Existing API key auth (`Authorization: Bearer <secret>`) continues working unchanged

### Phase 2: Organization + API Key Support

1. Add `organization_id` column to `projects` (nullable initially)
2. Create the first organization via seed script or admin API
3. Backfill existing projects with the organization ID
4. Add `NOT NULL` constraint to `organization_id`
5. Enable org-scoped API key creation via dashboard

### Phase 3: Auth Middleware Replacement

1. Deploy unified auth middleware (session + API key)
2. Management API checks organization context on all requests
3. Deprecate the global Worker secret
4. Remove the old `Authorization: Bearer <secret>` code path

### Phase 4: Dashboard Auth

1. Dashboard sign-up/sign-in pages
2. Organization switcher
3. Member management UI
4. API key management UI (create, list, revoke)

---

## 10. Security

### Rate Limiting

| Paths under `/api/auth`                                       | Window | Max requests per client address and path |
| ------------------------------------------------------------- | ------ | ---------------------------------------- |
| `/sign-in/*`, `/sign-up/*`, `/one-time-token/*`, `/passkey/*` | 10s    | 20                                       |
| Everything else                                               | 10s    | 100                                      |

Two Workers rate-limit bindings count the requests. They count per Cloudflare location and
approximately, so this slows a guessing attack down but is not an exact quota. When a binding is
missing or fails, the request goes through and the Worker logs a warning.

Only `/api/auth/*` is limited. The management API, robot tokens, manifests and downloads are not: use
Cloudflare WAF rules in front of the Worker for those.

### API Key Security

- Keys are stored as **SHA-256 hashes** — the raw key is never persisted
- Only the first 6 characters are stored (`start` field) for UI identification
- Raw key is returned **once** on creation — cannot be retrieved again
- Expired keys are automatically purged on access
- Keys with exhausted `remaining` quota are auto-deleted (unless refill is configured)

### Session Security

- Cookies: `Secure`, `HttpOnly`, `SameSite=Lax`, `__Secure-` prefix
- Session cached in signed cookie (compact strategy) for 5 min — reduces KV reads of browser requests
- Signing out ends only that session
- Session refresh every 24 hours — extends expiry on active use
- `trustedOrigins` configured for dashboard domain only

### CSRF

Better Auth's built-in CSRF protection (origin header validation + Fetch Metadata) is enabled by default. No additional CSRF tokens needed.

### Organization Ownership Enforcement

Every management API request verifies that the target resource (project, channel, branch, update) belongs to the caller's organization. This is a DB-level check — not just permission-based:

```mermaid
flowchart LR
    Req["PATCH /api/channels/:id"] --> Auth["Resolve org from<br/>session or API key"]
    Auth --> Load["Load channel<br/>+ its project"]
    Load --> Check{"project.organization_id<br/>== caller.organizationId?"}
    Check -->|Yes| Perm["Check permission<br/>(channel:update)"]
    Check -->|No| R404["404 Not Found"]
    Perm -->|Pass| Handler["Execute"]
    Perm -->|Fail| R403["403 Forbidden"]
```

Resources outside the caller's organization return `404` (not `403`) to prevent organization enumeration.
