import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// The repo's scripts/bootstrap-cloudflare.ts, run from a copy in a temporary directory:
// it writes `.env.deploy` at the root of the tree it is in, and `bunx cf` is stubbed.
const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");

const ID_KEYS = ["BU_D1_DATABASE_ID", "BU_KV_SESSION_ID", "BU_KV_BUILD_RESERVATIONS_ID"];

// Logs each command. An id that a `get` asks for exists unless it is "gone".
const BUNX_STUB = `#!/bin/sh
echo "$*" >> "$REQUESTS"
case "$*" in
  *" get gone") echo "not found" >&2; exit 1 ;;
  "cf d1 create "*) echo '{"uuid":"new-d1"}' ;;
  "cf kv namespaces create "*) echo '{"id":"new-kv"}' ;;
esac
`;

const link = (root: string, from: string, name: string) => {
  const scope = path.join(root, from, "node_modules/@better-update");
  mkdirSync(scope, { recursive: true });
  symlinkSync(path.join(root, "packages", name), path.join(scope, name));
};

const runBootstrap = (options: {
  readonly file: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly args?: readonly string[];
}) => {
  // Real path: macOS links its temporary directory, and bun resolves the links.
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "bootstrap-test-")));
  try {
    const script = path.join(root, "scripts/bootstrap-cloudflare.ts");
    mkdirSync(path.dirname(script));
    cpSync(path.join(REPO_ROOT, "scripts/bootstrap-cloudflare.ts"), script);
    for (const name of ["deploy-config", "dotenv"]) {
      const source = path.join(REPO_ROOT, "packages", name);
      const target = path.join(root, "packages", name);
      cpSync(path.join(source, "src"), path.join(target, "src"), { recursive: true });
      cpSync(path.join(source, "package.json"), path.join(target, "package.json"));
    }
    link(root, ".", "deploy-config");
    link(root, "packages/deploy-config", "dotenv");

    const bin = path.join(root, "bin");
    mkdirSync(bin);
    writeFileSync(path.join(bin, "bunx"), BUNX_STUB);
    chmodSync(path.join(bin, "bunx"), 0o755);
    const requests = path.join(root, "requests");
    const envFile = path.join(root, ".env.deploy");
    writeFileSync(envFile, options.file);

    const result = spawnSync("bun", [script, ...(options.args ?? [])], {
      cwd: root,
      encoding: "utf8",
      env: {
        HOME: root,
        PATH: `${bin}${path.delimiter}${process.env["PATH"] ?? ""}`,
        REQUESTS: requests,
        ...options.env,
      },
    });
    return {
      status: result.status,
      output: `${result.stdout}${result.stderr}`,
      file: readFileSync(envFile, "utf8"),
      requests: existsSync(requests) ? readFileSync(requests, "utf8") : "",
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

const withIds = (d1: string, session: string, reservations: string) =>
  `# kept\n${ID_KEYS[0]}=${d1}\n${ID_KEYS[1]}=${session}\n${ID_KEYS[2]}=${reservations}\n`;

describe("scripts/bootstrap-cloudflare.ts", () => {
  it("creates what has no id and records it", () => {
    const run = runBootstrap({ file: withIds("", "", "") });

    expect(run.status).toBe(0);
    expect(run.file).toBe(withIds("new-d1", "new-kv", "new-kv"));
  });

  it("only checks an id that is set", () => {
    const file = withIds("live-d1", "live-kv", "gone");
    const run = runBootstrap({ file });

    expect(run.status).toBe(1);
    expect(run.file).toBe(file);
    expect(run.requests).toContain("cf d1 get live-d1");
    expect(run.requests).not.toMatch(/d1 create|namespaces create/u);
    expect(run.output).toContain("Could NOT check BU_KV_BUILD_RESERVATIONS_ID");
  });

  it.each(ID_KEYS)("keeps %s in the file when an empty variable hides it", (key) => {
    const file = withIds("live-d1", "live-kv", "live-reservations");
    const run = runBootstrap({ file, env: { [key]: "" } });

    expect(run.status).toBe(1);
    expect(run.file).toBe(file);
    expect(run.requests).not.toMatch(/d1 create|namespaces create/u);
    expect(run.output).toContain(
      `${key} set in .env.deploy but hidden by an empty environment variable`,
    );
  });

  it("announces no creation in a dry run for a hidden id", () => {
    const run = runBootstrap({
      file: withIds("live-d1", "live-kv", "live-reservations"),
      env: { BU_KV_SESSION_ID: "" },
      args: ["--dry-run"],
    });

    expect(run.status).toBe(0);
    expect(run.output).toContain("BU_KV_SESSION_ID — set in .env.deploy, hidden");
    expect(run.output).not.toContain("namespaces create");
    expect(run.requests).toBe("");
  });
});
