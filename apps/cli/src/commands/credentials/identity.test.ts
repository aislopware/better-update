import { Conflict } from "@better-update/api";
import { it } from "@effect/vitest";
import { Effect } from "effect";

import { DEVICE_FILE, runCommandForTest } from "../../../tests/helpers/run-command";
import { makeOrg, runCredentials } from "../../../tests/helpers/vault-org";
import { AuthRequiredError } from "../../lib/exit-codes";
import { identityCommand } from "./identity";

import type { ApiClient } from "../../services/api-client";

describe("identity create", () => {
  it.effect.each([
    ["there is no login", Effect.fail(new AuthRequiredError({ message: "Log in first" }))],
    [
      "the login has expired",
      Effect.succeed({
        me: { get: () => Effect.fail(new AuthRequiredError({ message: "Log in first" })) },
      } as unknown as ApiClient),
    ],
  ] as const)("asks for nothing and saves no key when %s", ([, api]) =>
    Effect.gen(function* () {
      const result = yield* runCommandForTest(identityCommand, ["create"], { api });
      // A prompt would have exited 2 here.
      expect(result.exitCode).toBe(3);
      expect(result.savedIdentities).toStrictEqual([]);
    }),
  );

  it.effect("points at `register` when this machine already has a key", () =>
    Effect.gen(function* () {
      const api = Effect.succeed({
        me: { get: () => Effect.succeed({ activeOrganization: { id: "org-1" } }) },
      } as unknown as ApiClient);
      const result = yield* runCommandForTest(identityCommand, ["create"], {
        api,
        identity: DEVICE_FILE,
      });
      expect(result.envelopes).toMatchObject([{ ok: false, error: { tag: "IdentityError" } }]);
      expect(result.envelopes[0]?.error?.message).toContain("credentials identity register");
    }),
  );
});

describe("identity init", () => {
  const ALREADY = {
    exitCode: 2,
    envelopes: [
      {
        ok: false,
        error: {
          tag: "IdentityError",
          message: expect.stringContaining("already initialized"),
        },
      },
    ],
  };

  it.effect("refuses an organization that has a vault and leaves no recovery key", () =>
    Effect.gen(function* () {
      const org = yield* makeOrg;
      yield* org.setVault("credentials", [org.members.admin, org.members.recovery]);
      expect(yield* runCredentials(org, identityCommand, ["init"])).toMatchObject(ALREADY);
      expect(org.state.calls).not.toContain("keys.register");
    }),
  );

  it.effect("reports a vault that another member created meanwhile the same way", () =>
    Effect.gen(function* () {
      const org = yield* makeOrg;
      Object.assign(org.api.orgVault, {
        bootstrap: () => Effect.fail(new Conflict({ message: "Vault already initialized" })),
      });
      expect(yield* runCredentials(org, identityCommand, ["init"])).toMatchObject(ALREADY);
    }),
  );
});
