import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { it } from "@effect/vitest";
import { Effect } from "effect";

import { PlistError } from "./exit-codes";
import { buildPlistXml, decodePlist, readPlistFile } from "./plist";

const xml = buildPlistXml({ CFBundleIdentifier: "com.example.app" });
const truncated = Buffer.from("bplist00\u0001\u0002\u0003", "latin1");

describe(decodePlist, () => {
  it.effect("decodes an XML plist", () =>
    Effect.gen(function* () {
      const decoded = yield* decodePlist(Buffer.from(xml), "Info.plist");
      expect(decoded["CFBundleIdentifier"]).toBe("com.example.app");
    }),
  );

  it.effect("fails with a PlistError naming the source of a malformed binary plist", () =>
    Effect.gen(function* () {
      const error = yield* decodePlist(truncated, "/build/Info.plist").pipe(Effect.flip);
      expect(error).toBeInstanceOf(PlistError);
      expect(error.message).toMatch(/^Could not parse \/build\/Info\.plist: /u);
    }),
  );
});

describe(readPlistFile, () => {
  it.effect("fails with a PlistError naming a missing file and a malformed one", () =>
    Effect.gen(function* () {
      const dir = yield* Effect.promise(async () => mkdtemp(path.join(tmpdir(), "bu-plist-")));
      const missing = path.join(dir, "missing.plist");
      const malformed = path.join(dir, "malformed.plist");
      yield* Effect.promise(async () => writeFile(malformed, truncated));

      const readError = yield* readPlistFile(missing).pipe(Effect.flip);
      expect(readError).toBeInstanceOf(PlistError);
      expect(readError.message).toContain(`Could not read ${missing}: `);
      const parseError = yield* readPlistFile(malformed).pipe(Effect.flip);
      expect(parseError.message).toContain(`Could not parse ${malformed}: `);
    }),
  );
});
