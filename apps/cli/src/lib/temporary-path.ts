import { randomBytes } from "node:crypto";
import path from "node:path";

/**
 * A new file name in the folder of `target`, for content that is renamed to `target`
 * once it is complete. Not made from the target's own name, which may already have the
 * 255 bytes that a file name can have. The folder is joined as text, because `path.join`
 * would drop a `..` that has to be taken from the real parent of a symlink.
 */
export const temporaryBeside = (target: string, extension: "partial" | "tmp"): string =>
  `${path.dirname(target)}${path.sep}.better-update-${randomBytes(8).toString("hex")}.${extension}`;
