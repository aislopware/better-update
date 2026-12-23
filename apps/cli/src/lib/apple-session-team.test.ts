import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { TestTerminal } from "effect/testing";

import type { Session } from "@expo/apple-utils";

import { CliRuntime } from "../services/cli-runtime";
import { displayTeamId, resolveSessionTeam } from "./apple-session-team";
import { AppleAuthError } from "./exit-codes";
import { makeInteractiveModeLayer } from "./interactive-mode";

const UUID_1 = "11111111-2222-3333-4444-555555555555";
const UUID_2 = "66666666-7777-8888-9999-000000000000";

const provider = (
  providerId: number,
  publicProviderId: string,
  name: string,
): Session.SessionProvider => ({
  providerId,
  publicProviderId,
  name,
  contentTypes: ["SOFTWARE"],
  subType: "ORGANIZATION",
});

const team = (teamId: string, name: string) => ({ teamId, name });

const TEAM_A = team("AAAAAAAAAA", "Example A");
const TEAM_B = team("BBBBBBBBBB", "Example B");
/** An in-house team, which has no App Store Connect provider. */
const TEAM_E = team("EEEEEEEEEE", "Example Enterprise");
const PROVIDER_A = provider(100, "AAAAAAAAAA", "Example A");
const PROVIDER_B = provider(200, "BBBBBBBBBB", "Example B");

interface Scenario {
  readonly teams: readonly { readonly teamId: string; readonly name: string }[];
  readonly providers: readonly Session.SessionProvider[];
  /** Default: the first provider. */
  readonly current?: Session.SessionProvider;
  /** The team in apple-utils' answer. Default: the first of the list. */
  readonly teamId?: string;
  readonly askedByAppleUtils?: boolean;
  readonly interactive?: boolean;
  readonly env?: string;
}

const run = (scenario: Scenario, keys: readonly string[] = []) => {
  const switches: number[] = [];
  const current = scenario.current ?? scenario.providers[0]!;
  const state = {
    username: "dev@example.com",
    context: {
      providerId: current.providerId,
      teamId: scenario.teamId ?? scenario.teams[0]?.teamId,
    },
    session: { provider: current, availableProviders: scenario.providers },
  } as unknown as Session.AuthState;
  return Effect.gen(function* () {
    yield* Effect.all(keys.map((key) => TestTerminal.inputKey(key)));
    const result = yield* Effect.result(
      resolveSessionTeam(
        {
          Session: {
            setSessionProviderIdAsync: async (id) => {
              switches.push(id);
            },
          },
          Teams: { getTeamsAsync: async () => scenario.teams },
        },
        state,
        { askedByAppleUtils: scenario.askedByAppleUtils ?? false },
      ),
    );
    const output = (yield* TestTerminal.output).join("");
    return { result, switches, output };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        TestTerminal.layer(),
        makeInteractiveModeLayer(scenario.interactive ?? true),
        Layer.succeed(CliRuntime, {
          argv: [],
          platform: "linux",
          cwd: Effect.succeed("/"),
          getEnv: (name: string) =>
            Effect.succeed(name === "APPLE_PROVIDER_ID" ? scenario.env : undefined),
          homeDirectory: Effect.succeed("/"),
          userName: Effect.succeed("test"),
          commandEnvironment: () => Effect.succeed({}),
          setExitCode: () => Effect.void,
        }),
      ),
    ),
  );
};

const picked = (teamId: string, providerId: number) => ({
  _tag: "Success",
  success: { teamId, providerId },
});

describe("a team without an App Store Connect provider", () => {
  const scenario: Scenario = { teams: [TEAM_B, TEAM_E], providers: [PROVIDER_B] };

  it.effect("can be chosen on a restored session", () =>
    Effect.gen(function* () {
      const { result, switches, output } = yield* run(scenario, ["down", "enter"]);
      expect(result).toMatchObject(picked("EEEEEEEEEE", 200));
      expect(result).toMatchObject({ success: { teamName: "Example Enterprise" } });
      expect(switches).toStrictEqual([]);
      expect(output).toContain("Select Apple Developer team:");
    }),
  );

  it.effect("does not hide the team that has one", () =>
    Effect.gen(function* () {
      const { result } = yield* run(scenario, ["enter"]);
      expect(result).toMatchObject(picked("BBBBBBBBBB", 200));
    }),
  );

  it.effect("stays the user's answer to apple-utils, without another question", () =>
    Effect.gen(function* () {
      const answered = { ...scenario, teamId: "EEEEEEEEEE", askedByAppleUtils: true };
      const { result, output } = yield* run(answered);
      expect(result).toMatchObject(picked("EEEEEEEEEE", 200));
      expect(output).toBe("");
      const fixedProvider = yield* run({ ...answered, env: "200" });
      expect(fixedProvider.result).toMatchObject(picked("EEEEEEEEEE", 200));
      expect(fixedProvider.output).toBe("");
    }),
  );

  it.effect("is not taken when apple-utils took it by itself", () =>
    Effect.gen(function* () {
      const { result, output } = yield* run({
        ...scenario,
        teamId: "EEEEEEEEEE",
        interactive: false,
      });
      expect(result).toMatchObject(picked("BBBBBBBBBB", 200));
      expect(output).toBe("");
    }),
  );

  it.effect("can be chosen when it is the only team", () =>
    Effect.gen(function* () {
      const only: Scenario = { teams: [TEAM_E], providers: [PROVIDER_B] };
      const byTeam = yield* run(only, ["enter"]);
      expect(byTeam.result).toMatchObject(picked("EEEEEEEEEE", 200));
      const byProvider = yield* run(only, ["down", "enter"]);
      expect(byProvider.result).toMatchObject(picked("BBBBBBBBBB", 200));
      expect(byProvider.output).toContain("Example B [App Store Connect only] (200)");
    }),
  );
});

describe("the question on a session with several teams", () => {
  it.effect("is one, for the team, and the provider follows", () =>
    Effect.gen(function* () {
      const { result, switches, output } = yield* run(
        { teams: [TEAM_A, TEAM_B, TEAM_E], providers: [PROVIDER_A, PROVIDER_B] },
        ["down", "enter"],
      );
      expect(result).toMatchObject(picked("BBBBBBBBBB", 200));
      expect(switches).toStrictEqual([200]);
      expect(output).not.toContain("Select App Store Connect provider:");
    }),
  );

  it.effect("is one, for the provider, when every team has one", () =>
    Effect.gen(function* () {
      const { result, switches, output } = yield* run(
        { teams: [TEAM_A, TEAM_B], providers: [PROVIDER_A, PROVIDER_B] },
        ["down", "enter"],
      );
      expect(result).toMatchObject(picked("BBBBBBBBBB", 200));
      expect(switches).toStrictEqual([200]);
      expect(output).not.toContain("Select Apple Developer team");
    }),
  );

  it.effect("is not repeated after apple-utils asked it", () =>
    Effect.gen(function* () {
      const { result, switches, output } = yield* run({
        teams: [TEAM_A, TEAM_B],
        providers: [PROVIDER_A, PROVIDER_B],
        current: PROVIDER_B,
        teamId: "BBBBBBBBBB",
        askedByAppleUtils: true,
      });
      expect(result).toMatchObject(picked("BBBBBBBBBB", 200));
      expect(switches).toStrictEqual([]);
      expect(output).toBe("");
    }),
  );

  it.effect("is not repeated after apple-utils asked for the provider only", () =>
    Effect.gen(function* () {
      const { result, output } = yield* run({
        teams: [TEAM_E],
        providers: [PROVIDER_A, PROVIDER_B],
        current: PROVIDER_B,
        askedByAppleUtils: true,
      });
      expect(result).toMatchObject(picked("BBBBBBBBBB", 200));
      expect(output).toBe("");
    }),
  );

  it.effect("is not asked when APPLE_PROVIDER_ID answers it", () =>
    Effect.gen(function* () {
      const { result, switches, output } = yield* run({
        teams: [TEAM_A, TEAM_B, TEAM_E],
        providers: [PROVIDER_A, PROVIDER_B],
        env: "200",
      });
      expect(result).toMatchObject(picked("BBBBBBBBBB", 200));
      expect(switches).toStrictEqual([200]);
      expect(output).toBe("");
    }),
  );
});

describe("a provider with a UUID", () => {
  const suffixed = provider(300, UUID_1, "Example B Ltd");

  it.effect("finds its team when its name has a suffix", () =>
    Effect.gen(function* () {
      const { result } = yield* run({
        teams: [TEAM_A, TEAM_B],
        providers: [suffixed],
        interactive: false,
      });
      expect(result).toMatchObject(picked("BBBBBBBBBB", 300));
    }),
  );

  it.effect("prefers the team with exactly its name", () =>
    Effect.gen(function* () {
      const { result } = yield* run({
        teams: [TEAM_B, team("CCCCCCCCCC", "Example B Ltd")],
        providers: [suffixed],
        interactive: false,
      });
      expect(result).toMatchObject(picked("CCCCCCCCCC", 300));
    }),
  );

  it.effect("belongs to the only team, whatever its name", () =>
    Effect.gen(function* () {
      const { result, output } = yield* run({ teams: [TEAM_A], providers: [suffixed] });
      expect(result).toMatchObject(picked("AAAAAAAAAA", 300));
      expect(output).toBe("");
    }),
  );

  it.effect.each([
    ["no team has its name", [TEAM_A, TEAM_E]],
    [
      "two teams have its name",
      [TEAM_A, team("CCCCCCCCCC", "Example B Ltd"), team("DDDDDDDDDD", "Example B Ltd")],
    ],
  ] as const)("fails a non-interactive run when %s", ([, teams]) =>
    Effect.gen(function* () {
      const { result, output } = yield* run({ teams, providers: [suffixed], interactive: false });
      expect(result).toMatchObject({ _tag: "Failure", failure: expect.any(AppleAuthError) });
      const { failure } = result as unknown as { readonly failure: AppleAuthError };
      expect(failure.message).toContain(`"Example B Ltd" (300)`);
      // Only the teams that it can be.
      expect(failure.message.includes("AAAAAAAAAA")).toBe(teams.length === 2);
      expect(output).toBe("");
    }),
  );

  it.effect("goes with either of two teams of the same name", () =>
    Effect.gen(function* () {
      const twins = [team("CCCCCCCCCC", "Example B Ltd"), team("DDDDDDDDDD", "Example B Ltd")];
      const { result, switches } = yield* run(
        { teams: [TEAM_A, ...twins], providers: [PROVIDER_A, suffixed] },
        ["down", "down", "enter"],
      );
      expect(result).toMatchObject(picked("DDDDDDDDDD", 300));
      expect(switches).toStrictEqual([300]);
    }),
  );

  it.effect("asks for its team when the environment names it and no name matches", () =>
    Effect.gen(function* () {
      const { result, output } = yield* run(
        {
          teams: [TEAM_A, TEAM_E],
          providers: [PROVIDER_A, provider(400, UUID_2, "Other Name")],
          env: "400",
        },
        ["down", "enter"],
      );
      expect(result).toMatchObject(picked("EEEEEEEEEE", 400));
      expect(output).toContain('Select the Apple Developer team of "Other Name":');
    }),
  );

  it.effect("shows its own id rather than a guess", () =>
    Effect.gen(function* () {
      const appleUtils = (teams: Scenario["teams"]) => ({
        Session: { setSessionProviderIdAsync: async () => undefined },
        Teams: { getTeamsAsync: async () => teams },
      });
      expect(yield* displayTeamId(appleUtils([TEAM_A, TEAM_B]), suffixed)).toBe("BBBBBBBBBB");
      expect(yield* displayTeamId(appleUtils([TEAM_A, TEAM_E]), suffixed)).toBe(UUID_1);
    }),
  );
});
