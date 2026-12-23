import { execFileSync } from "node:child_process";
import {
  chmodSync,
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

import { it } from "@effect/vitest";
import { Effect, Fiber } from "effect";

import { commitStagingSnapshot, initGitRepo, quoteFastImportPath } from "./staging-snapshot";

const gitStatus = (dir: string): string =>
  execFileSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" });

const git = (dir: string, args: readonly string[]): string =>
  execFileSync("git", [...args], { cwd: dir, encoding: "utf8" });

const reflogSubjects = (dir: string): readonly string[] =>
  git(dir, ["reflog", "--format=%gs"])
    .split("\n")
    .filter((line) => line !== "");

const makeDir = (prefix: string): string => realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));

const dispose = (dir: string): void => {
  rmSync(dir, { recursive: true, force: true });
};

/**
 * Put a `git` on PATH that runs `body` first, with `$real` naming the real one,
 * and passes on what `body` does not end itself.
 */
const shimGit = (dir: string, body: string): void => {
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  writeFileSync(path.join(dir, "git"), `#!/bin/sh\nreal='${real}'\n${body}\nexec "$real" "$@"\n`);
  chmodSync(path.join(dir, "git"), 0o755);
  vi.stubEnv("PATH", `${dir}${path.delimiter}${process.env["PATH"] ?? ""}`);
};

const isRunning = (pid: number): boolean => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

const waitForFile = (file: string) =>
  Effect.promise(async () =>
    vi.waitFor(
      () => {
        const content = readFileSync(file, "utf8").trim();
        expect(content).not.toBe("");
        return content;
      },
      { timeout: 4000 },
    ),
  );

describe("interrupted while git runs", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // Git would put the directory back after the build's scope has removed it.
  it.effect("initGitRepo ends only once git has", () =>
    Effect.gen(function* () {
      const root = makeDir("staging-init-interrupt-");
      const bin = makeDir("staging-init-bin-");
      try {
        shimGit(bin, `echo $$ > '${bin}/started'; sleep 0.3; "$real" "$@"; exit $?`);
        const init = yield* Effect.forkChild(initGitRepo(root));
        yield* waitForFile(path.join(bin, "started"));
        yield* Fiber.interrupt(init);
        expect(existsSync(path.join(root, ".git", "HEAD"))).toBe(true);
      } finally {
        dispose(root);
        dispose(bin);
      }
    }),
  );

  it.effect("commitStagingSnapshot stops git and starts no other", () =>
    Effect.gen(function* () {
      const root = makeDir("staging-commit-interrupt-");
      const bin = makeDir("staging-commit-bin-");
      try {
        execFileSync("git", ["init", "-q", root]);
        writeFileSync(path.join(root, "App.tsx"), "x\n");
        shimGit(
          bin,
          `echo "$*" >> '${bin}/calls'
          case "$*" in *fast-import*) echo $$ > '${bin}/pid'; exec sleep 30 ;; esac`,
        );
        const commit = yield* Effect.forkChild(commitStagingSnapshot(root));
        const pid = Number(yield* waitForFile(path.join(bin, "pid")));
        yield* Fiber.interrupt(commit);
        expect(isRunning(pid)).toBe(false);
        expect(readFileSync(path.join(bin, "calls"), "utf8")).not.toMatch(/ add |^status/mu);
      } finally {
        dispose(root);
        dispose(bin);
      }
    }),
  );
});

describe(quoteFastImportPath, () => {
  it("always quotes, escaping quotes, backslashes and control characters", () => {
    expect(quoteFastImportPath("src/App.tsx")).toBe('"src/App.tsx"');
    expect(quoteFastImportPath(String.raw`a "b"\c`)).toBe(String.raw`"a \"b\"\\c"`);
    expect(quoteFastImportPath("line\nbreak\ttab")).toBe(String.raw`"line\012break\011tab"`);
    expect(quoteFastImportPath("ünïcode/文件.txt")).toBe('"ünïcode/文件.txt"');
  });
});

describe(commitStagingSnapshot, () => {
  it.effect("makes a freshly init'd, all-untracked tree read clean (BU-5)", () =>
    Effect.gen(function* () {
      const root = makeDir("staging-commit-");
      try {
        // Mirror staging: a fresh `git init` with copied source but no commit.
        execFileSync("git", ["init", "-q", root]);
        writeFileSync(path.join(root, "App.tsx"), "export default null;\n");
        writeFileSync(path.join(root, ".gitignore"), "node_modules\n");
        mkdirSync(path.join(root, "node_modules"), { recursive: true });
        writeFileSync(path.join(root, "node_modules", "dep.js"), "module.exports = {};\n");

        // This is the dirty state Expo's prebuild git check reads as "dirty"
        // and prompts on (untracked App.tsx + .gitignore).
        expect(gitStatus(root).trim()).not.toBe("");

        yield* commitStagingSnapshot(root);

        // After the snapshot commit the tree reads clean, so `expo prebuild`'s
        // `git status --porcelain` returns empty and it never prompts.
        expect(gitStatus(root).trim()).toBe("");
      } finally {
        dispose(root);
      }
    }),
  );

  it.effect("does not track gitignored paths into the snapshot", () =>
    Effect.gen(function* () {
      const root = makeDir("staging-commit-ignore-");
      try {
        execFileSync("git", ["init", "-q", root]);
        writeFileSync(path.join(root, ".gitignore"), "node_modules\nios/\n");
        writeFileSync(path.join(root, "index.js"), "1;\n");
        mkdirSync(path.join(root, "ios"), { recursive: true });
        writeFileSync(path.join(root, "ios", "Podfile"), "platform :ios\n");

        yield* commitStagingSnapshot(root);

        const tracked = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" });
        expect(tracked).toContain("index.js");
        // Gitignored native dir stays untracked, so a later `expo prebuild`
        // regenerating ios/ never shows up as a dirty change.
        expect(tracked).not.toContain("ios/Podfile");
      } finally {
        dispose(root);
      }
    }),
  );

  it.effect("records modes, symlinks and awkward names exactly as `git add` would", () =>
    Effect.gen(function* () {
      const root = makeDir("staging-commit-modes-");
      try {
        execFileSync("git", ["init", "-q", root]);
        mkdirSync(path.join(root, "android"), { recursive: true });
        writeFileSync(path.join(root, "android", "gradlew"), "#!/bin/sh\n");
        chmodSync(path.join(root, "android", "gradlew"), 0o755);
        writeFileSync(path.join(root, 'a "quoted" name.txt'), "q\n");
        writeFileSync(path.join(root, "line\nbreak.txt"), "n\n");
        symlinkSync("android/gradlew", path.join(root, "link"));

        yield* commitStagingSnapshot(root);

        expect(gitStatus(root)).toBe("");
        expect(git(root, ["log", "--format=%s"]).trim()).toBe("better-update staging snapshot");
        // Committed by fast-import, not by the `git add` + commit fallback.
        expect(reflogSubjects(root)).toStrictEqual(["fast-import"]);
        const entries = git(root, ["ls-files", "-s", "-z"])
          .split("\0")
          .filter((line) => line !== "")
          .map((line) => {
            const [meta = "", file = ""] = line.split("\t");
            return [file, meta.split(" ")[0]] as const;
          });
        expect(Object.fromEntries(entries)).toStrictEqual({
          'a "quoted" name.txt': "100644",
          "android/gradlew": "100755",
          "line\nbreak.txt": "100644",
          link: "120000",
        });
      } finally {
        dispose(root);
      }
    }),
  );

  it.effect("commits files that git's clean filters rewrite, so the tree still reads clean", () =>
    Effect.gen(function* () {
      const root = makeDir("staging-commit-eol-");
      try {
        execFileSync("git", ["init", "-q", root]);
        // fast-import stores the CRLF bytes as-is; `text eol=lf` makes git see
        // the file as modified until `git add` stores the normalized blob.
        writeFileSync(path.join(root, ".gitattributes"), "*.txt text eol=lf\n");
        writeFileSync(path.join(root, "notes.txt"), "one\r\ntwo\r\n");
        writeFileSync(path.join(root, "plain.js"), "1;\n");

        yield* commitStagingSnapshot(root);

        expect(gitStatus(root)).toBe("");
        expect(git(root, ["ls-files"]).split("\n")).toContain("notes.txt");
        // fast-import ran, then the fallback commit picked up the rewritten file.
        expect(reflogSubjects(root)).toStrictEqual([
          "commit: better-update staging snapshot",
          "fast-import",
        ]);
      } finally {
        dispose(root);
      }
    }),
  );

  describe("next to a repository of the user", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    const userRepository = (): string => {
      const repo = makeDir("staging-user-repo-");
      execFileSync("git", ["init", "-q", repo]);
      writeFileSync(path.join(repo, "work.txt"), "uncommitted\n");
      return repo;
    };

    it.effect("commits nothing to a repository above a directory that has none", () =>
      Effect.gen(function* () {
        const repo = userRepository();
        try {
          const nested = path.join(repo, "nested");
          mkdirSync(nested);
          writeFileSync(path.join(nested, "App.tsx"), "1;\n");

          yield* commitStagingSnapshot(nested);

          expect(git(repo, ["for-each-ref"])).toBe("");
          expect(git(repo, ["ls-files"])).toBe("");
        } finally {
          dispose(repo);
        }
      }),
    );

    it.effect("stays in the staging repo when a git hook started the build", () =>
      Effect.gen(function* () {
        const repo = userRepository();
        const root = makeDir("staging-commit-hook-");
        try {
          writeFileSync(path.join(root, "App.tsx"), "1;\n");
          vi.stubEnv("GIT_DIR", path.join(repo, ".git"));
          vi.stubEnv("GIT_INDEX_FILE", path.join(repo, ".git", "index"));

          yield* initGitRepo(root);
          yield* commitStagingSnapshot(root);
          vi.unstubAllEnvs();

          expect(git(repo, ["for-each-ref"])).toBe("");
          expect(git(repo, ["ls-files"])).toBe("");
          expect(gitStatus(root)).toBe("");
          expect(git(root, ["ls-files"])).toBe("App.tsx\n");
        } finally {
          dispose(repo);
          dispose(root);
        }
      }),
    );
  });

  describe("when fast-import cannot finish", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it.effect("falls back to `git add` when git dies while the tree is streamed", () =>
      Effect.gen(function* () {
        const root = makeDir("staging-commit-dies-");
        const bin = makeDir("staging-commit-bin-");
        try {
          execFileSync("git", ["init", "-q", root]);
          // More files than one read batch and more bytes than a pipe holds.
          for (let index = 0; index < 200; index += 1) {
            writeFileSync(path.join(root, `file-${String(index)}.txt`), "x".repeat(16_384));
          }
          shimGit(bin, 'case "$*" in *fast-import*) head -c 1000 >/dev/null; exit 128 ;; esac');

          yield* commitStagingSnapshot(root);

          expect(gitStatus(root)).toBe("");
          expect(reflogSubjects(root)).toStrictEqual([
            "commit (initial): better-update staging snapshot",
          ]);
        } finally {
          dispose(root);
          dispose(bin);
        }
      }),
    );

    it.effect("ends git and falls back when a listed file has gone", () =>
      Effect.gen(function* () {
        const root = makeDir("staging-commit-gone-");
        const bin = makeDir("staging-commit-bin-");
        try {
          execFileSync("git", ["init", "-q", root]);
          writeFileSync(path.join(root, "kept.txt"), "x\n");
          shimGit(
            bin,
            `case "$*" in
              *fast-import*) echo $$ > '${bin}/pid' ;;
              *ls-files*) "$real" "$@"; printf 'gone.txt\\0'; exit 0 ;;
            esac`,
          );

          yield* commitStagingSnapshot(root);

          expect(isRunning(Number(readFileSync(path.join(bin, "pid"), "utf8")))).toBe(false);
          vi.unstubAllEnvs();
          expect(gitStatus(root)).toBe("");
          expect(git(root, ["ls-files"])).toBe("kept.txt\n");
          expect(reflogSubjects(root)).toStrictEqual([
            "commit (initial): better-update staging snapshot",
          ]);
        } finally {
          dispose(root);
          dispose(bin);
        }
      }),
    );
  });
});
