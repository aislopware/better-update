import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { NodeFileSystem, NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import AppleUtils from "@expo/apple-utils";
import { Effect, Exit, Layer } from "effect";
import { TestTerminal } from "effect/testing";

import type { Auth, Session } from "@expo/apple-utils";

import { InteractiveProhibitedError } from "../lib/exit-codes";
import { InteractiveModeLive, makeInteractiveModeLayer } from "../lib/interactive-mode";
import { scopedTempDir } from "../lib/test-fake-tools";
import { AppleAuth, makeAppleAuthLive } from "./apple-auth";
import { AppleSessionStore } from "./apple-session-store";
import { CliRuntime } from "./cli-runtime";

import type { AppleAuthError } from "../lib/exit-codes";
import type { AppleUtilsContract } from "./apple-auth";
import type { SerializedAppleSession } from "./apple-session-store";

const cliRuntimeStub = (env: Readonly<Record<string, string | undefined>> = {}) =>
  Layer.succeed(CliRuntime, {
    argv: [],
    platform: "linux",
    cwd: Effect.succeed("/"),
    getEnv: (name: string) => Effect.succeed(env[name]),
    homeDirectory: Effect.succeed("/"),
    userName: Effect.succeed("test"),
    commandEnvironment: () => Effect.succeed({}),
    setExitCode: () => Effect.void,
  });

// ── helpers ──────────────────────────────────────────────────────

const COOKIES_FIXTURE = { cookies: [] } as unknown as NonNullable<Auth.UserCredentials["cookies"]>;

const makeProvider = (
  providerId: number,
  teamId = `TEAM${providerId}`,
  name = `Provider ${providerId}`,
): Session.SessionProvider => ({
  providerId,
  publicProviderId: teamId,
  name,
  contentTypes: ["SOFTWARE"],
  subType: "ORGANIZATION",
});

const makeAuthState = (
  overrides: Partial<{
    username: string;
    teamId: string;
    providerName: string;
    providerId: number;
    availableProviders: readonly Session.SessionProvider[];
  }> = {},
): Session.AuthState => {
  const username = overrides.username ?? "dev@example.com";
  const teamId = overrides.teamId ?? "TEAM1234";
  const providerId = overrides.providerId ?? 100;
  const providerName = overrides.providerName ?? "BC Org";
  const provider = makeProvider(providerId, teamId, providerName);
  return {
    username,
    cookies: COOKIES_FIXTURE,
    context: { providerId, teamId },
    session: {
      provider,
      availableProviders: overrides.availableProviders ?? [provider],
    },
  } as Session.AuthState;
};

interface SessionStoreState {
  sessions: Map<string, SerializedAppleSession>;
  active: string | null;
  lastUsername: string | null;
  saveCalls: SerializedAppleSession[];
  clearCalls: number;
  clearAllCalls: number;
  activeSets: string[];
  usernameSaves: string[];
}

const normalize = (username: string) => username.trim().toLowerCase();

const makeSessionStoreLayer = (
  initial: Partial<{
    session: SerializedAppleSession | null;
    sessions: readonly SerializedAppleSession[];
    lastUsername: string | null;
  }> = {},
) => {
  const seeded = [...(initial.session ? [initial.session] : []), ...(initial.sessions ?? [])];
  const state: SessionStoreState = {
    sessions: new Map(seeded.map((session) => [normalize(session.username), session])),
    active: seeded[0] === undefined ? null : normalize(seeded[0].username),
    lastUsername: initial.lastUsername ?? null,
    saveCalls: [],
    clearCalls: 0,
    clearAllCalls: 0,
    activeSets: [],
    usernameSaves: [],
  };
  const store = Layer.succeed(AppleSessionStore, {
    loadSession: Effect.sync(() =>
      state.active === null ? null : (state.sessions.get(state.active) ?? null),
    ),
    loadSessionFor: (username) =>
      Effect.sync(() => state.sessions.get(normalize(username)) ?? null),
    saveSession: (session) =>
      Effect.sync(() => {
        state.saveCalls.push(session);
        state.sessions.set(normalize(session.username), session);
        state.active = normalize(session.username);
      }),
    clearSession: Effect.sync(() => {
      state.clearCalls += 1;
      if (state.active !== null) {
        state.sessions.delete(state.active);
      }
      state.active = null;
    }),
    clearAllSessions: Effect.sync(() => {
      state.clearAllCalls += 1;
      state.sessions.clear();
      state.active = null;
    }),
    listAccounts: Effect.sync(() => ({
      active: state.active,
      accounts: [...state.sessions.keys()],
    })),
    setActiveAccount: (username) =>
      Effect.sync(() => {
        state.activeSets.push(normalize(username));
        state.active = normalize(username);
      }),
    loadLastUsername: Effect.sync(() => state.lastUsername),
    saveLastUsername: (username) =>
      Effect.sync(() => {
        state.usernameSaves.push(username);
        state.lastUsername = username;
      }),
  });
  return { layer: Layer.merge(store, NodeFileSystem.layer), state };
};

const makeAppleUtilsStub = (
  overrides: Partial<{
    loginWithCookies: (input: unknown) => Promise<Session.AuthState | null>;
    loginWithUserCredentials: (input: unknown) => Promise<Session.AuthState | null>;
    logout: AppleUtilsContract["Auth"]["logoutAsync"];
    getAnySessionInfo: () => Session.SessionInfo | null;
    setSessionProviderId: (id: number) => Promise<Session.SessionInfo | null>;
    getTeams: () => Promise<unknown>;
    getCookiesJSON: () => NonNullable<Auth.UserCredentials["cookies"]>;
    cookieFiles: Pick<
      AppleUtilsContract["CookieFileCache"],
      "getCachedCookiePath" | "deleteCachedCookiesFileAsync"
    >;
  }> = {},
): AppleUtilsContract => ({
  Auth: {
    loginWithCookiesAsync: overrides.loginWithCookies ?? (async () => null),
    loginWithUserCredentialsAsync: overrides.loginWithUserCredentials ?? (async () => null),
    logoutAsync: overrides.logout ?? (async () => {}),
  },
  Session: {
    getAnySessionInfo: overrides.getAnySessionInfo ?? (() => null),
    setSessionProviderIdAsync: overrides.setSessionProviderId ?? (async () => null),
  },
  Teams: {
    getTeamsAsync: (overrides.getTeams ??
      (async () => [])) as AppleUtilsContract["Teams"]["getTeamsAsync"],
  },
  CookieFileCache: {
    getCookiesJSON: overrides.getCookiesJSON ?? (() => COOKIES_FIXTURE),
    ...(overrides.cookieFiles ?? {
      getCachedCookiePath: () => undefined,
      deleteCachedCookiesFileAsync: async () => false,
    }),
  },
});

/** Stdin looks like a terminal until the test ends. */
const onTerminal = Effect.acquireRelease(
  Effect.sync(() => {
    const original = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
    return original;
  }),
  (original) =>
    Effect.sync(() => {
      Object.defineProperty(process.stdin, "isTTY", original ?? { configurable: true });
    }),
);

// ── tests ───────────────────────────────────────────────────────

describe("AppleAuth.ensureLoggedIn", () => {
  it.effect("restores cached single-team session without prompting", () =>
    Effect.gen(function* () {
      const auth = yield* AppleAuth;
      const session = yield* auth.ensureLoggedIn();
      expect(session.username).toBe("dev@example.com");
      expect(session.teamId).toBe("TEAM1234");
      expect(session.providerId).toBe(100);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          (() => {
            const { layer } = makeSessionStoreLayer({
              session: {
                cookies: COOKIES_FIXTURE,
                username: "dev@example.com",
              },
            });
            const appleUtils = makeAppleUtilsStub({
              loginWithCookies: async () => makeAuthState(),
            });
            return Layer.mergeAll(
              makeAppleAuthLive(appleUtils).pipe(Layer.provide(layer)),
              layer,
              InteractiveModeLive,
              cliRuntimeStub(),
            );
          })(),
        ),
      ),
    ),
  );

  it.effect("multi-team non-interactive switches to APPLE_PROVIDER_ID env override", () =>
    Effect.gen(function* () {
      const auth = yield* AppleAuth;
      const session = yield* auth.ensureLoggedIn();
      expect(session.providerId).toBe(200);
      expect(session.teamId).toBe("TEAM200");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          (() => {
            const { layer } = makeSessionStoreLayer({
              session: {
                cookies: COOKIES_FIXTURE,
                username: "dev@example.com",
              },
            });
            const appleUtils = makeAppleUtilsStub({
              loginWithCookies: async () =>
                makeAuthState({
                  providerId: 100,
                  teamId: "TEAM100",
                  availableProviders: [makeProvider(100, "TEAM100"), makeProvider(200, "TEAM200")],
                }),
            });
            return Layer.mergeAll(
              makeAppleAuthLive(appleUtils).pipe(Layer.provide(layer)),
              layer,
              makeInteractiveModeLayer(false),
              cliRuntimeStub({ APPLE_PROVIDER_ID: "200" }),
            );
          })(),
        ),
      ),
    ),
  );

  it.effect(
    "switching to a UUID-provider team resolves the 10-char Team ID from the portal team list",
    () =>
      Effect.gen(function* () {
        const auth = yield* AppleAuth;
        const session = yield* auth.ensureLoggedIn();
        // publicProviderId is a UUID, so the real 10-char Team ID must come from getTeamsAsync.
        expect(session.providerId).toBe(200);
        expect(session.teamId).toBe("ABCDE12345");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            (() => {
              const { layer } = makeSessionStoreLayer({
                session: { cookies: COOKIES_FIXTURE, username: "dev@example.com" },
              });
              const uuidProvider = makeProvider(
                200,
                "11111111-2222-3333-4444-555555555555",
                "Example Team B.V.",
              );
              const appleUtils = makeAppleUtilsStub({
                loginWithCookies: async () =>
                  makeAuthState({
                    providerId: 100,
                    teamId: "TEAM100",
                    availableProviders: [makeProvider(100, "TEAM100"), uuidProvider],
                  }),
                getTeams: async () => [
                  { teamId: "ABCDE12345", name: "Example Team B.V." },
                  { teamId: "OTHER12345", name: "Someone Else" },
                ],
              });
              return Layer.mergeAll(
                makeAppleAuthLive(appleUtils).pipe(Layer.provide(layer)),
                layer,
                makeInteractiveModeLayer(false),
                cliRuntimeStub({ APPLE_PROVIDER_ID: "200" }),
              );
            })(),
          ),
        ),
      ),
  );

  it.effect(
    "multi-team non-interactive without env preserves the apple-utils auto-resolved current",
    () =>
      Effect.gen(function* () {
        const auth = yield* AppleAuth;
        const session = yield* auth.ensureLoggedIn();
        expect(session.providerId).toBe(100);
        expect(session.teamId).toBe("TEAM100");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            (() => {
              const { layer } = makeSessionStoreLayer({
                session: {
                  cookies: COOKIES_FIXTURE,
                  username: "dev@example.com",
                },
              });
              const appleUtils = makeAppleUtilsStub({
                loginWithCookies: async () =>
                  makeAuthState({
                    providerId: 100,
                    teamId: "TEAM100",
                    availableProviders: [
                      makeProvider(100, "TEAM100"),
                      makeProvider(200, "TEAM200"),
                    ],
                  }),
              });
              return Layer.mergeAll(
                makeAppleAuthLive(appleUtils).pipe(Layer.provide(layer)),
                layer,
                makeInteractiveModeLayer(false),
                cliRuntimeStub(),
              );
            })(),
          ),
        ),
      ),
  );

  it.effect("fails when interactive disabled and no cached session", () =>
    Effect.gen(function* () {
      const auth = yield* AppleAuth;
      const error = yield* Effect.flip(auth.ensureLoggedIn());
      expect(error).toBeInstanceOf(InteractiveProhibitedError);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          (() => {
            const { layer } = makeSessionStoreLayer();
            const appleUtils = makeAppleUtilsStub();
            return Layer.mergeAll(
              makeAppleAuthLive(appleUtils).pipe(Layer.provide(layer)),
              layer,
              makeInteractiveModeLayer(false),
              cliRuntimeStub(),
            );
          })(),
        ),
      ),
    ),
  );

  it.effect("does not suggest an API key where only an Apple ID session works", () => {
    const { layer } = makeSessionStoreLayer();
    return Effect.gen(function* () {
      const auth = yield* AppleAuth;
      const error = yield* Effect.flip(auth.ensureLoggedIn({ apiKeyAlternative: false }));
      expect(error).toBeInstanceOf(InteractiveProhibitedError);
      expect(error.message).toContain("an App Store Connect API key does not work");
      expect(error.message).toContain("better-update apple login");
      expect(error.message).not.toContain("APPLE_ASC_KEY");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          makeAppleAuthLive(makeAppleUtilsStub()).pipe(Layer.provide(layer)),
          layer,
          makeInteractiveModeLayer(false),
          cliRuntimeStub(),
        ),
      ),
    );
  });

  it.effect("username option restores that account's cached session and activates it", () => {
    const sessionA: SerializedAppleSession = {
      cookies: COOKIES_FIXTURE,
      username: "a@example.com",
    };
    const sessionB: SerializedAppleSession = {
      cookies: COOKIES_FIXTURE,
      username: "b@example.com",
    };
    const { layer, state } = makeSessionStoreLayer({ sessions: [sessionA, sessionB] });
    const restoredFor: string[] = [];
    const appleUtils = makeAppleUtilsStub({
      loginWithCookies: async () => {
        restoredFor.push("call");
        return makeAuthState({ username: "b@example.com" });
      },
    });
    return Effect.gen(function* () {
      const auth = yield* AppleAuth;
      // Active account is a@example.com; explicitly target the other one.
      const session = yield* auth.ensureLoggedIn({ username: "B@Example.com" });
      expect(session.username).toBe("b@example.com");
      expect(restoredFor).toHaveLength(1);
      expect(state.activeSets).toStrictEqual(["b@example.com"]);
      expect(state.active).toBe("b@example.com");
      // No fresh credentials login happened — nothing re-saved.
      expect(state.saveCalls).toHaveLength(0);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          Layer.mergeAll(
            makeAppleAuthLive(appleUtils).pipe(Layer.provide(layer)),
            layer,
            InteractiveModeLive,
            cliRuntimeStub(),
          ),
        ),
      ),
    );
  });

  it.effect("freshLogin skips the cached session and goes straight to interactive login", () => {
    const { layer } = makeSessionStoreLayer({
      session: { cookies: COOKIES_FIXTURE, username: "dev@example.com" },
    });
    const restoreCalls: string[] = [];
    const appleUtils = makeAppleUtilsStub({
      loginWithCookies: async () => {
        restoreCalls.push("call");
        return makeAuthState();
      },
    });
    return Effect.gen(function* () {
      const auth = yield* AppleAuth;
      const exit = yield* Effect.exit(auth.ensureLoggedIn({ freshLogin: true }));
      // Interactive is disabled, so a forced fresh login must fail — proving the
      // valid cached session was never consulted.
      expect(Exit.isFailure(exit)).toBe(true);
      expect(restoreCalls).toHaveLength(0);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          Layer.mergeAll(
            makeAppleAuthLive(appleUtils).pipe(Layer.provide(layer)),
            layer,
            makeInteractiveModeLayer(false),
            cliRuntimeStub(),
          ),
        ),
      ),
    );
  });

  it.effect("username option without a cached session falls through to interactive login", () => {
    const { layer } = makeSessionStoreLayer({
      session: { cookies: COOKIES_FIXTURE, username: "a@example.com" },
    });
    const appleUtils = makeAppleUtilsStub({
      loginWithCookies: async () => makeAuthState({ username: "a@example.com" }),
    });
    return Effect.gen(function* () {
      const auth = yield* AppleAuth;
      const error = yield* Effect.flip(auth.ensureLoggedIn({ username: "new@example.com" }));
      // The active account must NOT be silently returned for a different target.
      expect(error).toBeInstanceOf(InteractiveProhibitedError);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          Layer.mergeAll(
            makeAppleAuthLive(appleUtils).pipe(Layer.provide(layer)),
            layer,
            makeInteractiveModeLayer(false),
            cliRuntimeStub(),
          ),
        ),
      ),
    );
  });

  it.effect("falls through to interactive login when cookie restore throws", () =>
    Effect.gen(function* () {
      const auth = yield* AppleAuth;
      const exit = yield* Effect.exit(auth.ensureLoggedIn());
      // Restore failure (swallowed) → falls through to interactive prompt; with
      // interactive off, that becomes InteractiveProhibitedError.
      expect(Exit.isFailure(exit)).toBe(true);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          (() => {
            const { layer } = makeSessionStoreLayer({
              session: {
                cookies: COOKIES_FIXTURE,
                username: "dev@example.com",
              },
            });
            const appleUtils = makeAppleUtilsStub({
              loginWithCookies: async () => {
                throw new Error("cookies expired");
              },
            });
            return Layer.mergeAll(
              makeAppleAuthLive(appleUtils).pipe(Layer.provide(layer)),
              layer,
              makeInteractiveModeLayer(false),
              cliRuntimeStub(),
            );
          })(),
        ),
      ),
    ),
  );
});

describe("AppleAuth.whoami", () => {
  it.effect("returns null when no session is cached", () =>
    Effect.gen(function* () {
      const auth = yield* AppleAuth;
      const session = yield* auth.whoami;
      expect(session).toBeNull();
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          (() => {
            const { layer } = makeSessionStoreLayer();
            return Layer.mergeAll(
              makeAppleAuthLive(makeAppleUtilsStub()).pipe(Layer.provide(layer)),
              layer,
              InteractiveModeLive,
            );
          })(),
        ),
      ),
    ),
  );

  it.effect("returns null when cookies expired and apple-utils has no in-memory session", () =>
    Effect.gen(function* () {
      const auth = yield* AppleAuth;
      const session = yield* auth.whoami;
      expect(session).toBeNull();
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          (() => {
            const { layer } = makeSessionStoreLayer({
              session: {
                cookies: COOKIES_FIXTURE,
                username: "dev@example.com",
              },
            });
            const appleUtils = makeAppleUtilsStub({
              loginWithCookies: async () => null,
              getAnySessionInfo: () => null,
            });
            return Layer.mergeAll(
              makeAppleAuthLive(appleUtils).pipe(Layer.provide(layer)),
              layer,
              InteractiveModeLive,
            );
          })(),
        ),
      ),
    ),
  );

  it.effect("falls back to apple-utils in-memory session info when cookie restore fails", () =>
    Effect.gen(function* () {
      const auth = yield* AppleAuth;
      const session = yield* auth.whoami;
      expect(session).not.toBeNull();
      expect(session?.username).toBe("dev@example.com");
      expect(session?.teamId).toBe("TEAM-MEM");
      expect(session?.teamName).toBe("Memory Org");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          (() => {
            const { layer } = makeSessionStoreLayer({
              session: {
                cookies: COOKIES_FIXTURE,
                username: "dev@example.com",
              },
            });
            const appleUtils = makeAppleUtilsStub({
              loginWithCookies: async () => null,
              getAnySessionInfo: () =>
                ({
                  provider: makeProvider(500, "TEAM-MEM", "Memory Org"),
                }) as unknown as Session.SessionInfo,
            });
            return Layer.mergeAll(
              makeAppleAuthLive(appleUtils).pipe(Layer.provide(layer)),
              layer,
              InteractiveModeLive,
            );
          })(),
        ),
      ),
    ),
  );
});

describe("AppleAuth.logout", () => {
  it.effect("clears the cached session and calls Apple logout", () => {
    const { layer, state } = makeSessionStoreLayer({
      session: {
        cookies: COOKIES_FIXTURE,
        username: "dev@example.com",
      },
    });
    const logoutCalls: unknown[] = [];
    const appleUtils = makeAppleUtilsStub({
      logout: async (input) => {
        logoutCalls.push(input);
      },
    });
    return Effect.gen(function* () {
      const auth = yield* AppleAuth;
      yield* auth.logout;
      expect(state.clearCalls).toBe(1);
      // Without the Apple ID, apple-utils asks for it.
      expect(logoutCalls).toStrictEqual([{ username: "dev@example.com" }]);
      expect(state.active).toBeNull();
      expect(state.sessions.size).toBe(0);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          Layer.mergeAll(
            makeAppleAuthLive(appleUtils).pipe(Layer.provide(layer)),
            layer,
            InteractiveModeLive,
          ),
        ),
      ),
    );
  });
});

describe("AppleAuth.logoutAll", () => {
  it.effect("clears every cached account and calls Apple logout", () => {
    const { layer, state } = makeSessionStoreLayer({
      sessions: [
        { cookies: COOKIES_FIXTURE, username: "a@example.com" },
        { cookies: COOKIES_FIXTURE, username: "b@example.com" },
      ],
    });
    const logoutCalls: unknown[] = [];
    const appleUtils = makeAppleUtilsStub({
      logout: async (input) => {
        logoutCalls.push(input);
      },
    });
    return Effect.gen(function* () {
      const auth = yield* AppleAuth;
      yield* auth.logoutAll;
      expect(state.clearAllCalls).toBe(1);
      expect(state.sessions.size).toBe(0);
      expect(state.active).toBeNull();
      expect(logoutCalls).toStrictEqual([
        { username: "a@example.com" },
        { username: "b@example.com" },
      ]);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          Layer.mergeAll(
            makeAppleAuthLive(appleUtils).pipe(Layer.provide(layer)),
            layer,
            InteractiveModeLive,
          ),
        ),
      ),
    );
  });
});

describe("AppleAuth with several teams", () => {
  const TEAM_A = makeProvider(100, "AAAAAAAAAA", "Example A");
  const TEAM_B = makeProvider(200, "11111111-2222-3333-4444-555555555555", "Example B");

  /** A session whose provider is B while apple-utils took the first team, A. */
  const mixedState = () =>
    makeAuthState({
      teamId: "AAAAAAAAAA",
      providerId: TEAM_B.providerId,
      availableProviders: [TEAM_A, TEAM_B],
    });

  const run = <Value, Err, Req>(
    use: Effect.Effect<Value, Err, Req>,
    loginWithCookies: () => Promise<Session.AuthState | null>,
  ) => {
    const { layer } = makeSessionStoreLayer({
      session: { cookies: COOKIES_FIXTURE, username: "dev@example.com" },
    });
    const appleUtils = makeAppleUtilsStub({
      loginWithCookies,
      getTeams: async () => [
        { teamId: "AAAAAAAAAA", name: "Example A" },
        { teamId: "BBBBBBBBBB", name: "Example B" },
      ],
    });
    return use.pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          makeAppleAuthLive(appleUtils).pipe(Layer.provide(layer)),
          makeInteractiveModeLayer(false),
          cliRuntimeStub(),
        ),
      ),
    );
  };

  const state = () => {
    const mixed = mixedState();
    return { ...mixed, session: { ...mixed.session, provider: TEAM_B } };
  };

  it.effect("returns the team of the provider, not the one apple-utils took by itself", () =>
    Effect.gen(function* () {
      const [session, shown] = yield* run(
        Effect.gen(function* () {
          const auth = yield* AppleAuth;
          return [yield* auth.ensureLoggedIn(), yield* auth.whoami] as const;
        }),
        async () => state(),
      );
      expect(session).toMatchObject({ providerId: 200, teamId: "BBBBBBBBBB" });
      expect(shown).toMatchObject({ providerId: 200, teamId: "BBBBBBBBBB" });
    }),
  );

  it.effect("keeps apple-utils from asking on a terminal, and gives the terminal back", () =>
    Effect.gen(function* () {
      const seen: unknown[] = [];
      yield* onTerminal;
      const restore = async () => {
        seen.push(process.stdin.isTTY);
        return state();
      };
      yield* run(
        AppleAuth.use((auth) => Effect.andThen(auth.ensureLoggedIn(), auth.whoami)),
        restore,
      );
      yield* run(
        AppleAuth.use((auth) => auth.whoami),
        async () => {
          await restore();
          throw new Error("cookies expired");
        },
      );
      expect(seen).toStrictEqual([false, false, false]);
      expect(process.stdin.isTTY).toBe(true);
    }),
  );
});

describe("AppleAuth with a team that has no provider", () => {
  const PROVIDER = makeProvider(100, "PPPPPPPPPP", "Example");
  const state = () => {
    const base = makeAuthState({
      teamId: "EEEEEEEEEE",
      providerId: PROVIDER.providerId,
      availableProviders: [PROVIDER],
    });
    return { ...base, session: { ...base.session, provider: PROVIDER } };
  };
  const appleUtils = makeAppleUtilsStub({
    loginWithCookies: async () => state(),
    loginWithUserCredentials: async () => state(),
    getTeams: async () => [
      { teamId: "EEEEEEEEEE", name: "Example Enterprise" },
      { teamId: "PPPPPPPPPP", name: "Example" },
    ],
  });
  const services = (interactive: boolean) => {
    const { layer } = makeSessionStoreLayer({
      session: { cookies: COOKIES_FIXTURE, username: "dev@example.com" },
    });
    return Layer.mergeAll(
      NodeServices.layer,
      TestTerminal.layer(),
      makeAppleAuthLive(appleUtils).pipe(Layer.provide(layer)),
      makeInteractiveModeLayer(interactive),
      cliRuntimeStub(),
    );
  };

  it.effect("keeps the team picked during a login on a terminal", () =>
    Effect.gen(function* () {
      yield* onTerminal;
      yield* TestTerminal.inputText("dev@example.com\nsecret\n");
      const session = yield* AppleAuth.use((auth) => auth.ensureLoggedIn({ freshLogin: true }));
      expect(session).toMatchObject({ teamId: "EEEEEEEEEE", teamName: "Example Enterprise" });
      expect((yield* TestTerminal.output).join("")).not.toContain("Select");
    }).pipe(Effect.provide(services(true))),
  );

  it.effect("asks for the team on a restored session", () =>
    Effect.gen(function* () {
      yield* onTerminal;
      yield* TestTerminal.inputKey("enter");
      const session = yield* AppleAuth.use((auth) => auth.ensureLoggedIn());
      expect(session).toMatchObject({ username: "dev@example.com", teamId: "EEEEEEEEEE" });
    }).pipe(Effect.provide(services(true))),
  );

  it.effect("takes the provider's team without a question in a non-interactive run", () =>
    Effect.gen(function* () {
      yield* onTerminal;
      const session = yield* AppleAuth.use((auth) => auth.ensureLoggedIn());
      expect(session.teamId).toBe("PPPPPPPPPP");
      expect((yield* TestTerminal.output).join("")).toBe("");
    }).pipe(Effect.provide(services(false))),
  );
});

describe("what apple-utils prints itself", () => {
  /** Collects what reaches each stream, with stdout a terminal or redirected. */
  const captureOutput = (stdoutIsTerminal: boolean) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const output = { stdout: "", stderr: "" };
        const descriptors = {
          stdout: Object.getOwnPropertyDescriptor(process, "stdout"),
          stderr: Object.getOwnPropertyDescriptor(process, "stderr"),
        };
        const { log, error } = globalThis.console;
        const stream = (name: "stdout" | "stderr", isTTY: boolean) => ({
          isTTY,
          write: (text: string) => {
            output[name] += text;
            return true;
          },
        });
        const replaced = {
          stdout: stream("stdout", stdoutIsTerminal),
          stderr: stream("stderr", true),
          log: (text: string) => {
            output.stdout += `${text}\n`;
          },
        };
        Object.defineProperty(process, "stdout", { value: replaced.stdout, configurable: true });
        Object.defineProperty(process, "stderr", { value: replaced.stderr, configurable: true });
        globalThis.console.log = replaced.log;
        globalThis.console.error = (text: string) => {
          output.stderr += `${text}\n`;
        };
        return { output, replaced, original: { descriptors, log, error } };
      }),
      ({ original: { descriptors, log, error } }) =>
        Effect.sync(() => {
          Object.defineProperty(process, "stdout", descriptors.stdout ?? {});
          Object.defineProperty(process, "stderr", descriptors.stderr ?? {});
          globalThis.console.log = log;
          globalThis.console.error = error;
        }),
    );

  const printing = (answer: () => Session.AuthState | null) => async () => {
    process.stdout.write("Please enter the 6 digit code\n");
    globalThis.console.log("Team Example");
    await Promise.resolve();
    process.stdout.write("Logged in\n");
    return answer();
  };
  const PRINTED = "Please enter the 6 digit code\nTeam Example\nLogged in\n";

  const services = (appleUtils: AppleUtilsContract) => {
    const { layer } = makeSessionStoreLayer({
      session: { cookies: COOKIES_FIXTURE, username: "dev@example.com" },
    });
    return Layer.mergeAll(
      NodeServices.layer,
      TestTerminal.layer(),
      makeAppleAuthLive(appleUtils).pipe(Layer.provide(layer)),
      makeInteractiveModeLayer(true),
      cliRuntimeStub(),
    );
  };

  const login = Effect.gen(function* () {
    yield* TestTerminal.inputText("dev@example.com\nsecret\n");
    return yield* AppleAuth.use((auth) => auth.ensureLoggedIn({ freshLogin: true })).pipe(
      Effect.exit,
    );
  });

  it.effect.each([
    { name: "a login", answer: () => makeAuthState(), succeeds: true },
    {
      name: "a failed login",
      answer: () => {
        throw new Error("wrong code");
      },
      succeeds: false,
    },
  ])("goes to stderr during $name with stdout redirected", ({ answer, succeeds }) =>
    Effect.gen(function* () {
      const { output, replaced } = yield* captureOutput(false);
      const exit = yield* login.pipe(
        Effect.provide(
          services(makeAppleUtilsStub({ loginWithUserCredentials: printing(answer) })),
        ),
      );
      expect(Exit.isSuccess(exit)).toBe(succeeds);
      expect(output.stdout).toBe("");
      expect(output.stderr).toContain(PRINTED);
      expect(process.stdout).toBe(replaced.stdout);
      expect(globalThis.console.log).toBe(replaced.log);
    }),
  );

  it.effect("goes to stderr when a session is restored with stdout redirected", () =>
    Effect.gen(function* () {
      const { output, replaced } = yield* captureOutput(false);
      yield* AppleAuth.use((auth) => auth.whoami).pipe(
        Effect.provide(
          services(makeAppleUtilsStub({ loginWithCookies: printing(() => makeAuthState()) })),
        ),
      );
      expect(output).toStrictEqual({ stdout: "", stderr: PRINTED });
      expect(process.stdout).toBe(replaced.stdout);
      expect(globalThis.console.log).toBe(replaced.log);
    }),
  );

  it.effect("stays on stdout when that is a terminal", () =>
    Effect.gen(function* () {
      const { output } = yield* captureOutput(true);
      yield* login.pipe(
        Effect.provide(
          services(
            makeAppleUtilsStub({ loginWithUserCredentials: printing(() => makeAuthState()) }),
          ),
        ),
      );
      expect(output.stdout).toContain(PRINTED);
      expect(output.stderr).not.toContain("6 digit code");
    }),
  );
});

describe("the session cache apple-utils shares with other tools", () => {
  // Apple's own spelling of the Apple ID, which the store indexes in lower case.
  const USERNAME = "Dev@Example.com";

  /** apple-utils' own cache functions, on an empty home directory. */
  const setup = Effect.gen(function* () {
    const home = yield* scopedTempDir;
    yield* Effect.acquireRelease(
      Effect.sync(() => vi.stubEnv("HOME", home)),
      () => Effect.sync(() => vi.unstubAllEnvs()),
    );
    const authDir = path.join(home, ".app-store", "auth");
    const { layer } = makeSessionStoreLayer({
      session: { cookies: COOKIES_FIXTURE, username: USERNAME },
    });
    const appleUtils = makeAppleUtilsStub({
      // What `validateSessionAsync` does at the end of every login.
      loginWithCookies: async () => {
        await AppleUtils.CookieFileCache.writeCookiesToFileAsync({ username: USERNAME });
        return makeAuthState({ username: USERNAME });
      },
      logout: AppleUtils.Auth.logoutAsync,
      cookieFiles: AppleUtils.CookieFileCache,
    });
    return {
      copyPath: path.join(authDir, USERNAME, "cookie"),
      copies: Effect.promise(async () => {
        const entries = await readdir(authDir, { recursive: true }).catch((): string[] => []);
        return entries.filter((entry) => path.basename(entry) === "cookie");
      }),
      services: Layer.mergeAll(
        NodeServices.layer,
        makeAppleAuthLive(appleUtils).pipe(Layer.provide(layer)),
        makeInteractiveModeLayer(false),
        cliRuntimeStub(),
      ),
    };
  });

  const writeCopy = (file: string) =>
    Effect.promise(async () => {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, "{}", { mode: 0o644 });
    });

  it.effect("holds no copy after a restore", () =>
    Effect.gen(function* () {
      const { copies, services } = yield* setup;
      yield* AppleAuth.use((auth) => auth.ensureLoggedIn()).pipe(Effect.provide(services));
      expect(yield* copies).toStrictEqual([]);
      yield* AppleAuth.use((auth) => auth.whoami).pipe(Effect.provide(services));
      expect(yield* copies).toStrictEqual([]);
    }),
  );

  it.effect("keeps a copy that another tool made, for this user only", () =>
    Effect.gen(function* () {
      const { copyPath, copies, services } = yield* setup;
      yield* writeCopy(copyPath);
      yield* AppleAuth.use((auth) => auth.ensureLoggedIn()).pipe(Effect.provide(services));
      expect(yield* copies).toHaveLength(1);
      const { mode } = yield* Effect.promise(async () => stat(copyPath));
      expect(mode % 0o1000).toBe(0o600);
    }),
  );

  it.effect.each(["logout", "logoutAll"] as const)("loses its copy on %s", (method) =>
    Effect.gen(function* () {
      const { copyPath, copies, services } = yield* setup;
      yield* writeCopy(copyPath);
      yield* AppleAuth.use((auth) => auth[method]).pipe(Effect.provide(services));
      expect(yield* copies).toStrictEqual([]);
    }),
  );
});

describe("AppleAuth.buildRequestContext", () => {
  it.effect("omits providerId when undefined", () =>
    Effect.gen(function* () {
      const auth = yield* AppleAuth;
      const ctx = auth.buildRequestContext({
        username: "x@example.com",
        teamId: "TEAM",
        teamName: null,
        providerId: undefined,
      });
      expect(ctx).toStrictEqual({ teamId: "TEAM" });
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          (() => {
            const { layer } = makeSessionStoreLayer();
            return Layer.mergeAll(
              makeAppleAuthLive(makeAppleUtilsStub()).pipe(Layer.provide(layer)),
              layer,
              InteractiveModeLive,
            );
          })(),
        ),
      ),
    ),
  );

  it.effect("includes providerId when defined", () =>
    Effect.gen(function* () {
      const auth = yield* AppleAuth;
      const ctx = auth.buildRequestContext({
        username: "x@example.com",
        teamId: "TEAM",
        teamName: null,
        providerId: 42,
      });
      expect(ctx).toStrictEqual({ teamId: "TEAM", providerId: 42 });
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          (() => {
            const { layer } = makeSessionStoreLayer();
            return Layer.mergeAll(
              makeAppleAuthLive(makeAppleUtilsStub()).pipe(Layer.provide(layer)),
              layer,
              InteractiveModeLive,
            );
          })(),
        ),
      ),
    ),
  );
});

// Helpers re-exported for `unused` guard — AppleAuthError import ensures
// The test file remains in sync with the public exit-codes surface.
export type _Guard = AppleAuthError;
