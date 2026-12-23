import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect } from "effect";

import { UpdatePublishError } from "./exit-codes";
import { loadSignedPublishPayloads } from "./signed-payloads";

import type { Platform } from "./build-profile";
import type { SignedPayloadFileSet } from "./signed-payloads";

// A signed publish either has every payload it needs or stops: it never goes
// on unsigned, half signed, or with files the user gave for something else.

const NONE = {
  manifestBodyFile: undefined,
  signatureFile: undefined,
  certificateChainFile: undefined,
} satisfies SignedPayloadFileSet;

let dir = "";
const files = (name: string): SignedPayloadFileSet => ({
  manifestBodyFile: path.join(dir, `${name}.json`),
  signatureFile: path.join(dir, `${name}.sig`),
  certificateChainFile: path.join(dir, `${name}.pem`),
});

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "signed-gates-"));
  for (const name of ["ios", "android"]) {
    writeFileSync(path.join(dir, `${name}.json`), `{"name":"${name}"}\n`);
    writeFileSync(path.join(dir, `${name}.sig`), `sig-${name}\n`);
    writeFileSync(path.join(dir, `${name}.pem`), `chain-${name}\n`);
  }
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const load = (params: {
  readonly platforms: readonly Platform[];
  readonly globalFiles?: SignedPayloadFileSet;
  readonly platformFiles?: Partial<Record<Platform, SignedPayloadFileSet>>;
}) =>
  loadSignedPublishPayloads({
    globalFiles: NONE,
    platformFiles: { ios: NONE, android: NONE },
    ...params,
    makeError: (message) => new UpdatePublishError({ message }),
  }).pipe(Effect.provide(NodeFileSystem.layer));

const PARTS = ["manifestBodyFile", "signatureFile", "certificateChainFile"] as const;

describe(loadSignedPublishPayloads, () => {
  it.effect("without any file the publish is unsigned", () =>
    Effect.gen(function* () {
      expect(yield* load({ platforms: ["ios", "android"] })).toStrictEqual({});
    }),
  );

  for (const part of PARTS) {
    it.effect(`refuses a set that lacks ${part}`, () =>
      Effect.gen(function* () {
        const set = { ...files("ios"), [part]: undefined };
        for (const params of [
          { platforms: ["ios"], globalFiles: set },
          { platforms: ["ios"], platformFiles: { ios: set, android: NONE } },
        ] as const) {
          const error = yield* Effect.flip(load(params));
          expect(error.message).toContain("complete triplet");
        }
      }),
    );

    it.effect(`refuses a set that has only ${part}`, () =>
      Effect.gen(function* () {
        const set = { ...NONE, [part]: files("ios")[part] };
        const error = yield* Effect.flip(
          load({ platforms: ["ios"], platformFiles: { ios: set, android: NONE } }),
        );
        expect(error.message).toContain("complete triplet");
      }),
    );
  }

  it.effect("refuses files for a platform that is not published", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        load({
          platforms: ["ios"],
          platformFiles: { ios: files("ios"), android: files("android") },
        }),
      );
      expect(error.message).toContain("non-targeted platform(s): android");
    }),
  );

  it.effect("refuses to sign one of the two published platforms only", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        load({
          platforms: ["ios", "android"],
          platformFiles: { ios: files("ios"), android: NONE },
        }),
      );
      expect(error.message).toContain("requires a signed payload for android");
    }),
  );

  it.effect("takes the generic files for the only platform", () =>
    Effect.gen(function* () {
      expect(yield* load({ platforms: ["android"], globalFiles: files("android") })).toStrictEqual({
        android: {
          manifestBody: '{"name":"android"}\n',
          signature: "sig-android",
          certificateChain: "chain-android",
        },
      });
    }),
  );
});
