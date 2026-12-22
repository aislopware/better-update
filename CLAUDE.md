# better-update

A self-hosted mobile release platform on Cloudflare: server, web console and CLI. Anyone can deploy it, so the repo carries no operator's data.

- Never commit an account, zone or resource id, a hostname or contact address, or a real person, company, customer, bundle id, Apple team id or keystore alias, tests, fixtures and comments included: use `example.com`, `com.example.*`, synthetic ids. `.gitlab-ci.yml` too stays instance-free. Only `LICENSE.md` and `apps/web/src/routes/{terms,privacy}.tsx` name the operator.
- Deploy values live in untracked `.env.deploy` or CI `BU_*` variables, secrets only in `wrangler secret put`. Never generate deploy config or add a `wrangler.jsonc`.
- Never hand-edit the Kumo pass-throughs in `packages/ui/src/components/`: run `scripts/gen-kumo-passthrough.ts`.
- After editing `skills/better-update/`, bump its `version` in `.claude-plugin/marketplace.json`, or no install updates.
- Ask before adding a server layer or top-level directory in `apps/server/src/`, or relaxing a lint in many places.

Read [docs/agent-notes.md](docs/agent-notes.md) before adding a deploy value or changing server layers, UI or lint rules.
