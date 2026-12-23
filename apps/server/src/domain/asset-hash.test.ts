import { spawnSync } from "node:child_process";
import path from "node:path";

import { it } from "@effect/vitest";
import { Effect } from "effect";

import { CryptoServiceLive } from "../cloudflare/crypto-service";
import { matchesAssetHash } from "./asset-hash";

// SHA-256 of "hello", and of `text/plain` + NUL + its hex digest. Literals, so a
// change to the formula fails here.
const contentChecksum = "LPJNul-wow4m6DsqxbninhsWHlwfp0JecwQzYpOLmCQ";
const asset = {
  hash: "RG1Eho7OoTdB5CEWuIQ9bzBuc2Fnzo3BG6zf2nkoE0Q",
  contentType: "text/plain",
  contentChecksum,
};

const cases = [
  { name: "the derived hash", asset, expected: true },
  { name: "another content type", asset: { ...asset, contentType: "text/html" }, expected: false },
  {
    name: "another file's checksum",
    asset: { ...asset, contentChecksum: "A".repeat(43) },
    expected: false,
  },
  {
    name: "a hash that is only the checksum",
    asset: { ...asset, hash: contentChecksum },
    expected: false,
  },
  {
    name: "a padded checksum",
    asset: { ...asset, contentChecksum: `${contentChecksum}=` },
    expected: false,
  },
  // The last character carries two unused bits: "R" decodes to the bytes of "Q".
  {
    name: "a non-canonical last character",
    asset: { ...asset, contentChecksum: `${contentChecksum.slice(0, -1)}R` },
    expected: false,
  },
  { name: "an empty checksum", asset: { ...asset, contentChecksum: "" }, expected: false },
  {
    name: "text that is no checksum",
    asset: { ...asset, contentChecksum: "no!" },
    expected: false,
  },
];

describe(matchesAssetHash, () => {
  it.effect.each(cases)("$name -> $expected", ({ asset: candidate, expected }) =>
    Effect.gen(function* () {
      expect(yield* matchesAssetHash(candidate)).toBe(expected);
    }).pipe(Effect.provide(CryptoServiceLive)),
  );
});

// Operators run this script before a deploy, so it must call a row valid only
// when the server does.
describe("scripts/check-asset-hashes.ts", () => {
  const script = path.resolve(import.meta.dirname, "../../../../scripts/check-asset-hashes.ts");
  const report = (rows: readonly (typeof asset)[]) => {
    const results = rows.map((row) => ({
      hash: row.hash,
      content_type: row.contentType,
      content_checksum: row.contentChecksum,
    }));
    const { status, stdout } = spawnSync("bun", [script], {
      input: JSON.stringify([{ results }]),
      encoding: "utf8",
    });
    return { status, counts: stdout.split("\n").filter((line) => /^\S/u.test(line)) };
  };

  it("groups the rows as the server judges them", () => {
    // The raw-hash row and the one without a checksum are the harmless old form.
    expect(report(cases.map((row) => row.asset))).toStrictEqual({
      status: 1,
      counts: ["valid: 1", "old form: 2", "bad: 5"],
    });
  });

  it.each(cases.filter(({ name }) => /padded|non-canonical/u.test(name)))(
    "fails on $name alone",
    ({ asset: row }) => {
      expect(report([row])).toStrictEqual({
        status: 1,
        counts: ["valid: 0", "old form: 0", "bad: 1"],
      });
    },
  );

  it("passes when no row is bad", () => {
    expect(report([asset])).toStrictEqual({
      status: 0,
      counts: ["valid: 1", "old form: 0", "bad: 0"],
    });
  });
});
