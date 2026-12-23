import {
  generateAccountKey,
  generateIdentity,
  openAccountKey,
  openIdentity,
  sealAccountKey,
  sealIdentity,
} from "@better-update/credentials-crypto";
import { it } from "@effect/vitest";
import { Effect } from "effect";

import type { IdentityFile } from "@better-update/credentials-crypto";

import { IdentityStore } from "../services/identity-store";
import { changePassphrase, escrowToEnvelope } from "./passphrase-change";

import type { ApiClient } from "../services/api-client";

const cheap = { time: 1, memory: 64, parallelism: 1 };

describe(changePassphrase, () => {
  it.live(
    "moves the identity and the escrow to the new passphrase, and only that one",
    () =>
      Effect.gen(function* () {
        const identity = yield* Effect.promise(async () => generateIdentity());
        const material = yield* Effect.promise(async () => generateAccountKey());
        const file = yield* Effect.promise(async () =>
          sealIdentity({ privateKey: identity.privateKey, passphrase: "old", kdfParams: cheap }),
        );
        const { ct, ...header } = sealAccountKey({ material, passphrase: "old", kdfParams: cheap });
        const saved: IdentityFile[] = [];
        const resealed: { kdfParams: typeof cheap; salt: string; escrowCt: string }[] = [];
        const api = {
          accountKeys: {
            getMe: () => Effect.succeed({ ...header, escrowCt: ct }),
            reseal: ({ payload }: { payload: (typeof resealed)[number] }) =>
              Effect.sync(() => {
                resealed.push(payload);
              }),
          },
        } as unknown as ApiClient;

        const result = yield* changePassphrase(api, {
          oldPassphrase: "old",
          newPassphrase: "new",
        }).pipe(
          Effect.provideService(IdentityStore, {
            load: Effect.succeed(file),
            save: (next) =>
              Effect.sync(() => {
                saved.push(next);
              }),
            clear: Effect.void,
          }),
        );

        expect(result).toStrictEqual({ account: "resealed" });
        const [nextFile] = saved;
        const [nextEscrow] = resealed;
        if (nextFile === undefined || nextEscrow === undefined) {
          throw new Error("nothing was saved");
        }
        yield* Effect.promise(async () => {
          await expect(openIdentity({ file: nextFile, passphrase: "new" })).resolves.toStrictEqual(
            identity,
          );
          await expect(openIdentity({ file: nextFile, passphrase: "old" })).rejects.toThrow(Error);
          const envelope = escrowToEnvelope({ ...header, ...nextEscrow });
          await expect(openAccountKey({ envelope, passphrase: "new" })).resolves.toStrictEqual(
            material,
          );
          await expect(openAccountKey({ envelope, passphrase: "old" })).rejects.toThrow(Error);
        });
      }),
    60_000,
  );
});
