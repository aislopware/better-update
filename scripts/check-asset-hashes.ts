/**
 * Reports which rows of the `assets` table do not match their own hash. Servers
 * before hash verification stored whatever a client declared, so such a row may
 * serve one publisher's content to another. SQLite has no SHA-256, hence a
 * script. It reads JSON on stdin, prints three groups and changes nothing:
 *
 *   valid     the hash is derived from the content type and the checksum, as
 *             the server checks it
 *   old form  the hash is only the checksum (early CLIs); harmless
 *   bad       neither: look at the updates that use the asset
 *
 *   bunx cf d1 query <database-id> \
 *     --sql 'SELECT hash, content_type, content_checksum FROM assets' > assets.json
 *   bun run check:asset-hashes < assets.json
 *
 * Accepts that output or a plain array of rows. Exits with 1 when a row is bad.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// By path: the root package does not depend on this one.
import { assetHashInput } from "../packages/expo-protocol/src/asset-hash";

interface AssetRow {
  readonly hash: string;
  readonly contentType: string;
  readonly contentChecksum: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The rows inside a plain array, or inside D1's `{ results }` envelopes at any depth. */
const collectRows = (value: unknown): readonly AssetRow[] => {
  if (Array.isArray(value)) {
    return value.flatMap(collectRows);
  }
  if (!isRecord(value)) {
    throw new Error("Expected JSON rows with hash, content_type and content_checksum");
  }
  const nested = value["results"] ?? value["result"];
  if (nested !== undefined) {
    return collectRows(nested);
  }
  const { hash, content_type: contentType, content_checksum: contentChecksum } = value;
  if (
    typeof hash !== "string" ||
    typeof contentType !== "string" ||
    typeof contentChecksum !== "string"
  ) {
    throw new Error(
      `Row without hash, content_type and content_checksum: ${JSON.stringify(value)}`,
    );
  }
  return [{ hash, contentType, contentChecksum }];
};

const SHA256_BYTES = 32;

/** The server's own rule, `matchesAssetHash`: the checksum must also be spelled canonically. */
const isValid = ({ hash, contentType, contentChecksum }: AssetRow): boolean => {
  // Lenient: this skips padding, stray bits and foreign characters, hence the re-encode.
  const digest = Buffer.from(contentChecksum, "base64url");
  if (digest.byteLength !== SHA256_BYTES || digest.toString("base64url") !== contentChecksum) {
    return false;
  }
  const input = assetHashInput({ contentType, contentSha256Hex: digest.toString("hex") });
  return createHash("sha256").update(input).digest("base64url") === hash;
};

const groupOf = (row: AssetRow): "valid" | "old form" | "bad" => {
  if (isValid(row)) {
    return "valid";
  }
  // The column was added with '' as its default, which servers read as "same as the hash".
  return row.contentChecksum === "" || row.contentChecksum === row.hash ? "old form" : "bad";
};

const groups = Object.groupBy(
  collectRows(JSON.parse(readFileSync(process.stdin.fd, "utf8"))),
  groupOf,
);
const { valid = [], "old form": oldForm = [], bad = [] } = groups;

console.log(`valid: ${String(valid.length)}`);
console.log(`old form: ${String(oldForm.length)}`);
oldForm.forEach((row) => {
  console.log(`  ${row.hash}  ${row.contentType}`);
});
console.log(`bad: ${String(bad.length)}`);
bad.forEach((row) => {
  console.log(`  ${row.hash}  ${row.contentType}  checksum ${row.contentChecksum}`);
});

process.exitCode = bad.length > 0 ? 1 : 0;
