import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// The shell of the `release` and `publish-cli` jobs, read out of .gitlab-ci.yml and run
// against stubbed git and curl commands that keep the state of a fake GitHub and GitLab.
const PIPELINE = readFileSync(
  path.resolve(import.meta.dirname, "../../../../.gitlab-ci.yml"),
  "utf8",
);

/** The `- |` blocks of a job, dedented. */
const scriptBlocks = (job: string): readonly string[] => {
  const [, afterName = ""] = PIPELINE.split(`\n${job}:\n`);
  const [body = ""] = afterName.split(/\n(?=\S)/u);
  return body
    .split(/^ {4}- /mu)
    .filter((step) => step.startsWith("|\n"))
    .map((step) => step.slice(2).replaceAll(/^ {6}/gmu, ""));
};

const hasTool = (tool: string) => spawnSync("sh", ["-c", `command -v ${tool}`]).status === 0;
const canRun = ["bash", "jq", "sha256sum"].every(hasTool);

const TAG = "@better-update/cli@1.2.3";

const CURL_STUB = `#!/usr/bin/env node
const { createHash } = require("node:crypto");
const { readFileSync, writeFileSync } = require("node:fs");

const args = process.argv.slice(2);
const option = (...names) => {
  const index = args.findIndex((arg) => names.includes(arg));
  return index === -1 ? undefined : args[index + 1];
};
const url = args.find((arg) => arg.startsWith("https://"));
const data = option("--data", "--data-binary");
const upload = option("--upload-file");
const method = option("--request") ?? (data ? "POST" : upload ? "PUT" : "GET");
const state = JSON.parse(readFileSync(process.env.STATE, "utf8"));
const json = () => JSON.parse(readFileSync(0, "utf8"));
const reply = (body) => {
  state.log.push("curl " + method + " " + url);
  writeFileSync(process.env.STATE, JSON.stringify(state));
  if (body === undefined) process.exit(22);
  if (option("--output") !== "/dev/null") process.stdout.write(JSON.stringify(body));
  process.exit(0);
};

const { host, pathname, searchParams } = new URL(url);
const last = decodeURIComponent(pathname.split("/").at(-1));
if (host === "uploads.github.com") {
  const name = searchParams.get("name");
  // GitHub refuses a second asset of the same name.
  if (state.assets.some((asset) => asset.name === name)) reply();
  const bytes = readFileSync(data.slice(1));
  const cutOff = process.env.CUT_OFF_UPLOAD === name;
  state.assets.push({
    id: ++state.lastId,
    name,
    state: cutOff ? "starter" : "uploaded",
    digest: cutOff ? null : "sha256:" + createHash("sha256").update(bytes).digest("hex"),
  });
  reply(cutOff ? undefined : {});
}
if (host === "api.github.com") {
  if (method === "DELETE") {
    state.assets = state.assets.filter((asset) => String(asset.id) !== last);
    reply("");
  }
  if (method === "PATCH") {
    Object.assign(state.githubReleases.find((release) => String(release.id) === last), json());
    reply({});
  }
  if (method === "POST") {
    const release = { id: ++state.lastId, ...json() };
    state.githubReleases.push(release);
    reply(release);
  }
  if (last === "assets") reply(state.assets);
  // As the API does: the by-tag endpoint knows no drafts.
  if (last !== "releases") {
    reply(state.githubReleases.find((release) => !release.draft && release.tag_name === last));
  }
  const page = Number(searchParams.get("page") ?? 1);
  reply(state.githubReleases.slice((page - 1) * 100, page * 100));
}
if (last === "links") {
  if (method === "GET") reply(state.links);
  const link = json();
  if (state.links.some(({ name }) => name === link.name)) reply();
  state.links.push(link);
  reply({});
}
if (upload) reply({});
if (method === "GET") reply(state.gitlabReleases.find((release) => release.tag_name === last));
state.gitlabReleases.push(json());
reply({});
`;

const GIT_STUB = `#!/usr/bin/env node
const { readFileSync, writeFileSync } = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "tag") {
  process.stdout.write(process.env.TAGS);
  process.exit(0);
}
const remote = args[1] === "origin" ? "origin" : "mirror";
const state = JSON.parse(readFileSync(process.env.STATE, "utf8"));
state.log.push("git push " + remote + " " + args[2]);
writeFileSync(process.env.STATE, JSON.stringify(state));
process.exit(remote === process.env.REFUSING_REMOTE ? 1 : 0);
`;

interface Release {
  readonly id?: number;
  readonly tag_name: string;
  readonly draft?: boolean;
  readonly prerelease?: boolean;
  readonly make_latest?: string;
  readonly description?: string;
}

interface State {
  readonly lastId: number;
  readonly githubReleases: readonly Release[];
  readonly assets: readonly { id?: number; name: string; state: string; digest: string | null }[];
  readonly gitlabReleases: readonly Release[];
  readonly links: readonly { name: string }[];
  readonly log: readonly string[];
}

const setUp = (state: Partial<State> = {}) => {
  const root = mkdtempSync(path.join(tmpdir(), "release-pipeline-test-"));
  onTestFinished(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const bin = path.join(root, "bin");
  const statePath = path.join(root, "state.json");
  const dist = path.join(root, "apps/cli/dist");
  mkdirSync(bin);
  mkdirSync(dist, { recursive: true });
  for (const [name, script] of Object.entries({
    curl: CURL_STUB,
    git: GIT_STUB,
    sleep: "#!/bin/sh\n",
  })) {
    writeFileSync(path.join(bin, name), script);
    chmodSync(path.join(bin, name), 0o755);
  }
  writeFileSync(path.join(dist, "better-update-darwin-arm64"), "mac");
  writeFileSync(path.join(dist, "better-update-linux-x64"), "linux");
  writeFileSync(path.join(root, "apps/cli/package.json"), '{"name":"@better-update/cli"}');
  writeFileSync(path.join(root, "apps/cli/CHANGELOG.md"), "## 1.2.3\n\n* a fix\n\n## 1.2.2\n");
  const initial: State = {
    lastId: 0,
    githubReleases: [],
    assets: [],
    gitlabReleases: [],
    links: [],
    log: [],
    ...state,
  };
  writeFileSync(statePath, JSON.stringify(initial));

  const run = (blocks: readonly string[], env: Readonly<Record<string, string>> = {}) => {
    const { log: _log, ...kept } = JSON.parse(readFileSync(statePath, "utf8")) as State;
    writeFileSync(statePath, JSON.stringify({ ...kept, log: [] }));
    // The flags GitLab runner's bash uses.
    const result = spawnSync("bash", ["-eo", "pipefail", "-c", blocks.join("\n")], {
      cwd: root,
      encoding: "utf8",
      env: {
        // The real jq, awk and node, behind the stubs.
        PATH: `${bin}:${process.env["PATH"] ?? ""}`,
        // Fixes the order of `release/*`.
        LC_ALL: "C",
        HOME: root,
        STATE: statePath,
        GITHUB_RELEASE_TOKEN: "github-token",
        GITLAB_RELEASE_TOKEN: "gitlab-token",
        BU_CLI_RELEASE_REPO: "example/tool",
        CI_API_V4_URL: "https://gitlab.example.com/api/v4",
        CI_COMMIT_SHA: "0000000000000000000000000000000000000000",
        CI_COMMIT_TAG: TAG,
        CI_JOB_TOKEN: "job-token",
        CI_PROJECT_ID: "1",
        ...env,
      },
    });
    const after = JSON.parse(readFileSync(statePath, "utf8")) as State;
    return { status: result.status, stderr: result.stderr, ...after };
  };
  return { run };
};

const digestOf = (content: string) =>
  `sha256:${createHash("sha256").update(content).digest("hex")}`;

const githubWrites = (log: readonly string[]) =>
  log.filter((line) => line.includes("github.com") && !line.startsWith("curl GET "));

describe("publish-cli job", () => {
  const publish = scriptBlocks("publish-cli");

  it.runIf(canRun)(
    "keeps the release a draft until every file is on it, and a retry finishes it",
    () => {
      const { run } = setUp();

      const cutOff = run(publish, { CUT_OFF_UPLOAD: "better-update-linux-x64" });
      expect(cutOff.status).not.toBe(0);
      expect(cutOff.githubReleases).toMatchObject([{ tag_name: TAG, draft: true }]);

      const retried = run(publish);
      expect(retried).toMatchObject({ status: 0, stderr: "" });
      expect(retried.githubReleases).toMatchObject([
        { tag_name: TAG, draft: false, make_latest: "true" },
      ]);
      expect(retried.assets).toMatchObject([
        { name: "SHA256SUMS", state: "uploaded" },
        { name: "better-update-darwin-arm64", state: "uploaded", digest: digestOf("mac") },
        { name: "better-update-linux-x64", state: "uploaded", digest: digestOf("linux") },
      ]);
      const uploads = retried.log.filter((line) => line.includes("uploads.github.com"));
      expect(uploads).toHaveLength(1);
      expect(retried.links.map(({ name }) => name).toSorted()).toStrictEqual([
        "SHA256SUMS",
        "better-update-darwin-arm64",
        "better-update-linux-x64",
      ]);
    },
  );

  it.runIf(canRun)("changes nothing on GitHub when the release is already complete", () => {
    const { run } = setUp({
      // More than one page, so the lookup must reach the second.
      githubReleases: Array.from({ length: 100 }, (_, index) => ({
        id: 1000 + index,
        tag_name: `@better-update/cli@2.0.${index}`,
        draft: false,
      })),
    });
    expect(run(publish).status).toBe(0);

    const again = run(publish);
    expect(again).toMatchObject({ status: 0, stderr: "" });
    expect(githubWrites(again.log)).toStrictEqual([]);
  });

  // What an earlier build left on the release; this build's files differ from it.
  const olderBuild = ["SHA256SUMS", "better-update-darwin-arm64", "better-update-linux-x64"].map(
    (name, index) => ({
      id: 10 + index,
      name,
      state: "uploaded",
      digest: digestOf(`older ${name}`),
    }),
  );

  it.runIf(canRun)("leaves the files of a published release alone when a rebuild differs", () => {
    const { run } = setUp({
      lastId: 20,
      githubReleases: [{ id: 1, tag_name: TAG, draft: false }],
      assets: olderBuild,
    });
    const result = run(publish);
    expect(result).toMatchObject({ status: 0, stderr: "" });
    expect(githubWrites(result.log)).toStrictEqual([]);
    expect(result.assets).toStrictEqual(olderBuild);
  });

  it.runIf(canRun)("replaces only the cut-off file of a published release", () => {
    const [sums, mac, linux] = olderBuild;
    const { run } = setUp({
      lastId: 20,
      githubReleases: [{ id: 1, tag_name: TAG, draft: false }],
      assets: [sums!, mac!, { ...linux!, state: "starter", digest: null }],
    });
    const result = run(publish);
    expect(result).toMatchObject({ status: 0, stderr: "" });
    expect(githubWrites(result.log)).toStrictEqual([
      "curl DELETE https://api.github.com/repos/example/tool/releases/assets/12",
      "curl POST https://uploads.github.com/repos/example/tool/releases/1/assets?name=better-update-linux-x64",
    ]);
    expect(result.assets).toMatchObject([sums, mac, { state: "uploaded" }]);
  });

  it.runIf(canRun)("replaces the files of a draft when a rebuild differs", () => {
    const { run } = setUp({
      lastId: 20,
      githubReleases: [{ id: 1, tag_name: TAG, draft: true }],
      assets: olderBuild,
    });
    const result = run(publish);
    expect(result).toMatchObject({ status: 0, stderr: "" });
    expect(result.assets).toMatchObject([
      { name: "SHA256SUMS" },
      { name: "better-update-darwin-arm64", digest: digestOf("mac") },
      { name: "better-update-linux-x64", digest: digestOf("linux") },
    ]);
  });

  const cli = (version: string) => `@better-update/cli@${version}`;

  it.runIf(canRun).each([
    {
      title: "leaves latest on a newer published version",
      others: [{ tag_name: cli("1.2.4"), draft: false }],
      latest: "false",
    },
    {
      title: "compares versions as numbers",
      others: [{ tag_name: cli("1.10.0"), draft: false }],
      latest: "false",
    },
    {
      title: "takes latest from older, unpublished, pre-release and other releases",
      others: [
        { tag_name: "@better-update/server@9.0.0", draft: false },
        { tag_name: cli("1.3.0"), draft: false, prerelease: true },
        { tag_name: cli("1.2.4"), draft: true },
        { tag_name: cli("1.2.3-rc.1"), draft: false },
        { tag_name: cli("1.2.2"), draft: false },
      ],
      latest: "true",
    },
  ])("finishes a draft and $title", ({ others, latest }) => {
    const { run } = setUp({
      lastId: 20,
      githubReleases: [
        ...others.map((other, index) => ({ id: 2 + index, ...other })),
        { id: 1, tag_name: TAG, draft: true },
      ],
    });
    const result = run(publish);
    expect(result).toMatchObject({ status: 0, stderr: "" });
    expect(result.githubReleases).toMatchObject([
      ...others,
      { tag_name: TAG, draft: false, make_latest: latest },
    ]);
  });
});

describe("release job", () => {
  // Without the earlier steps, which install, build and run lerna.
  const release = scriptBlocks("release").filter((block) =>
    block.includes("git tag --points-at HEAD"),
  );
  const TAGS = `${TAG}\n@better-update/server@2.0.0\n@better-update/web@3.0.0\n`;
  const originPushes = TAGS.trim()
    .split("\n")
    .map((tag) => `git push origin refs/tags/${tag}`);

  it.runIf(canRun)(
    "puts every tag on origin and creates the Release when the mirror refuses the push",
    () => {
      const { run } = setUp();
      const result = run(release, { TAGS, REFUSING_REMOTE: "mirror" });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`mirror:${TAG}`);
      expect(result.log.slice(0, 4)).toStrictEqual([
        ...originPushes,
        `git push mirror refs/tags/${TAG}`,
      ]);
      expect(result.gitlabReleases).toStrictEqual([
        { tag_name: TAG, name: TAG, description: "## 1.2.3\n\n* a fix\n\n" },
      ]);
    },
  );

  it.runIf(canRun)("takes an existing Release as done", () => {
    const existing = { tag_name: TAG, description: "written by hand" };
    const { run } = setUp({ gitlabReleases: [existing] });
    const result = run(release, { TAGS });
    expect(result.status).toBe(0);
    expect(result.gitlabReleases).toStrictEqual([existing]);
  });

  it.runIf(canRun)("still tries the other tags, and names the one origin refused", () => {
    const { run } = setUp();
    const result = run(release, { TAGS, REFUSING_REMOTE: "origin" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("origin:@better-update/web@3.0.0");
    expect(result.log).toStrictEqual(expect.arrayContaining(originPushes));
  });
});
