import { Cause, Effect, Result } from "effect";

import { Conflict } from "../errors";
import { D1StatementError, d1RunWithUniqueCheck, trigramPhrase } from "./d1-helpers";

describe(d1RunWithUniqueCheck, () => {
  it("returns void on success", async () => {
    await expect(
      Effect.runPromise(d1RunWithUniqueCheck(async () => ({}), "unused")),
    ).resolves.toBeUndefined();
  });

  it("maps unique constraint errors to Conflict", async () => {
    const error = await Effect.runPromise(
      Effect.flip(
        d1RunWithUniqueCheck(async () => {
          throw new Error("UNIQUE constraint failed: branches.project_id, name");
        }, "Branch already exists"),
      ),
    );

    expect(error).toBeInstanceOf(Conflict);
    expect(error.message).toBe("Branch already exists");
  });

  it("dies with a tagged D1 statement error for non-unique failures", async () => {
    const cause = await Effect.runPromise(
      Effect.flip(
        Effect.sandbox(
          d1RunWithUniqueCheck(async () => {
            throw new Error("database unavailable");
          }, "unused"),
        ),
      ),
    );

    // v4 flattened `Cause`: `findDefect` returns the first defect as a `Result`
    // (success = found) instead of v3's `Cause.defects` iterable.
    const defect = Result.getOrUndefined(Cause.findDefect(cause));
    expect(defect).toBeInstanceOf(D1StatementError);
    expect((defect as D1StatementError)._tag).toBe("D1StatementError");
  });
});

describe(trigramPhrase, () => {
  it("quotes a term of three characters or more as literal text", () => {
    expect(trigramPhrase("abc")).toBe('"abc"');
    expect(trigramPhrase('5" OR *')).toBe('"5"" OR *"');
  });

  it("returns null for a term the trigram index cannot hold", () => {
    expect(trigramPhrase("ab")).toBeNull();
    // Two characters, though three UTF-16 units.
    expect(trigramPhrase("a🚀")).toBeNull();
    // FTS5 stops reading at a NUL, before the closing quote.
    expect(trigramPhrase("abc\0def")).toBeNull();
  });
});
