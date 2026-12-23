import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

import { Effect } from "effect";

import type { Scope } from "effect";

import { APPLE_INTERMEDIATE_CAS } from "./apple-intermediate-cas";
import { execFailureDetail, runTool } from "./exec-tool";
import { KeychainError } from "./exit-codes";

export interface AcquireKeychainOptions {
  readonly tempDir: string;
  readonly p12Path: string;
  readonly p12Password: string;
  /**
   * `security find-identity` policy used to locate the imported identity.
   * Code-signing certificates match `codesigning` (the default); installer
   * certificates (Developer ID Installer) are not code-signing identities and
   * only show up under `basic`.
   */
  readonly policy?: "codesigning" | "basic";
}

export interface KeychainHandle {
  readonly keychainName: string;
  readonly keychainPath: string;
  /** Common name, e.g. `Developer ID Application: Example Corp (ABCDE12345)`. */
  readonly signingIdentity: string;
  /**
   * SHA-1 of the identity's certificate. Unambiguous where the name is not: a
   * login keychain still holding an older certificate with the same common name
   * makes name-based signing fail as "ambiguous".
   */
  readonly signingIdentityHash: string;
}

// ── shell helpers ─────────────────────────────────────────────────

const redact = (message: string, secrets: readonly string[]): string =>
  secrets
    .filter((secret) => secret.length > 0)
    .reduce((text, secret) => text.replaceAll(secret, "***"), message);

/** Run `security` and return its stdout; `secrets` never reach the error message. */
const security = (
  args: readonly string[],
  secrets: readonly string[] = [],
): Effect.Effect<string, KeychainError> =>
  runTool("security", args).pipe(
    Effect.flatMap((result) =>
      result.exitCode === 0
        ? Effect.succeed(result.stdout)
        : Effect.fail(
            new KeychainError({
              message: redact(
                `keychain ${args[0] ?? "command"} failed: ${execFailureDetail(result)}`,
                secrets,
              ),
            }),
          ),
    ),
  );

// `security list-keychains -d user` returns each keychain path on its own line,
// Surrounded by double quotes and optionally preceded by whitespace.
const listCurrentKeychains = security(["list-keychains", "-d", "user"]).pipe(
  Effect.map((output) =>
    output
      .split("\n")
      .map((line) => line.trim().replace(/^"/u, "").replace(/"$/u, ""))
      .filter((line) => line.length > 0),
  ),
);

// Parse `security find-identity -v <keychain>` output to extract the first
// Signing identity. Lines look like:
//   1) 1A2B3C4D... "Apple Distribution: Your Name (TEAMID)"
export const parseSigningIdentity = (
  output: string,
): { readonly name: string; readonly hash: string } | undefined =>
  output
    .split("\n")
    .map((line) => /^\s*\d+\)\s+(?<hash>[0-9A-F]{40})\s+"(?<name>[^"]+)"/u.exec(line)?.groups)
    .flatMap((groups) =>
      groups?.["hash"] === undefined || groups["name"] === undefined
        ? []
        : [{ name: groups["name"], hash: groups["hash"] }],
    )
    .at(0);

// ── scoped keychain ───────────────────────────────────────────────

/**
 * Create an ephemeral macOS keychain, import a `.p12` into it and add it to the
 * user search list, for the enclosing scope. It is named `better-update-<uuid>`
 * and lives in `$tempDir`.
 *
 * Creating it is the only step that is acquired, so whatever fails later still
 * deletes it, and `delete-keychain` also takes the entry off the search list.
 * That list belongs to the user: other builds add and remove their own entries
 * meanwhile, so it is never put back to what it was at the start.
 */
export const acquireKeychain = ({
  tempDir,
  p12Path,
  p12Password,
  policy = "codesigning",
}: AcquireKeychainOptions): Effect.Effect<KeychainHandle, KeychainError, Scope.Scope> =>
  Effect.gen(function* () {
    const keychainName = `better-update-${randomUUID()}.keychain-db`;
    const keychainPath = path.join(tempDir, keychainName);
    const keychainPassword = randomBytes(32).toString("hex");
    const secrets = [keychainPassword, p12Password];

    yield* Effect.acquireRelease(
      security(["create-keychain", "-p", keychainPassword, keychainPath], secrets),
      () => runTool("security", ["delete-keychain", keychainPath]),
    );

    yield* security(["unlock-keychain", "-p", keychainPassword, keychainPath], secrets);

    // No auto-lock: no timeout flag and no lock-on-sleep. The keychain lives
    // only for this command and is deleted on release, but a long archive or
    // a slow notarization wait can outlast any timeout — and a locked
    // keychain makes codesign pop a GUI password prompt (CI: hang, or
    // errSecInternalComponent) for a password nobody but this process knows.
    yield* security(["set-keychain-settings", keychainPath]);

    // A `.p12` carries only the leaf; without the issuing intermediate in a
    // reachable keychain the identity is not valid and codesign cannot build
    // its chain (clean CI runners, a process with its own HOME).
    const caPaths = yield* Effect.promise(async () =>
      Promise.all(
        APPLE_INTERMEDIATE_CAS.map(async (ca) => {
          const caPath = path.join(tempDir, `${randomUUID()}-${ca.fileName}`);
          await writeFile(caPath, Buffer.from(ca.derBase64, "base64"));
          return caPath;
        }),
      ),
    );
    yield* security(["add-certificates", "-k", keychainPath, ...caPaths]);

    yield* security(
      ["import", p12Path, "-k", keychainPath, "-P", p12Password, "-T", "/usr/bin/codesign"],
      secrets,
    );

    yield* security(
      [
        "set-key-partition-list",
        "-S",
        "apple-tool:,apple:,codesign:",
        "-s",
        "-k",
        keychainPassword,
        keychainPath,
      ],
      secrets,
    );

    // `list-keychains -d user -s` persists into ~/Library/Preferences and
    // silently does nothing when that directory is missing (containers, a
    // sandboxed HOME) — leaving the keychain off the search list, so neither
    // chain building nor xcodebuild export can see it.
    yield* Effect.promise(async () =>
      mkdir(path.join(homedir(), "Library", "Preferences"), { recursive: true }),
    );

    // Read right before the write: `-s` replaces the whole list, and another
    // build may have changed it since this one started.
    yield* security([
      "list-keychains",
      "-d",
      "user",
      "-s",
      keychainPath,
      ...(yield* listCurrentKeychains),
    ]);

    // Matched by the uuid-unique file name: `security` reports the resolved
    // path (`/private/var/...` for a `/var/...` temp dir).
    const searchList = yield* listCurrentKeychains;
    if (!searchList.some((entry) => path.basename(entry) === keychainName)) {
      return yield* new KeychainError({
        message: `Could not add the signing keychain to the user keychain search list (HOME=${homedir()}).`,
      });
    }

    const identity = parseSigningIdentity(
      yield* security(["find-identity", "-v", "-p", policy, keychainPath]),
    );
    if (!identity) {
      return yield* new KeychainError({
        message:
          "The .p12 holds no valid signing identity: its certificate is expired, revoked or of another kind, or its private key is missing.",
      });
    }

    return {
      keychainName,
      keychainPath,
      signingIdentity: identity.name,
      signingIdentityHash: identity.hash,
    };
  });
