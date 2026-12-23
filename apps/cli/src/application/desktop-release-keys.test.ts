import { randomBytes } from "node:crypto";

import { it } from "@effect/vitest";
import { ed25519 } from "@noble/curves/ed25519.js";
import { Effect } from "effect";

import { InvalidArgumentError } from "../lib/exit-codes";
import { parseSparklePrivateKey, verifySparkleSignature } from "../lib/sparkle-signature";
import {
  parseTauriPrivateKey,
  tauriPublicKeyText,
  verifyTauriSignature,
} from "../lib/tauri-signature";
import { makeTauriKeyBox } from "../lib/test-tauri-key";
import { testCommandServices } from "../lib/test-vault";
import {
  sparkleSignature,
  TAURI_PRIVATE_KEY_ENV,
  tauriSignature,
  winSparkleSignature,
} from "./desktop-release-keys";

import type { ApiClient } from "../services/api-client";

const bytes = Buffer.from("archive");
const services = testCommandServices({
  projectRoot: "/",
  api: {} as unknown as ApiClient,
  privateKey: "",
});

type SignatureParams = Parameters<typeof tauriSignature>[0];

const paramsOf = (
  build: Readonly<Record<string, unknown>>,
  envVar: string,
  key: string | undefined,
): SignatureParams => ({
  build: { id: "build-1", ...build } as unknown as SignatureParams["build"],
  bytes,
  keyFile: undefined,
  setting: (name) => Effect.succeed(name === envVar ? key : undefined),
});

const refusal = <Success>(
  signing: Effect.Effect<Success, unknown, Effect.Services<ReturnType<typeof tauriSignature>>>,
) =>
  signing.pipe(
    Effect.flip,
    Effect.map((error) => {
      expect(error).toBeInstanceOf(InvalidArgumentError);
      return (error as InvalidArgumentError).message;
    }),
    Effect.provide(services),
  );

const seed = randomBytes(32);
const publicKey = Buffer.from(ed25519.getPublicKey(seed)).toString("base64");

describe.each([
  {
    name: "Sparkle",
    signWith: (key: string | undefined) =>
      sparkleSignature(
        paramsOf(
          { metadataJson: JSON.stringify({ macos: { sparklePublicKey: publicKey } }) },
          "SPARKLE_PRIVATE_KEY",
          key,
        ),
      ),
  },
  {
    name: "WinSparkle",
    signWith: (key: string | undefined) =>
      winSparkleSignature(
        paramsOf(
          { metadataJson: JSON.stringify({ windows: { winSparklePublicKey: publicKey } }) },
          "WINSPARKLE_PRIVATE_KEY",
          key,
        ),
      ),
  },
])("$name release signature", ({ signWith }) => {
  it.effect("signs with the key the app names", () =>
    Effect.gen(function* () {
      const signature = yield* signWith(seed.toString("base64")).pipe(Effect.provide(services));
      expect(verifySparkleSignature(publicKey, signature ?? "", bytes)).toBe(true);
    }),
  );

  it.effect("refuses another key, no key, and a corrupt expanded key", () =>
    Effect.gen(function* () {
      expect(yield* refusal(signWith(randomBytes(32).toString("base64")))).toContain(publicKey);
      expect(yield* refusal(signWith(undefined))).toContain("unsigned release would be rejected");
      // The public half is right, so only the check of the finished signature can tell.
      const corrupt = Buffer.concat([randomBytes(64), Buffer.from(publicKey, "base64")]).toString(
        "base64",
      );
      expect(parseSparklePrivateKey(corrupt)).toBeTypeOf("object");
      expect(yield* refusal(signWith(corrupt))).toContain("the key is corrupt");
    }),
  );
});

/** A key box and the `pubkey` text an app built for it embeds. */
const tauriKeyPair = (keyBox = makeTauriKeyBox()) => {
  const key = parseTauriPrivateKey(keyBox, "");
  if (typeof key === "string") {
    throw new TypeError(key);
  }
  return { keyBox, key, publicKey: tauriPublicKeyText(key) };
};

describe(tauriSignature, () => {
  const pair = tauriKeyPair();
  const signWith = (
    key: string | undefined,
    build: { readonly pubkey?: string; readonly appVersion?: string | null } = {},
  ) =>
    tauriSignature(
      paramsOf(
        {
          platform: "macos",
          appVersion: build.appVersion === undefined ? "1.2.3" : build.appVersion,
          artifact: { format: "tar.gz" },
          metadataJson: JSON.stringify({
            macos: { appName: "Example", tauriPublicKey: build.pubkey ?? pair.publicKey },
          }),
        },
        TAURI_PRIVATE_KEY_ENV,
        key,
      ),
    );

  it.effect("signs with the key the app names, for the version of the build", () =>
    Effect.gen(function* () {
      const signature = yield* signWith(pair.keyBox).pipe(Effect.provide(services));
      expect(verifyTauriSignature(pair.key, bytes, signature ?? "")).toStrictEqual({
        valid: true,
        signedVersion: "1.2.3",
      });
    }),
  );

  it.effect("refuses another key and no key", () =>
    Effect.gen(function* () {
      expect(yield* refusal(signWith(makeTauriKeyBox()))).toContain("is not the one");
      expect(yield* refusal(signWith(undefined))).toContain("only installs updates signed");
    }),
  );

  it.effect.each([null, "1.2", "build 7"])("refuses the version %j", (appVersion) =>
    Effect.gen(function* () {
      expect(yield* refusal(signWith(pair.keyBox, { appVersion }))).toContain("semver");
    }),
  );

  it.effect("refuses a key whose public half is another key's", () =>
    Effect.gen(function* () {
      const corrupt = tauriKeyPair(makeTauriKeyBox({ publicKey: pair.key.publicKey }));
      // The app names the public half, so only the check of the finished signature can tell.
      const message = yield* refusal(signWith(corrupt.keyBox, { pubkey: corrupt.publicKey }));
      expect(message).toContain("the key is corrupt");
    }),
  );
});
