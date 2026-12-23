import { compact } from "@better-update/type-guards";
// @expo/apple-utils is ncc-bundled CJS; `import * as` only surfaces `default`/`module.exports`
// via Node ESM's cjs-module-lexer, so Auth/Session/CookieFileCache are read off the default import.
import AppleUtils from "@expo/apple-utils";
import { Context, Effect, Exit, FileSystem, Layer } from "effect";

import type { Auth, RequestContext, Session } from "@expo/apple-utils";

import { displayTeamId, resolveSessionTeam } from "../lib/apple-session-team";
import { AppleAuthError, InteractiveProhibitedError } from "../lib/exit-codes";
import { formatCause } from "../lib/format-error";
import { InteractiveMode } from "../lib/interactive-mode";
import { promptPassword, promptText } from "../lib/prompts";
import { AppleSessionStore, normalizeAppleUsername } from "./apple-session-store";

import type { PromptServices } from "../lib/prompts";
import type { AppleSessionCookies, SerializedAppleSession } from "./apple-session-store";
import type { CliRuntime } from "./cli-runtime";

/**
 * Surface of `@expo/apple-utils` consumed by {@link AppleAuthLive}. Captured as
 * an interface so tests can supply a stub via {@link makeAppleAuthLive} without
 * relying on Vitest module mocks.
 */
export interface AppleUtilsContract {
  readonly Auth: {
    readonly loginWithCookiesAsync: typeof AppleUtils.Auth.loginWithCookiesAsync;
    readonly loginWithUserCredentialsAsync: typeof AppleUtils.Auth.loginWithUserCredentialsAsync;
    readonly logoutAsync: typeof AppleUtils.Auth.logoutAsync;
  };
  readonly Session: {
    readonly getAnySessionInfo: typeof AppleUtils.Session.getAnySessionInfo;
    readonly setSessionProviderIdAsync: typeof AppleUtils.Session.setSessionProviderIdAsync;
  };
  readonly Teams: {
    readonly getTeamsAsync: typeof AppleUtils.Teams.getTeamsAsync;
  };
  readonly CookieFileCache: {
    readonly getCookiesJSON: typeof AppleUtils.CookieFileCache.getCookiesJSON;
    readonly getCachedCookiePath: typeof AppleUtils.CookieFileCache.getCachedCookiePath;
    readonly deleteCachedCookiesFileAsync: typeof AppleUtils.CookieFileCache.deleteCachedCookiesFileAsync;
  };
}

const defaultAppleUtils: AppleUtilsContract = {
  Auth: AppleUtils.Auth,
  Session: AppleUtils.Session,
  Teams: AppleUtils.Teams,
  CookieFileCache: AppleUtils.CookieFileCache,
};

/**
 * Resolved Apple Developer Portal session, ready to back entity-manager calls
 * (Certificate, BundleId, Profile, Device) via {@link AppleAuth.buildRequestContext}.
 */
export interface AppleAuthSession {
  readonly username: string;
  readonly teamId: string;
  readonly teamName: string | null;
  readonly providerId: number | undefined;
}

interface EnsureLoggedInOptions {
  /**
   * Target Apple ID: restore that account's cached session (and make it the
   * active account) when present; otherwise pre-fill the login prompt with it.
   * Omitted → the active account.
   */
  readonly username?: string;
  /** Skip cached-session restore and force an interactive login (add another account). */
  readonly freshLogin?: boolean;
  /**
   * Whether an ASC API key would do instead of the login (default: true). Pass
   * false for what only an Apple ID session can reach, so that the error of a
   * non-interactive run does not suggest a key.
   */
  readonly apiKeyAlternative?: boolean;
}

export class AppleAuth extends Context.Service<
  AppleAuth,
  {
    readonly ensureLoggedIn: (
      options?: EnsureLoggedInOptions,
    ) => Effect.Effect<
      AppleAuthSession,
      AppleAuthError | InteractiveProhibitedError,
      PromptServices | CliRuntime
    >;
    /** Log out the active account; other cached accounts stay usable. */
    readonly logout: Effect.Effect<void>;
    /** Log out every cached Apple account. */
    readonly logoutAll: Effect.Effect<void>;
    readonly whoami: Effect.Effect<AppleAuthSession | null>;
    readonly buildRequestContext: (session: AppleAuthSession) => RequestContext;
  }
>()("cli/AppleAuth") {}

const sessionFromInfo = (username: string, info: Session.SessionInfo): AppleAuthSession => ({
  username,
  teamId: info.provider.publicProviderId,
  teamName: info.provider.name,
  providerId: info.provider.providerId,
});

/**
 * apple-utils writes every session it validates, as plain text, to a cache that
 * other Apple tools share. The session belongs in the {@link AppleSessionStore},
 * so remove the copy that `login` made. A copy that was there before is another
 * tool's login: keep it, but readable by this user only.
 */
const withoutPlaintextCopy = <Err, Req>(
  { CookieFileCache }: AppleUtilsContract,
  fs: FileSystem.FileSystem,
  username: string,
  login: Effect.Effect<Session.AuthState | null, Err, Req>,
) =>
  Effect.gen(function* () {
    // A typed Apple ID can differ in case from the one Apple answers with, and
    // apple-utils names a file after either.
    const typed = [...new Set([username, normalizeAppleUsername(username)])];
    let hadCopy = false;
    for (const name of typed) {
      const file = CookieFileCache.getCachedCookiePath({ username: name });
      hadCopy ||=
        file !== undefined && (yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false)));
    }
    const cleanUp = (name: string) => {
      if (!hadCopy) {
        return Effect.tryPromise(async () =>
          CookieFileCache.deleteCachedCookiesFileAsync({ username: name }),
        ).pipe(Effect.ignore);
      }
      const file = CookieFileCache.getCachedCookiePath({ username: name });
      return file === undefined ? Effect.void : fs.chmod(file, 0o600).pipe(Effect.ignore);
    };
    return yield* login.pipe(
      Effect.onExit((exit) => {
        const answered = Exit.isSuccess(exit) && exit.value !== null ? [exit.value.username] : [];
        return Effect.forEach(new Set([...typed, ...answered]), cleanUp, { discard: true });
      }),
    );
  });

/**
 * Run `use` with stdin not looking like a terminal. That is all apple-utils
 * checks before it asks for a team and a provider, so it takes the first team
 * instead, and {@link resolveSessionTeam} stays the one place that asks, and never
 * in a non-interactive run.
 */
const withoutAppleUtilsPrompts = <Value, Err, Req>(use: Effect.Effect<Value, Err, Req>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const original = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
      Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true });
      return original;
    }),
    () => use,
    (original) =>
      Effect.sync(() => {
        if (original === undefined) {
          Reflect.deleteProperty(process.stdin, "isTTY");
        } else {
          Object.defineProperty(process.stdin, "isTTY", original);
        }
      }),
  );

/**
 * Run `use` with what apple-utils prints on stderr when stdout is not a terminal.
 * It writes to the process streams itself: the two-factor questions of a login, which
 * nobody would see, and the team and provider it settles on, which would end up in
 * the command's output.
 */
const withAppleUtilsOutputVisible = <Value, Err, Req>(use: Effect.Effect<Value, Err, Req>) =>
  Effect.suspend(() => {
    const stdout = Object.getOwnPropertyDescriptor(process, "stdout");
    if (process.stdout.isTTY || stdout === undefined) {
      return use;
    }
    return Effect.acquireUseRelease(
      Effect.sync(() => {
        const { log } = globalThis.console;
        Object.defineProperty(process, "stdout", {
          value: process.stderr,
          configurable: true,
          enumerable: true,
          writable: true,
        });
        // Bun's `console.log` does not go through `process.stdout`.
        globalThis.console.log = globalThis.console.error;
        return log;
      }),
      () => use,
      (log) =>
        Effect.sync(() => {
          globalThis.console.log = log;
          Object.defineProperty(process, "stdout", stdout);
        }),
    );
  });

const restoreFromCookies = (
  appleUtils: AppleUtilsContract,
  fs: FileSystem.FileSystem,
  stored: SerializedAppleSession,
) =>
  withoutPlaintextCopy(
    appleUtils,
    fs,
    stored.username,
    Effect.tryPromise({
      try: async () =>
        // eslint-disable-next-line typescript/no-unsafe-assignment -- AppleSessionCookies resolves to `any` via tough-cookie's `CookieJar.Serialized`; round-tripped opaquely
        appleUtils.Auth.loginWithCookiesAsync({ cookies: stored.cookies }),
      catch: (cause) =>
        new AppleAuthError({
          message: `Failed to restore Apple session: ${formatCause(cause)}`,
        }),
    }).pipe(withoutAppleUtilsPrompts, withAppleUtilsOutputVisible),
  );

/** {@link resolveSessionTeam} for the Apple ID that `state` belongs to. */
const sessionOf = (
  appleUtils: AppleUtilsContract,
  state: Session.AuthState,
  options: { readonly askedByAppleUtils: boolean },
) =>
  resolveSessionTeam(appleUtils, state, options).pipe(
    Effect.map((team): AppleAuthSession => ({ username: state.username, ...team })),
  );

const loginWithCredentials = (
  appleUtils: AppleUtilsContract,
  fs: FileSystem.FileSystem,
  credentials: Auth.UserCredentials & { readonly username: string },
) =>
  withoutPlaintextCopy(
    appleUtils,
    fs,
    credentials.username,
    Effect.tryPromise({
      try: async () =>
        appleUtils.Auth.loginWithUserCredentialsAsync(credentials, { autoResolveProvider: true }),
      catch: (cause) =>
        new AppleAuthError({
          message: `Apple login failed: ${formatCause(cause)}`,
        }),
    }).pipe(withAppleUtilsOutputVisible),
  );

const readJarCookies = (appleUtils: AppleUtilsContract): AppleSessionCookies =>
  appleUtils.CookieFileCache.getCookiesJSON();

const promptCredentials = (defaultUsername: string | undefined) =>
  Effect.gen(function* () {
    const username = yield* promptText(
      "Apple ID",
      defaultUsername === undefined
        ? { placeholder: "you@example.com" }
        : { defaultValue: defaultUsername, placeholder: defaultUsername },
    );
    const password = yield* promptPassword(`Password for ${username}`);
    return { username, password };
  });

const interactiveLogin = (
  appleUtils: AppleUtilsContract,
  fs: FileSystem.FileSystem,
  options: EnsureLoggedInOptions,
  cachedUsername: string | null,
): Effect.Effect<
  AppleAuthSession,
  AppleAuthError | InteractiveProhibitedError,
  PromptServices | CliRuntime | AppleSessionStore
> =>
  Effect.gen(function* () {
    const store = yield* AppleSessionStore;
    const mode = yield* InteractiveMode;
    if (!mode.allow) {
      return yield* new InteractiveProhibitedError({
        message:
          options.apiKeyAlternative === false
            ? "This command needs an Apple ID session; an App Store Connect API key does not work. Run it from a terminal on a developer machine, or sign in there first with `better-update apple login`."
            : "Apple ID login requires an interactive terminal. Re-run with --interactive or provide an ASC API key (APPLE_ASC_KEY_ID, APPLE_ASC_ISSUER_ID, APPLE_ASC_KEY).",
      });
    }
    const defaultUsername = options.username ?? cachedUsername;
    const { username, password } = yield* promptCredentials(
      defaultUsername === null ? undefined : defaultUsername,
    );
    yield* Effect.logInfo(`Authenticating with Apple as ${username}...`);
    const state = yield* loginWithCredentials(appleUtils, fs, { username, password });
    if (state === null) {
      return yield* new AppleAuthError({
        message: "Apple login returned no session (unexpected).",
      });
    }
    const session = yield* sessionOf(appleUtils, state, {
      // All that apple-utils checks before it asks.
      askedByAppleUtils: process.stdin.isTTY,
    });
    yield* store.saveSession({
      // eslint-disable-next-line typescript/no-unsafe-assignment -- AppleSessionCookies resolves to `any` via tough-cookie's `CookieJar.Serialized`; round-tripped opaquely between apple-utils and the on-disk session store
      cookies: readJarCookies(appleUtils),
      username: session.username,
    });
    yield* store.saveLastUsername(session.username);
    return session;
  });

const tryRestore = (
  appleUtils: AppleUtilsContract,
  fs: FileSystem.FileSystem,
  store: Context.Service.Shape<typeof AppleSessionStore>,
  username: string | undefined,
): Effect.Effect<
  AppleAuthSession | null,
  AppleAuthError | InteractiveProhibitedError,
  PromptServices | CliRuntime
> =>
  Effect.gen(function* () {
    const stored = yield* username === undefined
      ? store.loadSession
      : store.loadSessionFor(username);
    if (stored === null) {
      return null;
    }
    const restored = yield* restoreFromCookies(appleUtils, fs, stored).pipe(
      Effect.orElseSucceed(() => null),
    );
    if (restored === null) {
      return null;
    }
    return yield* sessionOf(appleUtils, restored, { askedByAppleUtils: false });
  });

/**
 * Forget the sessions of `accounts` in memory and in the cache that apple-utils
 * shares with other tools. It has to be told the Apple ID, or it asks for one,
 * and it names the cache file after the Apple ID as Apple spells it, which only
 * the stored session has. Call this before the store is cleared.
 */
const endSessions = (
  appleUtils: AppleUtilsContract,
  store: Context.Service.Shape<typeof AppleSessionStore>,
  accounts: readonly string[],
) =>
  Effect.gen(function* () {
    const usernames = new Set(accounts);
    for (const account of accounts) {
      const stored = yield* store.loadSessionFor(account);
      if (stored !== null && stored.username.length > 0) {
        usernames.add(stored.username);
      }
    }
    for (const username of usernames) {
      yield* Effect.tryPromise(async () => appleUtils.Auth.logoutAsync({ username })).pipe(
        Effect.catch((error) =>
          Effect.logWarning(
            `Could not delete the cached Apple session of ${username}: ${formatCause(error.cause)}`,
          ),
        ),
      );
    }
  });

export const makeAppleAuthLive = (appleUtils: AppleUtilsContract = defaultAppleUtils) =>
  Layer.effect(
    AppleAuth,
    Effect.gen(function* () {
      const store = yield* AppleSessionStore;
      const fs = yield* FileSystem.FileSystem;
      return {
        ensureLoggedIn: (options: EnsureLoggedInOptions = {}) =>
          Effect.gen(function* () {
            if (!options.freshLogin) {
              const restored = yield* tryRestore(appleUtils, fs, store, options.username);
              if (restored !== null) {
                if (options.username !== undefined) {
                  // An explicitly-targeted restore is an account switch.
                  yield* store.setActiveAccount(restored.username);
                }
                return restored;
              }
            }
            const cachedUsername = yield* store.loadLastUsername;
            return yield* interactiveLogin(appleUtils, fs, options, cachedUsername).pipe(
              Effect.provideService(AppleSessionStore, store),
            );
          }),
        logout: Effect.gen(function* () {
          const { active } = yield* store.listAccounts;
          yield* endSessions(appleUtils, store, active === null ? [] : [active]);
          yield* store.clearSession;
        }),
        logoutAll: Effect.gen(function* () {
          const { accounts } = yield* store.listAccounts;
          yield* endSessions(appleUtils, store, accounts);
          yield* store.clearAllSessions;
        }),
        whoami: Effect.gen(function* () {
          const stored = yield* store.loadSession;
          if (stored === null) {
            return null;
          }
          const restored = yield* restoreFromCookies(appleUtils, fs, stored).pipe(
            Effect.orElseSucceed(() => null),
          );
          if (restored !== null) {
            return {
              ...sessionFromInfo(restored.username, restored.session),
              teamId: yield* displayTeamId(appleUtils, restored.session.provider),
            };
          }
          // Cookies expired — fall back to apple-utils' in-memory session info
          // (set during the current process if any). Return null when we can't
          // surface a team — we no longer cache teamId/providerId, so we'd
          // otherwise have nothing useful to show.
          const info = appleUtils.Session.getAnySessionInfo();
          return info === null ? null : sessionFromInfo(stored.username, info);
        }),
        buildRequestContext: (session: AppleAuthSession): RequestContext => ({
          teamId: session.teamId,
          ...compact({ providerId: session.providerId }),
        }),
      };
    }),
  );

export const AppleAuthLive = makeAppleAuthLive();
