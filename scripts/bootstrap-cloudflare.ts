/**
 * Provisions the Cloudflare resources a deployment needs (D1 database, two KV
 * namespaces, three R2 buckets) on the account `cf` is authenticated against,
 * applies the browser CORS rule the assets bucket needs, then writes the
 * resulting ids into `.env.deploy`.
 *
 * Safe to re-run: an existing resource is looked up instead of recreated, and an
 * id that is already set (in `.env.deploy` or the environment) is only checked,
 * never replaced: a live database or namespace may have another name than the one
 * looked up here. Clear the id to have the resource created or looked up again.
 * An id in the file that an empty environment variable hides is left alone too, and
 * reported. Every other line of `.env.deploy` is kept.
 *
 *   bun run bootstrap            # create + record
 *   bun run bootstrap --dry-run  # print what would be created
 *
 * Requires an authenticated `cf` (`bunx cf auth login`) or CLOUDFLARE_API_TOKEN.
 * Runs `cf` from the repository root on purpose: inside `apps/server` it would
 * take `accountId` from `cloudflare.config.ts`, which is a placeholder until
 * this script has run.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import {
  loadDeployFileValues,
  loadDeployValues,
  OVERRIDES_EXAMPLE_FILE,
  OVERRIDES_FILE,
  REPO_ROOT,
} from "@better-update/deploy-config";

// eslint-disable-next-line node/no-process-env -- provisioning script: the CLI account/token come from the environment
const processEnv = process.env;
const dryRun = process.argv.includes("--dry-run");

const relative = (file: string): string => path.relative(REPO_ROOT, file);

const cf = (args: readonly string[], accountId: string): string => {
  if (dryRun) {
    console.log(`  would run: cf ${args.join(" ")}`);
    return "";
  }
  return execFileSync("bunx", ["cf", ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: accountId.length > 0 ? { ...processEnv, CLOUDFLARE_ACCOUNT_ID: accountId } : processEnv,
  });
};

type CfResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly reason: string };

/** What the failed command printed on stderr, or the spawn error without one. */
const failureReason = (error: unknown): string => {
  const stderr = isRecord(error) ? error["stderr"] : undefined;
  const text = typeof stderr === "string" ? stderr.trim() : "";
  if (text.length > 0) {
    return text;
  }
  return error instanceof Error ? error.message : String(error);
};

const parseJson = (output: string): unknown => {
  try {
    return output.trim().length === 0 ? undefined : (JSON.parse(output) as unknown);
  } catch {
    return undefined;
  }
};

/**
 * Runs a `cf` API command. `ok` is the exit status alone: `cf` prints the result
 * as JSON on stdout, but nothing at all for a null one, so a successful write
 * can have no `value`.
 */
const cfJson = (args: readonly string[], accountId: string): CfResult => {
  try {
    return { ok: true, value: parseJson(cf(args, accountId)) };
  } catch (error) {
    return { ok: false, reason: failureReason(error) };
  }
};

/** The result of a successful command, `undefined` for a failed one. */
const valueOf = (result: CfResult): unknown => (result.ok ? result.value : undefined);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The string field `key` of a JSON object, if it has one. */
const stringField = (value: unknown, key: string): string | undefined => {
  const field = isRecord(value) ? value[key] : undefined;
  return typeof field === "string" ? field : undefined;
};

const asArray = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

/** Dry runs never resolve an id — report the intent, not a failure. */
const reportStatus = (label: string, status: string): void => {
  if (!dryRun) {
    console.log(`  ${label} — ${status}`);
  }
};

const failed = (result: CfResult): string => (result.ok ? "FAILED" : `FAILED\n${result.reason}`);

const createD1 = (name: string, accountId: string): string | undefined => {
  const created = cfJson(["d1", "create", "--name", name], accountId);
  const fromCreate = stringField(valueOf(created), "uuid");
  if (fromCreate !== undefined) {
    reportStatus(`D1 ${name}`, "created");
    return fromCreate;
  }
  // Already there (or creation raced): read the id back.
  const existing = asArray(valueOf(cfJson(["d1", "list", "--name", name], accountId)))
    .filter((entry) => stringField(entry, "name") === name)
    .map((entry) => stringField(entry, "uuid"))
    .find((uuid) => uuid !== undefined);
  reportStatus(`D1 ${name}`, existing === undefined ? failed(created) : "already exists");
  return existing;
};

const createKv = (title: string, accountId: string): string | undefined => {
  const created = cfJson(["kv", "namespaces", "create", "--title", title], accountId);
  const fromCreate = stringField(valueOf(created), "id");
  if (fromCreate !== undefined) {
    reportStatus(`KV ${title}`, "created");
    return fromCreate;
  }
  const match = asArray(
    valueOf(cfJson(["kv", "namespaces", "list", "--per-page", "1000"], accountId)),
  )
    // The exact title only: another instance on the account can have a worker
    // name that ends with this one.
    .filter((entry) => stringField(entry, "title") === title)
    .map((entry) => stringField(entry, "id"))
    .find((id) => id !== undefined);
  reportStatus(`KV ${title}`, match === undefined ? failed(created) : "already exists");
  return match;
};

/** Returns whether the bucket is there, created now or before. */
const createBucket = (name: string, accountId: string): boolean => {
  const created = cfJson(["r2", "buckets", "create", "--name", name], accountId);
  if (created.ok) {
    reportStatus(`R2 ${name}`, "created");
    return true;
  }
  const exists = cfJson(["r2", "buckets", "get", name], accountId).ok;
  reportStatus(`R2 ${name}`, exists ? "already exists" : failed(created));
  return exists;
};

/**
 * Logos and avatars are uploaded straight from the browser to a presigned R2
 * PUT URL, so the assets bucket needs a CORS rule naming every origin the web
 * app is served from — the dashboard host plus, when configured, the isolated
 * vault host. This lives on the bucket, not in `cloudflare.config.ts`: without it the
 * preflight fails and every logo upload dies with a CORS error. Re-applied on
 * every bootstrap so adding a hostname later is one `bun run bootstrap` away.
 * Returns whether the bucket has the rule it needs.
 */
const setAssetsCors = (bucket: string, origins: readonly string[], accountId: string): boolean => {
  if (origins.length === 0) {
    return true;
  }
  const rules = [
    { allowed: { headers: ["content-type"], methods: ["PUT"], origins }, maxAgeSeconds: 3600 },
  ];
  // Replaces the bucket's whole policy, which is what keeps it in step with
  // the configured hosts. `--force`: `cf` exits 1 rather than ask for
  // confirmation when stdin is not a terminal.
  const applied = cfJson(
    ["r2", "buckets", "cors", "replace", bucket, "--rules", JSON.stringify(rules), "--force"],
    accountId,
  );
  reportStatus(`R2 ${bucket} CORS`, applied.ok ? `allows ${origins.join(", ")}` : failed(applied));
  return applied.ok;
};

/** A resource id a deployment needs, and how to get it. */
interface ResourceId {
  readonly key: string;
  /** Fails when the account has no resource with this id. */
  readonly get: readonly string[];
  readonly create: () => string | undefined;
}

type ResolvedId =
  | { readonly key: string; readonly status: "configured" | "unverified" | "hidden" | "missing" }
  | { readonly key: string; readonly status: "resolved"; readonly id: string };

/**
 * An id that is set stays, also when its check fails: a wrong account or an expired
 * token fails it too, and an empty resource in its place would lose the live data.
 * The same goes for an id in the file that an empty environment variable hides: it
 * counts as unset for a deploy, but a new id would be written over it.
 */
const resolveId = (
  { key, get, create }: ResourceId,
  configured: string | undefined,
  inFile: string | undefined,
  accountId: string,
): ResolvedId => {
  if (configured === undefined && inFile !== undefined && inFile.length > 0) {
    console.log(`  ${key} — set in ${relative(OVERRIDES_FILE)}, hidden by an empty variable`);
    return { key, status: "hidden" };
  }
  if (configured === undefined) {
    const id = create();
    return id === undefined ? { key, status: "missing" } : { key, status: "resolved", id };
  }
  if (dryRun) {
    console.log(`  ${key} — already set, kept`);
    return { key, status: "configured" };
  }
  const found = cfJson([...get, configured], accountId);
  reportStatus(key, found.ok ? "already set, kept" : failed(found));
  return { key, status: found.ok ? "configured" : "unverified" };
};

/** Rewrites only the given keys, preserving comments, order and other keys. */
const updateOverrides = (updates: Record<string, string>): void => {
  if (!fs.existsSync(OVERRIDES_FILE)) {
    fs.copyFileSync(OVERRIDES_EXAMPLE_FILE, OVERRIDES_FILE);
    console.log(`Created ${relative(OVERRIDES_FILE)} from the example.`);
  }
  const applied = new Set<string>();
  const lines = fs
    .readFileSync(OVERRIDES_FILE, "utf8")
    .split("\n")
    .map((line) => {
      const key = Object.keys(updates).find((candidate) => line.startsWith(`${candidate}=`));
      if (key === undefined) {
        return line;
      }
      applied.add(key);
      return `${key}=${updates[key] ?? ""}`;
    });
  const appended = Object.entries(updates)
    .filter(([key]) => !applied.has(key))
    .map(([key, value]) => `${key}=${value}`);

  fs.writeFileSync(
    OVERRIDES_FILE,
    [...lines, ...(appended.length > 0 ? ["", "# Added by `bun run bootstrap`", ...appended] : [])]
      .join("\n")
      .replace(/\n{3,}$/u, "\n"),
  );
};

const main = (): void => {
  const values = loadDeployValues();
  const fileValues = loadDeployFileValues();
  const read = (key: string, fallback: string): string => {
    const value = values[key] ?? "";
    return value.length > 0 ? value : fallback;
  };

  const accountId = read("BU_CF_ACCOUNT_ID", "");
  const workerName = read("BU_SERVER_WORKER_NAME", "better-update-server");
  const d1Name = read("BU_D1_DATABASE_NAME", "better-update");
  const assetsBucket = read("BU_R2_ASSETS_BUCKET", "better-update-assets");
  const buckets = [
    assetsBucket,
    read("BU_R2_BUILDS_BUCKET", "better-update-builds"),
    read("BU_R2_CREDENTIALS_BUCKET", "better-update-credentials"),
  ];
  const uploadOrigins = [read("BU_APP_HOST", ""), read("BU_VAULT_HOST", "")]
    .filter((host) => host.length > 0)
    .map((host) => `https://${host}`);

  console.log(
    `Provisioning on account ${accountId.length > 0 ? accountId : "(cf default)"}${
      dryRun ? " — DRY RUN" : ""
    }`,
  );

  const resourceIds: readonly ResourceId[] = [
    {
      key: "BU_D1_DATABASE_ID",
      get: ["d1", "get"],
      create: () => createD1(d1Name, accountId),
    },
    {
      key: "BU_KV_SESSION_ID",
      get: ["kv", "namespaces", "get"],
      create: () => createKv(`${workerName}-SESSION_KV`, accountId),
    },
    {
      key: "BU_KV_BUILD_RESERVATIONS_ID",
      get: ["kv", "namespaces", "get"],
      create: () => createKv(`${workerName}-BUILD_RESERVATIONS`, accountId),
    },
  ];
  const ids = resourceIds.map((resource) =>
    resolveId(resource, values[resource.key], fileValues[resource.key], accountId),
  );
  // Preview buckets back the R2 e2e suite; harmless to have, required to run it.
  const bucketsReady = buckets
    .flatMap((bucket) => [bucket, `${bucket}-e2e`])
    .map((bucket) => createBucket(bucket, accountId));
  const corsReady = setAssetsCors(assetsBucket, uploadOrigins, accountId);

  if (dryRun) {
    return;
  }
  const updates = Object.fromEntries(
    ids.flatMap((entry) => (entry.status === "resolved" ? [[entry.key, entry.id]] : [])),
  );
  const written = Object.keys(updates).length;
  if (written > 0) {
    updateOverrides(updates);
  }

  const keysWith = (status: ResolvedId["status"]) =>
    ids.filter((entry) => entry.status === status).map((entry) => entry.key);
  const missing = keysWith("missing");
  const unverified = keysWith("unverified");
  const hidden = keysWith("hidden");
  const idsReady = [missing, unverified, hidden].every((keys) => keys.length === 0);
  if (!idsReady || !corsReady || bucketsReady.includes(false)) {
    process.exitCode = 1;
  }
  console.log(
    written > 0
      ? `\nWrote ${written} id(s) to ${relative(OVERRIDES_FILE)}.`
      : `\nNo id to write to ${relative(OVERRIDES_FILE)}.`,
  );
  if (missing.length > 0) {
    console.log(
      `Could NOT resolve ${missing.join(", ")} — check the cf output above and fill them in ${relative(OVERRIDES_FILE)} by hand.`,
    );
  }
  if (unverified.length > 0) {
    console.log(
      `Could NOT check ${unverified.join(", ")}, so the value was kept. Check the account and the login; if the resource is really gone, clear the key and run this again.`,
    );
  }
  if (hidden.length > 0) {
    console.log(
      `${hidden.join(", ")} set in ${relative(OVERRIDES_FILE)} but hidden by an empty environment variable, for a deploy too. The value was kept: unset the variable and run this again.`,
    );
  }
};

main();
