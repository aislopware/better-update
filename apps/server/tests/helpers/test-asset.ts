import { createHash } from "node:crypto";

const sha256 = (content: string) => createHash("sha256").update(content);

/**
 * One entry of `POST /api/assets/upload` as the CLI sends it: the hash covers
 * the content type and the file's own checksum, and the server refuses any
 * other. Spelled out here rather than imported, so a change to the shared
 * formula fails these tests instead of moving with it.
 */
export const testAsset = (
  content: string,
  { contentType = "application/javascript", fileExt = "js" } = {},
) => ({
  hash: sha256(`${contentType}\0${sha256(content).digest("hex")}`).digest("base64url"),
  contentType,
  fileExt,
  contentChecksum: sha256(content).digest("base64url"),
});
