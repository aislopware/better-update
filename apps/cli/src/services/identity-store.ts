import path from "node:path";

import { safeJsonParse } from "@better-update/safe-json";
import { isRecord } from "@better-update/type-guards";
import { FileSystem, Context, Effect, Layer } from "effect";

import type { Argon2Params, IdentityFile } from "@better-update/credentials-crypto";

import { IdentityError } from "../lib/exit-codes";
import { formatCause } from "../lib/format-error";
import { writePrivateFile } from "../lib/private-file";
import { CliRuntime } from "./cli-runtime";

const isArgon2Params = (value: unknown): value is Argon2Params =>
  isRecord(value) &&
  typeof value["time"] === "number" &&
  typeof value["memory"] === "number" &&
  typeof value["parallelism"] === "number";

/**
 * Structural guard for the on-disk identity envelope. `load` fails on a file that
 * does not pass, and the AAD-bound `openIdentity` on one that passes but was
 * tampered with.
 */
const isIdentityFile = (value: unknown): value is IdentityFile =>
  isRecord(value) &&
  value["version"] === 1 &&
  typeof value["publicKey"] === "string" &&
  typeof value["fingerprint"] === "string" &&
  value["kdf"] === "argon2id" &&
  isArgon2Params(value["kdfParams"]) &&
  typeof value["salt"] === "string" &&
  value["cipher"] === "xchacha20poly1305" &&
  typeof value["ct"] === "string";

export class IdentityStore extends Context.Service<
  IdentityStore,
  {
    /**
     * Read the sealed device identity, or `null` when none is set up. A file that
     * is there but cannot be used is a failure: it may hold the only copy of the
     * device key, and "none" would invite `identity create` to overwrite it.
     */
    readonly load: Effect.Effect<IdentityFile | null, IdentityError>;
    /** Persist the sealed envelope at `~/.better-update/identity.json` (0600). */
    readonly save: (file: IdentityFile) => Effect.Effect<void, IdentityError>;
    /** Remove the on-disk identity (best-effort). */
    readonly clear: Effect.Effect<void>;
  }
>()("cli/IdentityStore") {}

const unusableReason = (content: unknown): string =>
  isRecord(content) && typeof content["version"] === "number" && content["version"] !== 1
    ? `it has version ${String(content["version"])}, which this CLI does not know. Upgrade better-update`
    : "it is damaged. Restore it from a backup, or remove it to create a new device key (you will lose access to credentials wrapped to the old key until an admin re-grants it)";

export const IdentityStoreLive = Layer.effect(
  IdentityStore,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const runtime = yield* CliRuntime;
    const homeDirectory = yield* runtime.homeDirectory;
    const identityDir = path.join(homeDirectory, ".better-update");
    const identityFile = path.join(identityDir, "identity.json");

    return {
      load: Effect.gen(function* () {
        const content = yield* fs.readFileString(identityFile).pipe(
          Effect.catch((error) =>
            error.reason._tag === "NotFound"
              ? Effect.succeed("")
              : Effect.fail(
                  new IdentityError({
                    message: `The device identity at ${identityFile} cannot be read: ${formatCause(error)}. Fix its owner or permissions; do not remove it, it holds this device's key.`,
                  }),
                ),
          ),
        );
        if (content.length === 0) {
          return null;
        }
        const parsed = safeJsonParse(content);
        if (!isIdentityFile(parsed)) {
          return yield* new IdentityError({
            message: `The device identity at ${identityFile} cannot be used: ${unusableReason(parsed)}.`,
          });
        }
        return parsed;
      }),

      save: (file: IdentityFile) =>
        Effect.gen(function* () {
          yield* fs.makeDirectory(identityDir, { recursive: true });
          yield* fs.chmod(identityDir, 0o700);
          yield* writePrivateFile(identityFile, `${JSON.stringify(file, null, 2)}\n`);
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.mapError(
            (cause) =>
              new IdentityError({ message: `Failed to save identity: ${formatCause(cause)}` }),
          ),
        ),

      clear: fs.remove(identityFile).pipe(Effect.catch(() => Effect.void)),
    };
  }),
);
