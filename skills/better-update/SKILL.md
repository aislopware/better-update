---
name: better-update
description: >-
  Ship apps with the better-update CLI: OTA updates, channels, rollouts and rollbacks, local iOS/Android builds,
  desktop releases, signing credentials, env vars, store submission. Use in any project set up for better-update,
  even if unnamed.
---

# better-update

`better-update <command> --help` has the commands and flags, and `references/` a guide per topic (`references/getting-started.md` to install, log in and link a project).

You publish to a **branch**. A **channel** points at one branch, and a device's channel is fixed when its build is made. Promoting or going back is moving that pointer, with no rebuild: `channels update <id> --branch <name>`.

- Publishing, promoting, repointing, rolling out, rolling back and submitting reach real devices and stores. Do only the one the user asked for, on the branch, channel and environment they named. For a risky change, offer `--rollout-percentage`.
- An update reaches only builds with the same runtime version. A publish that matches no build succeeds and reaches nobody: check `builds compatibility-matrix` first. A native change needs a new build.
- Read `references/rollouts-and-rollbacks.md` before undoing anything. The undo verbs are not interchangeable: `update rollback` sends devices back to the bundle inside their build, and running a half-finished `update revert` again undoes the fix.
- `env delete <key>` without `--environment` deletes the key in every environment.
- `sensitive` env vars only limit who on the team can read a value; anyone can extract one from a JS bundle, so real secrets belong on a backend.
- Declare `--no-uses-encryption` only if the app really uses no non-exempt encryption.
