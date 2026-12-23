import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, FileSystem, PlatformError } from "effect";

import { readBuildProfile } from "./build-profile";
import {
  ensureDefaultBuildProfiles,
  listBuildProfileNames,
  readEasJsonRaw,
  readEasLinkedProjectId,
  readEasProjectType,
  readSubmitProfile,
  requireUsableEasJson,
  setSubmitProfileAscApiKeyId,
  setSubmitProfileAscAppId,
  writeEasJsonPatch,
} from "./eas-json";
import { ProjectNotLinkedError } from "./exit-codes";

const makeDir = (): { readonly dir: string; readonly dispose: () => void } => {
  const dir = mkdtempSync(nodePath.join(tmpdir(), "bu-eas-json-"));
  return { dir, dispose: () => rmSync(dir, { recursive: true, force: true }) };
};

const writeEas = (dir: string, value: unknown): void => {
  writeFileSync(nodePath.join(dir, "eas.json"), JSON.stringify(value));
};

const COMMENTED_EAS_JSON = `{
  // linked by hand
  "projectId": "proj_1",
  "submit": { "production": {} },
}
`;

/** Contents `writeEasJsonPatch` cannot write back without losing something. */
const UNFAITHFUL_CONTENTS: [string, string][] = [
  ["comments and a trailing comma", COMMENTED_EAS_JSON],
  ["a syntax error", "{not json"],
  ["a non-object", "[1]"],
  ["a number a JS number cannot hold", '{ "submit": { "appId": 7123456789012345678 } }'],
];

describe(readEasJsonRaw, () => {
  it.effect("accepts comments and trailing commas, as EAS does", () =>
    Effect.gen(function* () {
      const { dir, dispose } = makeDir();
      writeFileSync(nodePath.join(dir, "eas.json"), COMMENTED_EAS_JSON);
      const raw = yield* readEasJsonRaw(dir).pipe(Effect.ensuring(Effect.sync(dispose)));
      expect(raw).toStrictEqual({ projectId: "proj_1", submit: { production: {} } });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("returns undefined when eas.json is absent or invalid", () =>
    Effect.gen(function* () {
      const { dir, dispose } = makeDir();
      const absent = yield* readEasJsonRaw(dir);
      writeFileSync(nodePath.join(dir, "eas.json"), "{not json");
      const invalid = yield* readEasJsonRaw(dir).pipe(Effect.ensuring(Effect.sync(dispose)));
      expect(absent).toBeUndefined();
      expect(invalid).toBeUndefined();
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe(writeEasJsonPatch, () => {
  it.effect("creates eas.json and preserves unknown keys on later patches", () => {
    const { dir, dispose } = makeDir();
    return Effect.gen(function* () {
      yield* writeEasJsonPatch(dir, { projectId: "proj_1" });
      writeEas(dir, { projectId: "proj_1", build: { production: {} }, custom: "kept" });
      const filePath = yield* writeEasJsonPatch(dir, { projectId: "proj_2" });
      const written: unknown = JSON.parse(readFileSync(filePath, "utf8"));
      expect(written).toStrictEqual({
        projectId: "proj_2",
        build: { production: {} },
        custom: "kept",
      });
    }).pipe(Effect.ensuring(Effect.sync(dispose)), Effect.provide(NodeServices.layer));
  });
});

describe("eas.json on a full disk", () => {
  it.effect("keeps the old content and says why", () => {
    const { dir, dispose } = makeDir();
    writeEas(dir, { projectId: "proj_1" });
    const filePath = nodePath.join(dir, "eas.json");
    const before = readFileSync(filePath, "utf8");
    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const full = Object.assign(new Error("ENOSPC: no space left on device, write"), {
        code: "ENOSPC",
      });
      // Part of the content reaches the file before the disk is full.
      const writePart = (target: string) =>
        Effect.suspend(() => {
          writeFileSync(target, "{");
          return Effect.fail(
            PlatformError.systemError({
              _tag: "Unknown",
              module: "FileSystem",
              method: "writeFile",
              cause: full,
            }),
          );
        });
      const error = yield* writeEasJsonPatch(dir, { projectId: "proj_2" }).pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          writeFile: writePart,
          writeFileString: writePart,
        }),
        Effect.flip,
      );
      expect(error.message).toContain("no space left on device");
      expect(readFileSync(filePath, "utf8")).toBe(before);
      expect(readdirSync(dir)).toStrictEqual(["eas.json"]);
    }).pipe(Effect.ensuring(Effect.sync(dispose)), Effect.provide(NodeServices.layer));
  });
});

describe("eas.json that another program writes at the same time", () => {
  /** Has another program write `eas.json` right after each of our reads, up to `times`. */
  const withOtherWriter = (dir: string, times: number) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const filePath = nodePath.join(dir, "eas.json");
      let writes = 0;
      return {
        ...fs,
        writeFile: (...args: Parameters<typeof fs.writeFile>) =>
          Effect.suspend(() => {
            if (writes < times) {
              writes += 1;
              const current = JSON.parse(readFileSync(filePath, "utf8")) as object;
              writeEas(dir, { ...current, submit: { production: { ios: { writes } } } });
            }
            return fs.writeFile(...args);
          }),
      };
    });

  it.effect.each([
    ["writeEasJsonPatch", (dir: string) => writeEasJsonPatch(dir, { projectId: "proj_1" })],
    ["ensureDefaultBuildProfiles", (dir: string) => ensureDefaultBuildProfiles(dir)],
    [
      "setSubmitProfileAscApiKeyId",
      (dir: string) => setSubmitProfileAscApiKeyId(dir, "production", "KEY123"),
    ],
  ] as const)("%s keeps both changes", ([, change]) => {
    const { dir, dispose } = makeDir();
    writeEas(dir, { custom: "kept" });
    return Effect.gen(function* () {
      const fs = yield* withOtherWriter(dir, 1);
      const write: Effect.Effect<unknown, ProjectNotLinkedError, FileSystem.FileSystem> =
        change(dir);
      yield* write.pipe(Effect.provideService(FileSystem.FileSystem, fs));
      const written = yield* readEasJsonRaw(dir);
      expect(written).toMatchObject({
        custom: "kept",
        submit: { production: { ios: { writes: 1 } } },
      });
      // What this command itself added.
      expect(JSON.stringify(written)).toMatch(/proj_1|development|KEY123/u);
      expect(readdirSync(dir)).toStrictEqual(["eas.json"]);
    }).pipe(Effect.ensuring(Effect.sync(dispose)), Effect.provide(NodeServices.layer));
  });

  it.effect("gives up without a change when the other one never stops", () => {
    const { dir, dispose } = makeDir();
    writeEas(dir, { custom: "kept" });
    return Effect.gen(function* () {
      const fs = yield* withOtherWriter(dir, Infinity);
      const error = yield* writeEasJsonPatch(dir, { projectId: "proj_1" }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.flip,
      );
      expect(error).toBeInstanceOf(ProjectNotLinkedError);
      expect(error.message).toContain("another program keeps writing it");
      expect(yield* readEasJsonRaw(dir)).not.toHaveProperty("projectId");
      expect(readdirSync(dir)).toStrictEqual(["eas.json"]);
    }).pipe(Effect.ensuring(Effect.sync(dispose)), Effect.provide(NodeServices.layer));
  });
});

describe("eas.json that cannot be rewritten faithfully", () => {
  it.effect.each(UNFAITHFUL_CONTENTS)("writeEasJsonPatch refuses %s", ([, content]) => {
    const { dir, dispose } = makeDir();
    const filePath = nodePath.join(dir, "eas.json");
    writeFileSync(filePath, content);
    return Effect.gen(function* () {
      const error = yield* Effect.flip(writeEasJsonPatch(dir, { projectId: "proj_2" }));
      expect(error).toBeInstanceOf(ProjectNotLinkedError);
      expect(error.message).toContain('{"projectId":"proj_2"}');
      expect(readFileSync(filePath, "utf8")).toBe(content);
    }).pipe(Effect.ensuring(Effect.sync(dispose)), Effect.provide(NodeServices.layer));
  });

  it.effect.each(UNFAITHFUL_CONTENTS)("ensureDefaultBuildProfiles refuses %s", ([, content]) => {
    const { dir, dispose } = makeDir();
    const filePath = nodePath.join(dir, "eas.json");
    writeFileSync(filePath, content);
    return Effect.gen(function* () {
      const error = yield* Effect.flip(ensureDefaultBuildProfiles(dir));
      expect(error).toBeInstanceOf(ProjectNotLinkedError);
      expect(readFileSync(filePath, "utf8")).toBe(content);
    }).pipe(Effect.ensuring(Effect.sync(dispose)), Effect.provide(NodeServices.layer));
  });

  it.effect.each(UNFAITHFUL_CONTENTS)("setSubmitProfileAscApiKeyId refuses %s", ([, content]) => {
    const { dir, dispose } = makeDir();
    const filePath = nodePath.join(dir, "eas.json");
    writeFileSync(filePath, content);
    return Effect.gen(function* () {
      const error = yield* Effect.flip(setSubmitProfileAscApiKeyId(dir, "production", "key-1"));
      expect(error).toBeInstanceOf(ProjectNotLinkedError);
      expect(readFileSync(filePath, "utf8")).toBe(content);
    }).pipe(Effect.ensuring(Effect.sync(dispose)), Effect.provide(NodeServices.layer));
  });

  it.effect("writeEasJsonPatch refuses an eas.json it cannot read", () => {
    const { dir, dispose } = makeDir();
    mkdirSync(nodePath.join(dir, "eas.json"));
    return Effect.gen(function* () {
      const error = yield* Effect.flip(writeEasJsonPatch(dir, { projectId: "proj_2" }));
      expect(error).toBeInstanceOf(ProjectNotLinkedError);
      expect(error.message).toContain("Failed to read eas.json");
    }).pipe(Effect.ensuring(Effect.sync(dispose)), Effect.provide(NodeServices.layer));
  });

  it.effect("writeEasJsonPatch treats a blank file as empty", () => {
    const { dir, dispose } = makeDir();
    const filePath = nodePath.join(dir, "eas.json");
    writeFileSync(filePath, " \n");
    return Effect.gen(function* () {
      yield* writeEasJsonPatch(dir, { projectId: "proj_2" });
      expect(JSON.parse(readFileSync(filePath, "utf8"))).toStrictEqual({ projectId: "proj_2" });
    }).pipe(Effect.ensuring(Effect.sync(dispose)), Effect.provide(NodeServices.layer));
  });
});

describe(requireUsableEasJson, () => {
  it.effect.each([
    ["comments and a trailing comma", COMMENTED_EAS_JSON],
    ["a blank file", " \n"],
    ["no file", undefined],
  ] as const)("accepts %s", ([, content]) => {
    const { dir, dispose } = makeDir();
    if (content !== undefined) {
      writeFileSync(nodePath.join(dir, "eas.json"), content);
    }
    return requireUsableEasJson(dir).pipe(
      Effect.ensuring(Effect.sync(dispose)),
      Effect.provide(NodeServices.layer),
    );
  });

  it.effect.each([
    ["a syntax error", "{not json", "eas.json is not valid JSON"],
    ["a non-object", "[1]", "eas.json must be a JSON object"],
  ] as const)("refuses %s", ([, content, message]) => {
    const { dir, dispose } = makeDir();
    writeFileSync(nodePath.join(dir, "eas.json"), content);
    return Effect.gen(function* () {
      const error = yield* Effect.flip(requireUsableEasJson(dir));
      expect(error).toBeInstanceOf(ProjectNotLinkedError);
      expect(error.message).toContain(message);
    }).pipe(Effect.ensuring(Effect.sync(dispose)), Effect.provide(NodeServices.layer));
  });
});

describe(readEasLinkedProjectId, () => {
  it.effect("reads the top-level projectId extension key", () =>
    Effect.gen(function* () {
      const { dir, dispose } = makeDir();
      writeEas(dir, { projectId: "proj_1", build: { production: {} } });
      const id = yield* readEasLinkedProjectId(dir).pipe(Effect.ensuring(Effect.sync(dispose)));
      expect(id).toBe("proj_1");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("returns undefined for a missing or empty projectId", () =>
    Effect.gen(function* () {
      const { dir, dispose } = makeDir();
      writeEas(dir, { projectId: "", build: {} });
      const id = yield* readEasLinkedProjectId(dir).pipe(Effect.ensuring(Effect.sync(dispose)));
      expect(id).toBeUndefined();
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe(readEasProjectType, () => {
  it.effect("reads the top-level projectType extension key", () =>
    Effect.gen(function* () {
      const { dir, dispose } = makeDir();
      writeEas(dir, { projectType: "kmp" });
      const type = yield* readEasProjectType(dir).pipe(Effect.ensuring(Effect.sync(dispose)));
      expect(type).toBe("kmp");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe(readBuildProfile, () => {
  it.effect("resolves profiles (incl. generic fields) from eas.json", () =>
    Effect.gen(function* () {
      const { dir, dispose } = makeDir();
      writeEas(dir, {
        build: {
          production: {
            channel: "production",
            ios: { distribution: "app-store", workspace: "ios/App.xcworkspace" },
            android: { format: "aab", distribution: "play-store", module: "composeApp" },
          },
        },
      });
      const profile = yield* readBuildProfile(dir, "production").pipe(
        Effect.ensuring(Effect.sync(dispose)),
      );
      expect(profile.channel).toBe("production");
      expect(profile.ios?.workspace).toBe("ios/App.xcworkspace");
      expect(profile.android?.module).toBe("composeApp");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("fails with a missing-eas.json hint when the file is absent", () =>
    Effect.gen(function* () {
      const { dir, dispose } = makeDir();
      // A legacy better-update.json must NOT be read anymore.
      writeFileSync(
        nodePath.join(dir, "better-update.json"),
        JSON.stringify({ build: { production: { distribution: "store" } } }),
      );
      const result = yield* readBuildProfile(dir, "production").pipe(
        Effect.result,
        Effect.ensuring(Effect.sync(dispose)),
      );
      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure") {
        expect(result.failure.message).toContain("No eas.json found");
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("fails when eas.json is invalid JSON", () =>
    Effect.gen(function* () {
      const { dir, dispose } = makeDir();
      writeFileSync(nodePath.join(dir, "eas.json"), "{not json");
      const result = yield* readBuildProfile(dir, "production").pipe(
        Effect.result,
        Effect.ensuring(Effect.sync(dispose)),
      );
      expect(result._tag).toBe("Failure");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe(listBuildProfileNames, () => {
  it.effect("lists names from eas.json", () =>
    Effect.gen(function* () {
      const { dir, dispose } = makeDir();
      writeEas(dir, { build: { production: {}, preview: {} } });
      const names = yield* listBuildProfileNames(dir).pipe(Effect.ensuring(Effect.sync(dispose)));
      expect([...names].toSorted()).toStrictEqual(["preview", "production"]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("returns [] when no eas.json exists", () =>
    Effect.gen(function* () {
      const { dir, dispose } = makeDir();
      const names = yield* listBuildProfileNames(dir).pipe(Effect.ensuring(Effect.sync(dispose)));
      expect(names).toStrictEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe(readSubmitProfile, () => {
  it.effect("reads the submit profile from eas.json", () =>
    Effect.gen(function* () {
      const { dir, dispose } = makeDir();
      writeEas(dir, {
        build: { production: { distribution: "store" } },
        submit: { production: { ios: { appleId: "dev@acme.com" } } },
      });
      const submit = yield* readSubmitProfile(dir, "production").pipe(
        Effect.ensuring(Effect.sync(dispose)),
      );
      expect(submit.ios?.appleId).toBe("dev@acme.com");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe(setSubmitProfileAscApiKeyId, () => {
  it.effect("sets ios.ascApiKeyId while preserving the rest of eas.json", () =>
    Effect.gen(function* () {
      const { dir, dispose } = makeDir();
      writeEas(dir, {
        projectId: "proj-1",
        build: { production: { channel: "production" } },
        submit: {
          production: { ios: { appleId: "dev@acme.com" } },
          preview: { ios: { ascAppId: "999" } },
        },
      });
      yield* setSubmitProfileAscApiKeyId(dir, "production", "asc-key-1");
      const raw = JSON.parse(readFileSync(nodePath.join(dir, "eas.json"), "utf8")) as {
        projectId?: string;
        build?: { production?: { channel?: string } };
        submit?: {
          production?: { ios?: { ascApiKeyId?: string; appleId?: string } };
          preview?: { ios?: { ascAppId?: string } };
        };
      };
      dispose();
      expect(raw.submit?.production?.ios?.ascApiKeyId).toBe("asc-key-1");
      // existing fields + sibling profiles + top-level keys survive
      expect(raw.submit?.production?.ios?.appleId).toBe("dev@acme.com");
      expect(raw.submit?.preview?.ios?.ascAppId).toBe("999");
      expect(raw.projectId).toBe("proj-1");
      expect(raw.build?.production?.channel).toBe("production");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("creates the submit/profile/ios path when eas.json has none", () =>
    Effect.gen(function* () {
      const { dir, dispose } = makeDir();
      writeEas(dir, { build: { production: { channel: "production" } } });
      yield* setSubmitProfileAscApiKeyId(dir, "production", "asc-key-2");
      const profile = yield* readSubmitProfile(dir, "production");
      dispose();
      expect(profile.ios?.ascApiKeyId).toBe("asc-key-2");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe(setSubmitProfileAscAppId, () => {
  it.effect("sets ios.ascAppId while preserving the rest of eas.json", () =>
    Effect.gen(function* () {
      const { dir, dispose } = makeDir();
      writeEas(dir, {
        projectId: "proj-1",
        submit: {
          production: { ios: { ascApiKeyId: "asc-key-1" } },
          preview: { ios: { ascAppId: "111" } },
        },
      });
      yield* setSubmitProfileAscAppId(dir, "production", "6700000001");
      // The next run reads it back, although this file has no `build` section.
      const profile = yield* readSubmitProfile(dir, "production");
      expect(profile.ios?.ascAppId).toBe("6700000001");
      const raw = JSON.parse(readFileSync(nodePath.join(dir, "eas.json"), "utf8")) as {
        projectId?: string;
        submit?: {
          production?: { ios?: { ascAppId?: string; ascApiKeyId?: string } };
          preview?: { ios?: { ascAppId?: string } };
        };
      };
      dispose();
      expect(raw.submit?.production?.ios?.ascAppId).toBe("6700000001");
      // existing key + sibling profile + top-level keys survive
      expect(raw.submit?.production?.ios?.ascApiKeyId).toBe("asc-key-1");
      expect(raw.submit?.preview?.ios?.ascAppId).toBe("111");
      expect(raw.projectId).toBe("proj-1");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
