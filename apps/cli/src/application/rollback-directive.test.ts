import { createVerify } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { buildRollbackDirectiveBody } from "@better-update/expo-protocol";
import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect } from "effect";

import { UpdateRollbackError } from "../lib/exit-codes";
import { makeKeypairAndCert } from "../lib/test-code-signing";
import { resolveRollbackDirective } from "./rollback-directive";

import type { ExpoConfig } from "../lib/expo-config";
import type { RollbackDirectiveOptions } from "./rollback-directive";

const COMMIT_TIME = "2026-05-06T14:00:00.000Z";
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "rollback-directive-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const file = (name: string, content: string) => {
  const target = path.join(dir, name);
  writeFileSync(target, content);
  return target;
};

const resolve = (options: Partial<RollbackDirectiveOptions>, updates?: ExpoConfig["updates"]) =>
  resolveRollbackDirective({
    options: {
      commitTime: undefined,
      directiveBodyFile: undefined,
      signatureFile: undefined,
      certificateChainFile: undefined,
      privateKeyPath: undefined,
      ...options,
    },
    expoConfig: { name: "App", slug: "app", updates } as ExpoConfig,
    projectRoot: dir,
  }).pipe(Effect.provide(NodeServices.layer));

/** The three files of a rollback signed elsewhere, around `directiveBody`. */
const signedFiles = (directiveBody: string) => ({
  directiveBodyFile: file("directive.json", directiveBody),
  signatureFile: file("signature.txt", 'sig="abc", keyid="main"\n'),
  certificateChainFile: file("chain.pem", "CHAIN\n"),
});

const refused = (options: Partial<RollbackDirectiveOptions>) =>
  resolve(options).pipe(
    Effect.flip,
    Effect.map((error) => {
      expect(error).toBeInstanceOf(UpdateRollbackError);
      return error.message;
    }),
  );

describe(resolveRollbackDirective, () => {
  it.effect("sends the bytes that were signed elsewhere unchanged", () =>
    Effect.gen(function* () {
      const directiveBody = `${buildRollbackDirectiveBody(COMMIT_TIME)}\n`;
      const signed = {
        directiveBody,
        signature: 'sig="abc", keyid="main"',
        certificateChain: "CHAIN",
      };
      const files = signedFiles(directiveBody);
      expect(yield* resolve(files)).toStrictEqual(signed);
      expect(yield* resolve({ ...files, commitTime: COMMIT_TIME })).toStrictEqual(signed);
    }),
  );

  it.effect("refuses a --commit-time that the signed body does not carry", () =>
    Effect.gen(function* () {
      const files = signedFiles(buildRollbackDirectiveBody(COMMIT_TIME));
      const message = yield* refused({ ...files, commitTime: "2026-05-07T14:00:00.000Z" });
      expect(message).toContain("must match");
    }),
  );

  it.effect.each(["directiveBodyFile", "signatureFile", "certificateChainFile"] as const)(
    "refuses signed inputs without %s",
    (missing) =>
      Effect.gen(function* () {
        const files = signedFiles(buildRollbackDirectiveBody(COMMIT_TIME));
        expect(yield* refused({ ...files, [missing]: undefined })).toContain("together");
      }),
  );

  it.effect("refuses the two ways to sign at once", () =>
    Effect.gen(function* () {
      const files = signedFiles(buildRollbackDirectiveBody(COMMIT_TIME));
      const message = yield* refused({ ...files, privateKeyPath: file("key.pem", "KEY") });
      expect(message).toContain("cannot be combined");
    }),
  );

  it.effect.each([
    ["no JSON", "{"],
    ["no object", "[]"],
    [
      "another directive",
      JSON.stringify({ type: "noUpdateAvailable", parameters: { commitTime: COMMIT_TIME } }),
    ],
    ["no parameters", JSON.stringify({ type: "rollBackToEmbedded" })],
    ["a time no device can parse", buildRollbackDirectiveBody("2026-05-06T14:00:00Z")],
  ] as const)("refuses a signed body with %s", ([, directiveBody]) =>
    Effect.gen(function* () {
      expect(yield* refused(signedFiles(directiveBody))).toContain("directiveBody");
    }),
  );

  it.effect("signs with the private key and the app's certificate", () =>
    Effect.gen(function* () {
      const { certificatePem, privateKeyPem } = makeKeypairAndCert();
      file("cert.pem", certificatePem);
      const privateKeyPath = file("key.pem", privateKeyPem);
      const options = { privateKeyPath, commitTime: "2026-05-06T16:00:00+02:00" };

      expect(yield* refused(options)).toContain("codeSigningCertificate");
      const directive = yield* resolve(options, {
        codeSigningCertificate: "./cert.pem",
        codeSigningMetadata: { keyid: "main", alg: "rsa-v1_5-sha256" },
      });
      expect(directive?.directiveBody).toBe(buildRollbackDirectiveBody(COMMIT_TIME));
      expect(directive?.certificateChain).toBe(certificatePem);
      const signature = /sig="(?<sig>[^"]+)"/u.exec(directive?.signature ?? "")?.groups?.["sig"];
      expect(
        createVerify("RSA-SHA256")
          .update(directive?.directiveBody ?? "")
          .verify(certificatePem, signature ?? "", "base64"),
      ).toBe(true);
    }),
  );

  it.effect("leaves the time to the server, unless one is given", () =>
    Effect.gen(function* () {
      expect(yield* resolve({})).toBeUndefined();
      expect(yield* resolve({ commitTime: "2026-05-06T14:00:00Z" })).toMatchObject({
        directiveBody: buildRollbackDirectiveBody(COMMIT_TIME),
        signature: undefined,
      });
      expect(yield* refused({ commitTime: "yesterday" })).toContain("commitTime");
    }),
  );
});
