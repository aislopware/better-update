import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { TestConsole } from "effect/testing";

import { makeOutputModeLayer } from "../lib/output-mode";
import { saveSubmitProfileAscApiKeyId } from "./asc-key-resolve";

describe(saveSubmitProfileAscApiKeyId, () => {
  it.effect("reports an eas.json it could not update, and leaves it alone", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "bu-asc-key-"));
    const filePath = path.join(dir, "eas.json");
    writeFileSync(filePath, "{not json");
    return Effect.gen(function* () {
      yield* saveSubmitProfileAscApiKeyId(dir, "production", "key-1");
      expect((yield* TestConsole.logLines).join("\n")).toContain(
        "could not write ascApiKeyId to eas.json",
      );
      expect(readFileSync(filePath, "utf8")).toBe("{not json");
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          rmSync(dir, { recursive: true, force: true });
        }),
      ),
      Effect.provide(Layer.mergeAll(NodeServices.layer, makeOutputModeLayer(false))),
    );
  });
});
