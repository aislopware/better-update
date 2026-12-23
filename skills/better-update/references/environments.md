# Environment variables

The `env` command manages **server-side, project** environment variables. They are E2E-encrypted,
versioned, scoped to an environment, and injected into `expo export` at publish time — so values like
API keys live on the server, not in the repo. This is **not** local `.env` management; the values are
stored on better-update and `update publish` fetches them.

Why server-side: secrets stay out of git; different environments (`production`, `staging`,
`development`) get different values without branch-specific configs; new developers don't need a
`.env` handed to them out-of-band.

Values can be created/edited from the **web** too (on the vault origin), not just the CLI — once
the user has set up env-vault access (account key + passkey + an admin grant; see
`references/credentials.md`) **and** holds a role that can write env vars. The main dashboard origin
stays read-only metadata; value editing happens on the vault origin.

## Visibility: `plaintext` or `sensitive` (there is no "secret")

Every var has one of **two** visibilities. There is no `secret` tier — passing `--visibility secret`
is rejected.

| Visibility  | Read by web console? | Read by CLI?                                                    | Use for                            |
| ----------- | -------------------- | --------------------------------------------------------------- | ---------------------------------- |
| `plaintext` | yes                  | yes                                                             | non-sensitive config (URLs, flags) |
| `sensitive` | owners + admins only | yes (masked `******` on `env get` unless `--include-sensitive`) | API keys, tokens                   |

Both visibilities are returned by `env export` / `env pull` (they decrypt locally). Visibility gates
_who on your team_ can read the value — it does **not** harden the value against device extraction.
Anything that reaches a JS bundle is extractable; for true secrets use a backend.

## Set / update / get

```bash
better-update env set API_URL=https://api.example.com
better-update env set STRIPE_KEY=sk_live_xxx --visibility sensitive
better-update env set FEATURE_FLAG=true --environment development,production     # CSV: multiple environments
better-update env set STRIPE_KEY=sk_live_xxx --label "Stripe secret key" --description "Live key from the Stripe dashboard"
better-update env update STRIPE_KEY --environment staging --visibility sensitive --value sk_test_xxx
better-update env update STRIPE_KEY --description "Rotated quarterly — see 1Password"   # docs only, no vault needed
better-update env get STRIPE_KEY --environment staging --include-sensitive        # positional is the KEY
```

- `env set <KEY=VALUE>` upserts (creates if missing, updates if it exists). `--environment` defaults
  to `production` and accepts a comma-separated list; `--visibility` is `plaintext` (default) or
  `sensitive`.
- `env update <key>` changes value, visibility, and/or documentation for one environment (fails if you
  pass none).
- `env get <key>` shows the effective (project-over-global) decrypted value, plus the variable's label
  and description when set. **The positional is the KEY name, not an ID.** Sensitive values are masked
  as `******` unless `--include-sensitive`.

### Documentation: `--label` / `--description`

A variable can carry a human-readable **label** and **description** so non-technical teammates know what
it is for before updating its value. This documentation is **non-secret** and **shared per variable**
(scope + key), i.e. the same across every environment — it describes the variable, not any one value.

- Set it on `env set`/`env update` with `--label` / `--description`; pass `--label ""` (empty) to clear a
  field. Editing documentation needs **no vault access and no passkey step-up** (it is not a secret), so
  it also works, and is editable, from the web portal even while the env vault is locked (row menu →
  "Edit details").
- `env list` shows the Label column; `env get` prints Label + Description when present.

## List / delete

```bash
better-update env list [--environments <csv>] [--scope <all|project|global>] [--search <substr>]
better-update env delete API_URL                       # NO --environment ⇒ deletes the key in EVERY environment
better-update env delete API_URL --environment staging # only that environment
```

`env list` shows Key, Label, Environment, Scope, Visibility, Revisions. `--environments` (note the plural) is
a comma-separated filter and defaults to all environments. `--scope` filters project- vs global-scoped
vars; `--search` filters by key substring.

## History / rollback

Every value change is a revision:

```bash
better-update env history STRIPE_KEY --environment staging          # Revision, Active, Vault, Created, By
better-update env rollback STRIPE_KEY --to <revision> --environment staging
```

`--to` is a revision number (from `env history`) or a revision id.

## Bulk: import / push / export / pull

```bash
better-update env import .env.production                              # KEY=VALUE lines; --visibility/--environment apply to all
better-update env import .env.staging --environment staging --visibility sensitive
better-update env push [.env.local] --environment production         # auto-classify: EXPO_PUBLIC_* → plaintext, others → sensitive
better-update env export --environment production > .env.cached       # prints KEY='value' per line (ALL values)
better-update env pull --environment staging                         # writes .env.local by DEFAULT (KEY='value'), prompts before overwrite
better-update env pull --environment staging --stdout                # prints `export KEY='value'` for shell sourcing
```

- `env import` applies one `--visibility` (default `plaintext`) to every imported line; bump
  individual sensitive ones afterward with `env update … --visibility sensitive`.
- `env push` is the smarter bulk path: it auto-classifies `EXPO_PUBLIC_*` keys as `plaintext` and
  everything else as `sensitive`. The file defaults to `.env.local`. Keys that any eas.json build
  profile defines in its `env` block are **skipped by default** (so a `pull --profile` → `push`
  round-trip can't copy eas.json config into the server store); pass `--include-profile-keys` to
  push them anyway.
- Each request of up to 300 values (keys x environments) is saved completely or not at all. A larger
  `env import`, `push` or `set` is sent in several requests; if a later one fails, the earlier ones stay
  saved, the error says how many (`--json` error `data`: `{ saved, total }`), and it is safe to run again.
- A project holds at most 5000 values, counted per environment, and so do the organization's global
  variables. A request that would go over the limit is refused; changing existing values still works.
- `env push --json` returns `{ created, updated, skipped, skippedKeys }`: `skipped` counts repeated keys,
  `skippedKeys` lists the ones an eas.json profile defines.
- `env export` prints all values to stdout. `env pull` **writes a dotenv file by default** (`.env.local`,
  overridable with `--path`, `--force` to skip the overwrite prompt). To source into a shell, use
  `--stdout`: `eval "$(better-update env pull --environment staging --stdout)"`; a passphrase prompt goes
  to stderr, so it stays visible. The quotes in the file depend on the value: read it with a dotenv parser,
  not with a pattern. A value that no dotenv quote style can hold (it mixes quotes, backslashes or carriage
  returns, or needs quotes and ends in a backslash, as `#x\` does) fails the pull with its key: use
  `--stdout` or `env exec` for it.
- `env import` and `env push` skip, and name, keys that are not uppercase letters, digits and underscores.
- An older CLI stored the escapes of a pulled file as text when the file was pushed back. A value with a
  quote, backslash, `$` or line break that went through such a round trip may be wrong: check it with
  `env get --include-sensitive` and set it again.
- `export`/`pull`/`exec` accept `--profile <name>`: the eas.json build profile's `environment`
  becomes the default scope (a profile that sets none resolves it like EAS: `store` → production,
  `developmentClient` → development, otherwise preview) and its `env` block overlays the server set (profile wins on
  collision) — the same merge `build` runs. Lets per-app config (bundle ids, endpoints) live in
  eas.json while secrets stay server-side, and gives dev/pull the exact env a build would see.

## Run a command with vars injected

```bash
better-update env exec staging -- npm run e2e        # runs the command with the env's vars injected; exits with its code
better-update env exec --profile preview -- bun run dev   # scope + overlay from the eas.json profile
```

Like a shell, `env exec` exits 127 when the command is not found, 126 when it cannot be run, and 128+n
when signal n ended it.

## What gets injected at publish time

`update publish --environment <name>` looks up vars in that environment and injects them into the
export. Inside the Expo app, `EXPO_PUBLIC_`-prefixed vars are available as `process.env.EXPO_PUBLIC_*`;
others are injected during build but only where Expo would normally expose them.

```bash
# Production
better-update env set EXPO_PUBLIC_API_URL=https://api.example.com
better-update env set STRIPE_KEY=sk_live_xxx --visibility sensitive
# Staging
better-update env set EXPO_PUBLIC_API_URL=https://staging.api.example.com --environment staging
# Publish — each picks up the right set
better-update update publish --branch production --environment production
better-update update publish --branch staging --environment staging
# Or drive scope + per-app config from the eas.json profile (its `env` block
# overlays the server vars — the same merge a native build runs):
better-update update publish --branch preview --profile preview
```

## `environments` — the org's environment definitions

Distinct from `env` (project variables), the top-level **`environments`** command manages which
environment names exist for the organization. Built-in `development`/`preview`/`production` can't be
deleted.

```bash
better-update environments list
better-update environments create qa            # lowercase letters, digits, hyphens
better-update environments rename qa --to staging-2
better-update environments delete qa
```

A var's `--environment` must name an environment that exists in this set.

`rename` is refused (409) while any variable uses the environment, because the name is sealed inside each
encrypted value. To move to a new name: create the new environment, set the variables there, change
`--environment` in CI, then delete the old one.
