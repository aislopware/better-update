import { it } from "@effect/vitest";
import { Effect } from "effect";

import { quietServices } from "../lib/test-fake-tools";
import { resolveDeveloperIdCertificateId } from "./macos-developer-id";

import type { ApiClient } from "../services/api-client";

/** `it.effect` runs on a clock that starts at the epoch. */
const EXPIRED = "1969-06-01T00:00:00.000Z";
const VALID = "1975-06-01T00:00:00.000Z";

const cert = (id: string, validUntil: string, certificateType = "DEVELOPER_ID_APPLICATION") => ({
  id,
  certificateType,
  validUntil,
  serialNumber: `SERIAL-${id}`,
  developerIdIdentifier: null,
  appleTeamId: "team-row",
});

const apiWith = (certs: readonly ReturnType<typeof cert>[]) =>
  ({
    appleDistributionCertificates: { list: () => Effect.succeed({ items: certs }) },
    appleTeams: { list: () => Effect.succeed({ items: [] }) },
  }) as unknown as ApiClient;

const resolve = (certs: readonly ReturnType<typeof cert>[], id?: string) =>
  resolveDeveloperIdCertificateId(apiWith(certs), id).pipe(Effect.provide(quietServices));

describe(resolveDeveloperIdCertificateId, () => {
  it.effect("uses the one valid certificate left after a renewal", () =>
    Effect.gen(function* () {
      expect(yield* resolve([cert("old", EXPIRED), cert("new", VALID)])).toBe("new");
    }),
  );

  it.effect("says when every certificate has expired", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(resolve([cert("old", EXPIRED)]));
      expect(error.message).toContain("has expired (old on 1969-06-01)");
    }),
  );

  it.effect("refuses an expired certificate named by id", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(resolve([cert("old", EXPIRED), cert("new", VALID)], "old"));
      expect(error.message).toContain("certificate old expired on 1969-06-01");
    }),
  );

  it.effect("lists several valid ones and what picks one when it cannot ask", () =>
    Effect.gen(function* () {
      const certs = [cert("one", VALID), cert("two", VALID)];
      const error = yield* Effect.flip(resolve(certs));
      expect(error._tag).toBe("CredentialValidationError");
      expect(error.message).toContain('"macos.certificateId"');
      expect(error.message).toContain("- one:");
      expect(error.message).toContain("- two:");
      expect(yield* resolve(certs, "two")).toBe("two");
    }),
  );

  it.effect("refuses a certificate of another kind", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(resolve([cert("store", VALID, "DISTRIBUTION")], "store"));
      expect(error.message).toContain("is a DISTRIBUTION certificate");
    }),
  );
});
