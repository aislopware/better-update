# Rollouts and rollbacks

There are **two** independent rollout systems plus a rollback command:

| Tool               | Granularity                               | When to use                                               |
| ------------------ | ----------------------------------------- | --------------------------------------------------------- |
| `update rollout`   | One update group, % of devices            | Every risky update. Default-on safety net.                |
| `channels rollout` | A channel, traffic split between branches | Migrating a channel from one branch to another gradually. |
| `update rollback`  | A runtime version, back to the app binary | Something is broken in production right now.              |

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
per-channel. Selected devices get the newest update above 0%; the rest get the newest older update that
is at 100%, so an older update left at 1–99% is served to nobody.

The rollout of an update can only change **while it is what devices receive**:

- A newer update above 0% exists: every change answers 409. Revert the newer one first, pause the
  channel, or use `update rollback`.
- The newer ones are all at 0%: the update before them can go to 0% or 100%, not to 1–99%.
- The newest update can take any value, 0% at full release included.

`update edit <groupId>` and `update revert-rollout <groupId>` try every platform of the group, print a line
for each, and exit non-zero when one was refused. During an incident that is fine: a refused platform is
one that has already moved on to a newer update.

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

## Rollback (to the embedded bundle)

To get production off a bad update _now_, use `rollback`. It creates a special update group that
tells `expo-updates` to revert to the **embedded bundle** (the one shipped in the native build) — no
new bundle is uploaded. On devices, the next manifest check returns a "rollback to embedded"
directive; the runtime clears its cached OTA bundle and falls back to what shipped inside the binary.

```bash
better-update update rollback --branch production --message "Revert e7f3 — login crash"
```

A rollback affects the **whole runtime version** on that branch: no earlier update of it stays served.
To go back to the previous update instead, use `update revert`.

`--commit-time` is not a way to keep older updates. Leave it out: the server dates the rollback just after
the live update. A time you do set must be newer than the live update (else it is refused) and at most 24
hours ahead. The CLI rewrites it to the only form devices parse, UTC with milliseconds
(`2026-05-06T14:00:00.000Z`); inside a `--directive-body-file` you must write that form yourself.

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

- Only an earlier update at **100%** counts as the one to go back to. One that was reverted to 0%, or left
  part way, is skipped, so a pulled update never comes back.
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
   `better-update audit-logs list --resource-type update,channel --limit 50`. Channel rollouts, pauses and
   resumes are under `channel`.

## Re-promote after a false alarm

The "repoint the channel" rollback doesn't delete anything. If the rollback was unnecessary, just
point back — only a pointer changed:

```bash
better-update channels update <channel-id> --branch <originally-suspect-branch>
```
