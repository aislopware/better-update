import { it } from "@effect/vitest";
import { Effect } from "effect";

import { makeOutputModeLayer } from "../../lib/output-mode";
import { displayRecipient } from "./vault-session";

const x25519 = `age1${"q".repeat(58)}`;
const postQuantum = `age1pq1${"q".repeat(1940)}abcdefghijkl`;

describe(displayRecipient, () => {
  it.effect("shortens a post-quantum recipient for humans", () =>
    Effect.gen(function* () {
      const shown = yield* displayRecipient(postQuantum);
      expect(shown).toBe(`age1pq1${"q".repeat(17)}…abcdefghijkl`);
    }).pipe(Effect.provide(makeOutputModeLayer(false))),
  );

  it.effect("keeps an X25519 recipient whole for humans", () =>
    Effect.gen(function* () {
      expect(yield* displayRecipient(x25519)).toBe(x25519);
    }).pipe(Effect.provide(makeOutputModeLayer(false))),
  );

  it.effect("keeps a post-quantum recipient whole in JSON mode", () =>
    Effect.gen(function* () {
      expect(yield* displayRecipient(postQuantum)).toBe(postQuantum);
    }).pipe(Effect.provide(makeOutputModeLayer(true))),
  );
});
