# Rollouts and rollbacks

There are **two** independent rollout systems plus a rollback command:

| Tool               | Granularity                               | When to use                                               |
| ------------------ | ----------------------------------------- | --------------------------------------------------------- |
| `update rollout`   | One update group, % of devices            | Every risky update. Default-on safety net.                |
| `channels rollout` | A channel, traffic split between branches | Migrating a channel from one branch to another gradually. |
| `update rollback`  | A whole branch, back to a prior point     | Something is broken in production right now.              |

## Update rollout (per-update %)

When you publish, pin the new update to a fraction of devices. The server hands the new manifest to
that fraction (deterministic per device) and the previous manifest to everyone else.

```bash
# Start partial
better-update update publish --branch production --rollout-percentage 10 --message "Risky cache migration"

# Ramp
better-update update rollout set <updateId> 25
better-update update rollout set <updateId> 50
better-update update rollout complete <updateId>     # sugar for → 100%

# Drop to zero (stops the spread)
better-update update rollout revert <updateId>       # → 0% for ONE update
better-update update revert-rollout <groupId>        # → 0% for EVERY update in a group
```

Devices that haven't pulled the update never will once reverted; devices already on it stay until
their next manifest check, then get the previous one. Percentages are **per-update**, not
per-channel — two updates on the same channel each keep their own rollout state. The most recent
update with non-zero rollout wins for selected devices; older updates stay served to the rest.

## Channel rollout (branch-level traffic split)

The migration tool — move an entire channel from one branch to another over time instead of a hard
cutover.

```bash
better-update channels rollout create <channelId> --branch release-2026-05 --percentage 10
#   add --runtime-version <version> to create to constrain the rollout to a single runtime version
better-update channels rollout update <channelId> --percentage 50
better-update channels rollout complete <channelId>     # channel now fully on the new branch
better-update channels rollout revert <channelId>       # channel back on the old branch
```

See `channels-and-branches.md` for the bigger picture.

## Rollback (whole-branch revert)

To get production off a bad update _now_, use `rollback`. It creates a special update group that
tells `expo-updates` to revert to the **embedded bundle** (the one shipped in the native build) — no
new bundle is uploaded. On devices, the next manifest check returns a "rollback to embedded"
directive; the runtime clears its cached OTA bundle and falls back to what shipped inside the binary.

```bash
better-update update rollback --branch production --message "Revert e7f3 — login crash"
```

### Roll back only updates after a point

```bash
better-update update rollback --branch production \
  --commit-time 2026-05-06T14:00:00.000Z --message "Revert anything after 2pm"
```

Updates published _before_ `--commit-time` remain served. **`--commit-time` must be canonical
ISO 8601 with milliseconds and a trailing `Z`** (`2026-05-06T14:00:00.000Z`) — the value is
normalized to this exact form before sending, because the on-device `expo-updates` client only parses
`YYYY-MM-DDTHH:mm:ss.SSSZ`. Forms with no milliseconds or numeric timezone offsets make the device
reject the rollback.

### Platform-scoped

```bash
better-update update rollback --branch production --platform ios --message "iOS-only revert"
```

### Which runtime a rollback targets

`rollback` targets the runtime the app config resolves for each platform, which is not always the
runtime the last publish used (an unset `APP_VERSION`, a bumped `package.json`). Check the
`Runtime Version` it prints. Pass `--runtime-version <v>` to target another one. When the branch has
no update on the target runtime (an earlier rollback directive there does not count), the command
warns and lists the runtimes the branch does serve (on a terminal it asks first): a directive there
reaches no device running an update. To undo the
latest update on whatever runtime it was published for, prefer `update revert --type embedded`,
which takes the runtime from that update.

Defaults to `--platform all`. `rollback` also takes `--environment <name>` (default `production`) and
`--private-key-path <path>` to code-sign the rollback directive (mutually exclusive with the
`--*-file` options). **`update roll-back-to-embedded`** is an EAS-parity alias with the same flags.

## Three different "revert" verbs

Don't confuse them:

| Command                                                                                | Scope                                          | Effect                                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `update rollout revert <updateId>`                                                     | one update                                     | sets that update's rollout to 0%                                                                                                                                                                                                                                                                                                                              |
| `update revert-rollout <groupId>`                                                      | one group                                      | sets every update in the group to 0%                                                                                                                                                                                                                                                                                                                          |
| `update revert [--branch <name>] [--type published\|embedded] [--runtime-version <v>]` | latest update on a branch, per runtime version | undoes the newest group — `published` republishes, per platform, the update before it **on that platform's runtime**; `embedded` publishes a rollback-to-embedded directive (interactive when flags omitted). `--runtime-version` targets another runtime; on a multi-runtime branch the app config must agree with the newest group or the command refuses   |
| `update revert --group <groupId>`                                                      | one group (by id)                              | non-interactive (EAS `update:rollback [GROUP_ID]` parity): each of its updates must be the **latest** for its platform + runtime version; republishes the update before each, or publishes rollback-to-embedded directives for exactly the group's platforms and runtimes when none has one. Cannot be combined with `--branch`/`--type`/`--runtime-version`. |

### Several app versions on one branch

When builds of two runtime versions (say app 5.1.8 and 5.1.9) both follow the same branch, their
update groups interleave. `update revert --branch` reverts the newest group, each platform on its
own runtime: it republishes the update before it on that same runtime, never the other runtime's.
Because the branch carries several runtimes, it first checks that the app config (resolved like
`update publish`) names the newest group's runtime; if the config names another runtime or cannot
be read, it refuses (exit 2). To revert a runtime that is not the newest, say so explicitly:

```bash
better-update update revert --branch production --type published --runtime-version 5.1.8
```

Under `nativeVersion` the runtime differs per platform (`5.1.9(12)` on iOS, `5.1.9(34)` on
Android), so `--runtime-version` reverts only the platform it names; the other platform is left
alone (the previous update is republished on its own rather than with its whole group). With
`update rollback`, one `--runtime-version` for platforms that resolve different runtimes is
refused: add `--platform`. `update revert --type embedded` targets the runtime of each update it
reverts, never the local config's.

### What `update revert` refuses, and partial reverts

- If the update before is a rollback directive, the revert publishes a fresh rollback-to-embedded
  directive for that platform and runtime (directives are never republished).
- It refuses before publishing anything when an update being reverted is mid-rollout (end the
  rollout first with `update rollout revert` or `update rollout complete`), or when the update
  before is code-signed (`revert` cannot re-sign: re-publish with `update publish --private-key-path`
  or `update promote` with signed-manifest files).
- A revert that takes several calls (previous updates in different groups) can stop part way. It
  then fails with the original error, lists the live updates (`--json` `data.published`) and the
  command that finishes the rest (`update revert --group … --platform …`, or for
  `--type embedded` `update rollback --platform … --runtime-version …`). **Do not re-run the same
  revert**: the republished update is now the newest, so a re-run would undo it.

## Decision table: symptom → action

| Symptom                                           | Use                                                                |
| ------------------------------------------------- | ------------------------------------------------------------------ |
| Risky publish, want to validate on a small slice  | `update publish --rollout-percentage 5`, then ramp.                |
| Bad update detected during a partial rollout      | `update rollout revert` — stops the spread.                        |
| Bad update at 100%, install count modest          | Repoint the **channel** at the previous branch.                    |
| Bad update at 100%, hard crash, want clean state  | `update rollback --branch <name>` — devices fall back to embedded. |
| Migrating a channel onto a new branch over a week | `channels rollout create … --percentage 10`, ramp, complete.       |
| Native regression (only fixable with a new build) | `update rollback` + ship a new app-store build with the fix.       |

## After a rollback

1. Investigate root cause before re-publishing from the same branch.
2. Publish the fix with `--rollout-percentage 10` to validate on a slice first.
3. The audit log records every publish, rollout change, and rollback:
   `better-update audit-logs list --resource-type update --limit 50`.

## Re-promote after a false alarm

The "repoint the channel" rollback doesn't delete anything. If the rollback was unnecessary, just
point back — only a pointer changed:

```bash
better-update channels update <channel-id> --branch <originally-suspect-branch>
```
