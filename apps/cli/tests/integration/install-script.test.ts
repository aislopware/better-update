import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// The repo-root install.sh, run against a stubbed curl serving local fixtures,
// with PATH limited to the tools each case allows.
const INSTALL_SH = path.resolve(import.meta.dirname, "../../../../install.sh");

// uname is stubbed to Darwin/arm64, so the asset name is fixed on every host.
const ASSET = "better-update-darwin-arm64";
const BINARY = "#!/bin/sh\necho better-update 1.2.3\n";

// Every tool install.sh needs besides curl and uname (stubbed) and a SHA-256 tool.
const BASE_TOOLS = [
  "sh",
  "mktemp",
  "rm",
  "grep",
  "cut",
  "sed",
  "awk",
  "mkdir",
  "chmod",
  "mv",
  "cat",
];
const SHA_TOOLS = ["sha256sum", "shasum", "openssl"];

const which = (tool: string) => {
  const found = spawnSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
  return found === "" ? undefined : found;
};

const sha256 = (content: string) => createHash("sha256").update(content).digest("hex");

const CURL_STUB = `#!/bin/sh
out=""
url=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o | -w | -H) [ "$1" = -o ] && out="$2"; shift 2 ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
file="$FIXTURES/\${url##*/}"
[ -f "$file" ] || exit 22
cat "$file" > "$out"
`;

const UNAME_STUB = `#!/bin/sh
case "$1" in -m) echo arm64 ;; *) echo Darwin ;; esac
`;

interface Case {
  /** SHA256SUMS content; undefined = not published (download fails). */
  readonly sums: string | undefined;
  /** Which SHA-256 tools are on PATH. */
  readonly shaTools: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
}

const runInstall = (options: Case) => {
  const root = mkdtempSync(path.join(tmpdir(), "install-sh-test-"));
  const bin = path.join(root, "bin");
  const fixtures = path.join(root, "fixtures");
  const installDir = path.join(root, "install");
  mkdirSync(bin);
  mkdirSync(fixtures);
  const tools = [...BASE_TOOLS, ...options.shaTools];
  for (const tool of tools) {
    const found = which(tool);
    if (found !== undefined) {
      symlinkSync(found, path.join(bin, tool));
    }
  }
  writeFileSync(path.join(bin, "curl"), CURL_STUB);
  writeFileSync(path.join(bin, "uname"), UNAME_STUB);
  chmodSync(path.join(bin, "curl"), 0o755);
  chmodSync(path.join(bin, "uname"), 0o755);
  writeFileSync(path.join(fixtures, ASSET), BINARY);
  if (options.sums !== undefined) {
    writeFileSync(path.join(fixtures, "SHA256SUMS"), options.sums);
  }
  const result = spawnSync(path.join(bin, "sh"), [INSTALL_SH], {
    encoding: "utf8",
    env: {
      PATH: bin,
      HOME: root,
      FIXTURES: fixtures,
      BETTER_UPDATE_VERSION: "1.2.3",
      BETTER_UPDATE_REPO: "example/tool",
      BETTER_UPDATE_INSTALL_DIR: installDir,
      ...options.env,
    },
  });
  const installed = existsSync(path.join(installDir, "better-update"));
  rmSync(root, { recursive: true, force: true });
  return { status: result.status, stderr: result.stderr, installed };
};

const validSums = `${sha256(BINARY)}  ${ASSET}\n${sha256("other")}  better-update-linux-x64\n`;

describe("install.sh checksum verification", () => {
  it("installs a binary that matches SHA256SUMS", () => {
    const result = runInstall({ sums: validSums, shaTools: SHA_TOOLS });
    expect(result.stderr).toContain("Installed better-update 1.2.3");
    expect(result).toMatchObject({ status: 0, installed: true });
  });

  it.runIf(which("openssl") !== undefined)("falls back to openssl for the digest", () => {
    const result = runInstall({ sums: validSums, shaTools: ["openssl"] });
    expect(result).toMatchObject({ status: 0, installed: true });
  });

  it("refuses when SHA256SUMS cannot be downloaded", () => {
    const result = runInstall({ sums: undefined, shaTools: SHA_TOOLS });
    expect(result.status).not.toBe(0);
    expect(result.installed).toBe(false);
    expect(result.stderr).toContain("could not download");
    expect(result.stderr).toContain("BETTER_UPDATE_SKIP_CHECKSUM=1");
  });

  it("refuses when the asset is not listed in SHA256SUMS", () => {
    const result = runInstall({
      sums: `${sha256("other")}  better-update-linux-x64\n`,
      shaTools: SHA_TOOLS,
    });
    expect(result.status).not.toBe(0);
    expect(result.installed).toBe(false);
    expect(result.stderr).toContain(`${ASSET} is not listed`);
  });

  it("accepts the binary-mode marker, an uppercase hash and CRLF line ends", () => {
    const result = runInstall({
      sums: `${sha256(BINARY).toUpperCase()} *${ASSET}\r\n`,
      shaTools: SHA_TOOLS,
    });
    expect(result).toMatchObject({ status: 0, installed: true });
  });

  it("does not take a longer asset name that starts with this one", () => {
    const result = runInstall({ sums: `${sha256(BINARY)}  ${ASSET}-musl\n`, shaTools: SHA_TOOLS });
    expect(result.status).not.toBe(0);
    expect(result.installed).toBe(false);
    expect(result.stderr).toContain(`${ASSET} is not listed`);
  });

  it("refuses when no SHA-256 tool is available", () => {
    const result = runInstall({ sums: validSums, shaTools: [] });
    expect(result.status).not.toBe(0);
    expect(result.installed).toBe(false);
    expect(result.stderr).toContain("no SHA-256 tool found");
  });

  it("refuses a checksum mismatch", () => {
    const result = runInstall({ sums: `${sha256("tampered")}  ${ASSET}\n`, shaTools: SHA_TOOLS });
    expect(result.status).not.toBe(0);
    expect(result.installed).toBe(false);
    expect(result.stderr).toContain("checksum mismatch");
  });

  it("BETTER_UPDATE_SKIP_CHECKSUM=1 installs without SHA256SUMS, with a warning", () => {
    const result = runInstall({
      sums: undefined,
      shaTools: [],
      env: { BETTER_UPDATE_SKIP_CHECKSUM: "1" },
    });
    expect(result).toMatchObject({ status: 0, installed: true });
    expect(result.stderr).toContain("without verifying");
  });
});
