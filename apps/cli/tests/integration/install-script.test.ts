import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// The repo-root install.sh, run against a stubbed curl serving local fixtures,
// with PATH limited to the tools each case allows.
const INSTALL_SH = path.resolve(import.meta.dirname, "../../../../install.sh");

// uname is stubbed to Darwin/arm64 by default, so the asset name does not depend on the host.
const ASSET = "better-update-darwin-arm64";
const BINARY = "#!/bin/sh\necho better-update 1.2.3\n";

// Every tool install.sh needs besides curl and uname (stubbed) and a SHA-256 tool.
const BASE_TOOLS = [
  "sh",
  "mktemp",
  "rm",
  "grep",
  "head",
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

// Serves a URL from the fixture named by its last path segment. With -w it answers the
// "latest release" probe: the URL curl ended up at after redirects.
const CURL_STUB = `#!/bin/sh
out=""
url=""
write=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    -w) write="$2"; shift 2 ;;
    -H) shift 2 ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
echo "$url" >> "$REQUESTS"
if [ -n "$write" ]; then
  [ -n "\${EFFECTIVE_URL:-}" ] || exit 22
  printf '%s' "$EFFECTIVE_URL"
  exit 0
fi
path="\${url%%\\?*}"
file="$FIXTURES/\${path##*/}"
[ -f "$file" ] || exit 22
if [ -n "$out" ]; then cat "$file" > "$out"; else cat "$file"; fi
`;

const UNAME_STUB = `#!/bin/sh
case "$1" in -m) echo arm64 ;; *) echo "\${UNAME_S:-Darwin}" ;; esac
`;

interface Case {
  /** SHA256SUMS content; undefined = not published (download fails). */
  readonly sums: string | undefined;
  /** Which SHA-256 tools are on PATH. */
  readonly shaTools: readonly string[];
  /** An undefined value removes a default. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Extra commands on PATH: name to script. */
  readonly stubs?: Readonly<Record<string, string>>;
  /** Extra files the curl stub serves: name to content. */
  readonly files?: Readonly<Record<string, string>>;
}

const runInstall = (options: Case) => {
  const root = mkdtempSync(path.join(tmpdir(), "install-sh-test-"));
  const bin = path.join(root, "bin");
  const fixtures = path.join(root, "fixtures");
  const installDir = path.join(root, "install");
  const requests = path.join(root, "requests");
  mkdirSync(bin);
  mkdirSync(fixtures);
  const tools = [...BASE_TOOLS, ...options.shaTools];
  for (const tool of tools) {
    const found = which(tool);
    if (found !== undefined) {
      symlinkSync(found, path.join(bin, tool));
    }
  }
  const stubs = { curl: CURL_STUB, uname: UNAME_STUB, ...options.stubs };
  for (const [name, script] of Object.entries(stubs)) {
    writeFileSync(path.join(bin, name), script);
    chmodSync(path.join(bin, name), 0o755);
  }
  const files = {
    [ASSET]: BINARY,
    ...(options.sums === undefined ? {} : { SHA256SUMS: options.sums }),
    ...options.files,
  };
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(path.join(fixtures, name), content);
  }
  const result = spawnSync(path.join(bin, "sh"), [INSTALL_SH], {
    encoding: "utf8",
    env: {
      PATH: bin,
      HOME: root,
      FIXTURES: fixtures,
      REQUESTS: requests,
      BETTER_UPDATE_VERSION: "1.2.3",
      BETTER_UPDATE_REPO: "example/tool",
      BETTER_UPDATE_INSTALL_DIR: installDir,
      ...options.env,
    },
  });
  const installed = existsSync(path.join(installDir, "better-update"));
  const requested = existsSync(requests) ? readFileSync(requests, "utf8").trim().split("\n") : [];
  rmSync(root, { recursive: true, force: true });
  return { status: result.status, stderr: result.stderr, installed, requested };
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

const RELEASES = "https://github.com/example/tool/releases";
const CLI_1_2_3 = `${RELEASES}/download/@better-update/cli@1.2.3`;

describe("install.sh version lookup", () => {
  const lookup = (options: Pick<Case, "env" | "files">) =>
    runInstall({
      ...options,
      sums: validSums,
      shaTools: SHA_TOOLS,
      env: { BETTER_UPDATE_VERSION: undefined, ...options.env },
    });

  it("reads the version from the percent-encoded /releases/latest redirect", () => {
    const result = lookup({
      env: { EFFECTIVE_URL: `${RELEASES}/tag/%40better-update%2Fcli%401.2.3` },
    });
    expect(result).toMatchObject({ status: 0, installed: true });
    expect(result.requested).toStrictEqual([
      `${RELEASES}/latest`,
      `${CLI_1_2_3}/${ASSET}`,
      `${CLI_1_2_3}/SHA256SUMS`,
    ]);
  });

  it("takes the first CLI tag from the API when the latest release is another package", () => {
    const releases = [
      { tag_name: "@better-update/server@9.9.9" },
      { tag_name: "@better-update/cli@1.2.3" },
      { tag_name: "@better-update/cli@1.2.2" },
    ];
    const result = lookup({
      env: { EFFECTIVE_URL: `${RELEASES}/tag/%40better-update%2Fserver%409.9.9` },
      files: { releases: JSON.stringify(releases) },
    });
    expect(result).toMatchObject({ status: 0, installed: true });
    expect(result.requested).toContain(`${CLI_1_2_3}/${ASSET}`);
  });

  it("stops when no source names a CLI release", () => {
    const result = lookup({
      files: { releases: JSON.stringify([{ tag_name: "@better-update/server@9.9.9" }]) },
    });
    expect(result.status).not.toBe(0);
    expect(result.installed).toBe(false);
    expect(result.stderr).toContain("could not determine the latest release of example/tool");
  });
});

describe("install.sh on Linux", () => {
  // Stands in for `ls /lib/ld-musl-*`: whether the host has the musl loader.
  const muslLoader = (present: boolean) => `#!/bin/sh\nexit ${present ? 0 : 2}\n`;
  const ldd = (output: string, status: number) =>
    `#!/bin/sh\ncat >&2 <<'EOF'\n${output}\nEOF\nexit ${status}\n`;

  it.each([
    {
      host: "glibc with the musl package installed",
      stubs: { ls: muslLoader(true), ldd: ldd("ldd (Debian GLIBC 2.41-12) 2.41", 0) },
      asset: "better-update-linux-arm64",
    },
    {
      host: "musl",
      stubs: { ls: muslLoader(true), ldd: ldd("musl libc (aarch64)\nVersion 1.2.5", 1) },
      asset: "better-update-linux-arm64-musl",
    },
    {
      host: "musl without ldd",
      stubs: { ls: muslLoader(true) },
      asset: "better-update-linux-arm64-musl",
    },
    {
      host: "glibc without ldd",
      stubs: { ls: muslLoader(false) },
      asset: "better-update-linux-arm64",
    },
  ])("downloads $asset on $host", ({ stubs, asset }) => {
    const result = runInstall({
      sums: `${sha256(BINARY)}  ${asset}\n`,
      shaTools: SHA_TOOLS,
      env: { UNAME_S: "Linux" },
      stubs,
      files: { [asset]: BINARY },
    });
    expect(result).toMatchObject({ status: 0, installed: true });
    expect(result.requested).toContain(`${CLI_1_2_3}/${asset}`);
  });
});
