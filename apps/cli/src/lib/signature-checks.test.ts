import { randomBytes } from "node:crypto";

import { parseSparklePrivateKey } from "./sparkle-signature";
import {
  parseTauriPrivateKey,
  parseTauriPublicKey,
  signTauriArchive,
  tauriKeysMatch,
  tauriPublicKeyText,
  verifyTauriSignature,
} from "./tauri-signature";
import { makeTauriKeyBox, TAURI_TEST_KEY_ID } from "./test-tauri-key";

const parseKey = (box: string) => {
  const key = parseTauriPrivateKey(box, "");
  if (typeof key === "string") {
    throw new TypeError(key);
  }
  return key;
};

const editLine = (signature: string, line: number, edit: (text: string) => string): string =>
  Buffer.from(
    Buffer.from(signature, "base64")
      .toString("utf8")
      .split("\n")
      .map((text, index) => (index === line ? edit(text) : text))
      .join("\n"),
  ).toString("base64");

const editBytes = (base64: string, edit: (bytes: Buffer) => Buffer): string =>
  edit(Buffer.from(base64, "base64")).toString("base64");

describe("Tauri key header", () => {
  it("refuses another algorithm, checksum or key encryption", () => {
    expect(parseTauriPrivateKey(makeTauriKeyBox({ algorithm: "Rs" }), "")).toMatch(
      /Unsupported Tauri key/u,
    );
    expect(parseTauriPrivateKey(makeTauriKeyBox({ checksum: "S2" }), "")).toMatch(
      /Unsupported Tauri key/u,
    );
    expect(parseTauriPrivateKey(makeTauriKeyBox({ kdf: "Ar" }), "")).toMatch(/key encryption/u);
  });

  it("needs both the id and the key to match the app's pubkey", () => {
    const key = parseKey(makeTauriKeyBox());
    const other = parseKey(makeTauriKeyBox());
    const publicKey = parseTauriPublicKey(tauriPublicKeyText(key));
    expect(publicKey && tauriKeysMatch(key, publicKey)).toBe(true);
    // Same id, another key; then the same key under another id.
    expect(publicKey && tauriKeysMatch(other, publicKey)).toBe(false);
    expect(publicKey && tauriKeysMatch(key, { ...publicKey, keyId: new Uint8Array(8) })).toBe(
      false,
    );
  });

  it("refuses a public key of the wrong length", () => {
    const short = Buffer.concat([Buffer.from("Ed"), TAURI_TEST_KEY_ID, Buffer.alloc(31)]).toString(
      "base64",
    );
    expect(parseTauriPublicKey(`untrusted comment: x\n${short}\n`)).toBeUndefined();
  });
});

describe("Tauri signature box", () => {
  const key = parseKey(makeTauriKeyBox());
  const data = Buffer.from("archive");
  const signature = signTauriArchive(key, data, { fileName: "a", version: "1.0.0", timestamp: 1 });

  it("rejects another key id and the legacy, unhashed algorithm", () => {
    expect(verifyTauriSignature(key, data, signature).valid).toBe(true);
    const otherId = editLine(signature, 1, (text) =>
      editBytes(text, (bytes) =>
        Buffer.concat([bytes.subarray(0, 2), Buffer.alloc(8), bytes.subarray(10)]),
      ),
    );
    expect(verifyTauriSignature(key, data, otherId).valid).toBe(false);
    const legacy = editLine(signature, 1, (text) =>
      editBytes(text, (bytes) => Buffer.concat([Buffer.from("Ed"), bytes.subarray(2)])),
    );
    expect(verifyTauriSignature(key, data, legacy).valid).toBe(false);
  });

  it("rejects a changed trusted comment", () => {
    const forged = editLine(signature, 2, (text) => text.replace("1.0.0", "9.0.0"));
    expect(verifyTauriSignature(key, data, forged).valid).toBe(false);
  });
});

describe(parseSparklePrivateKey, () => {
  it("does not repeat a rejected key in its message", () => {
    const wrongLength = randomBytes(64).toString("base64");
    expect(parseSparklePrivateKey(wrongLength)).not.toContain(wrongLength);
    expect(parseSparklePrivateKey(wrongLength)).toMatch(/decodes to 64 bytes/u);
    expect(parseSparklePrivateKey(`SECRET ${wrongLength}`)).not.toContain(wrongLength);
    expect(parseSparklePrivateKey(randomBytes(97).toString("base64"))).toBeTypeOf("string");
  });
});
