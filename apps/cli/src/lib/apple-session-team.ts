import { Effect } from "effect";

import type { Session } from "@expo/apple-utils";

import { readEnvProviderId, resolveProvider, switchSessionProvider } from "./apple-auth";
import { isAppleTeamId } from "./apple-team-identifier";
import { AppleAuthError } from "./exit-codes";
import { formatCause } from "./format-error";
import { InteractiveMode } from "./interactive-mode";
import { promptAutocomplete } from "./prompts";

import type { ProviderSwitcher } from "./apple-auth";

type SessionProvider = Session.SessionProvider;

interface AppleTeam {
  readonly teamId: string;
  readonly name: string;
  readonly type?: string;
}

interface TeamDirectory extends ProviderSwitcher {
  readonly Teams: { readonly getTeamsAsync: () => Promise<readonly AppleTeam[]> };
}

interface SessionTeam {
  readonly teamId: string;
  readonly teamName: string;
  readonly providerId: number;
}

type TeamChoice =
  | { readonly kind: "team"; readonly team: AppleTeam }
  | { readonly kind: "provider"; readonly provider: SessionProvider };

const PICKER = { placeholder: "Type to filter…", maxItems: 10 };

const listTeams = (appleUtils: TeamDirectory) =>
  Effect.tryPromise({
    try: async () => appleUtils.Teams.getTeamsAsync(),
    catch: (cause) =>
      new AppleAuthError({
        message: `Failed to list Apple Developer teams: ${formatCause(cause)}`,
      }),
  });

const describeTeam = (team: AppleTeam): string =>
  `${team.name}${team.type === undefined ? "" : ` [${team.type}]`} (${team.teamId})`;

// How apple-utils pairs a provider with a team: Apple can add to the team's name.
const extendsTeamName = (provider: SessionProvider, team: AppleTeam): boolean =>
  team.name.length > 0 && provider.name.startsWith(team.name);

/**
 * The Developer Portal teams that an App Store Connect provider can be. Its
 * `publicProviderId` is the Team ID for most, but a UUID for some, and then the
 * name is all that both sides share. More than one means that Apple's data does
 * not tell; none means that the Apple ID is in no team of that provider.
 */
const teamsOfProvider = (
  provider: SessionProvider,
  teams: readonly AppleTeam[],
): readonly AppleTeam[] => {
  if (isAppleTeamId(provider.publicProviderId)) {
    return teams.filter((team) => team.teamId === provider.publicProviderId);
  }
  if (teams.length === 1) {
    return teams;
  }
  const sameName = teams.filter((team) => team.name === provider.name);
  return sameName.length > 0 ? sameName : teams.filter((team) => extendsTeamName(provider, team));
};

const isTeamOf = (
  team: AppleTeam,
  provider: SessionProvider,
  teams: readonly AppleTeam[],
): boolean => teamsOfProvider(provider, teams).some((entry) => entry.teamId === team.teamId);

/** The provider's Team ID, or undefined when it takes a person to tell. */
const knownTeamId = (
  provider: SessionProvider,
  teams: readonly AppleTeam[],
): string | undefined => {
  if (isAppleTeamId(provider.publicProviderId)) {
    return provider.publicProviderId;
  }
  const [team, ...others] = teamsOfProvider(provider, teams);
  return others.length === 0 ? team?.teamId : undefined;
};

/**
 * The Team ID to show for a provider. Never asks: a provider whose team is not
 * clear shows its own id.
 */
export const displayTeamId = (
  appleUtils: TeamDirectory,
  provider: SessionProvider,
): Effect.Effect<string> =>
  isAppleTeamId(provider.publicProviderId)
    ? Effect.succeed(provider.publicProviderId)
    : listTeams(appleUtils).pipe(
        Effect.map((teams) => knownTeamId(provider, teams) ?? provider.publicProviderId),
        Effect.orElseSucceed(() => provider.publicProviderId),
      );

/**
 * The Team ID for portal calls, which reject a provider's UUID. Asks when the
 * provider does not decide the team, and fails when nobody can answer: a guess
 * would create certificates and keys in another team.
 */
const requireTeamId = (provider: SessionProvider, teams: readonly AppleTeam[]) =>
  Effect.gen(function* () {
    const known = knownTeamId(provider, teams);
    if (known !== undefined) {
      return known;
    }
    if (teams.length === 0) {
      // No portal access at all, so the id only names the session.
      return provider.publicProviderId;
    }
    const matching = teamsOfProvider(provider, teams);
    const options = matching.length > 0 ? matching : teams;
    const mode = yield* InteractiveMode;
    if (!mode.allow) {
      return yield* new AppleAuthError({
        message: `Cannot tell which Apple Developer team belongs to the App Store Connect provider "${provider.name}" (${provider.providerId}). It can be ${options.map(describeTeam).join(", ")}. Re-run in a terminal to choose the team.`,
      });
    }
    return yield* promptAutocomplete(
      `Select the Apple Developer team of "${provider.name}":`,
      options.map((team) => ({ value: team.teamId, label: describeTeam(team) })),
      PICKER,
    );
  });

/** The provider that goes with a team, preferring one that is no other team's. */
const providerOfTeam = (
  team: AppleTeam,
  teams: readonly AppleTeam[],
  providers: readonly SessionProvider[],
  current: SessionProvider,
): SessionProvider | undefined => {
  const possible = providers.filter((provider) => isTeamOf(team, provider, teams));
  const certain = possible.filter((provider) => knownTeamId(provider, teams) === team.teamId);
  const best = certain.length > 0 ? certain : possible;
  return best.find((provider) => provider.providerId === current.providerId) ?? best[0];
};

const promptTeam = (teams: readonly AppleTeam[], providers: readonly SessionProvider[]) =>
  promptAutocomplete<TeamChoice>(
    "Select Apple Developer team:",
    [
      ...teams.map((team) => ({
        value: { kind: "team" as const, team },
        label: describeTeam(team),
      })),
      // App Store Connect access does not take a membership of the team. A UUID can
      // still be one of the teams above, under another name.
      ...providers
        .filter((provider) => teamsOfProvider(provider, teams).length === 0)
        .map((provider) => ({
          value: { kind: "provider" as const, provider },
          label: `${provider.name} [${isAppleTeamId(provider.publicProviderId) ? "App Store Connect only" : provider.subType}] (${provider.providerId})`,
        })),
    ],
    PICKER,
  );

interface SessionContext {
  readonly appleUtils: TeamDirectory;
  readonly teams: Effect.Effect<readonly AppleTeam[], AppleAuthError>;
  readonly providers: readonly SessionProvider[];
  /** The provider that the session is on. */
  readonly current: SessionProvider;
}

const withProvider = (context: SessionContext, provider: SessionProvider) =>
  Effect.gen(function* () {
    // Most providers name their team, which saves a request.
    const teams = isAppleTeamId(provider.publicProviderId) ? [] : yield* context.teams;
    return {
      teamId: yield* requireTeamId(provider, teams),
      teamName: provider.name,
      providerId: provider.providerId,
    } satisfies SessionTeam;
  });

const withTeam = (team: AppleTeam, provider: SessionProvider): SessionTeam => ({
  teamId: team.teamId,
  teamName: team.name,
  providerId: provider.providerId,
});

const switchTo = ({ appleUtils, current }: SessionContext, provider: SessionProvider) =>
  provider.providerId === current.providerId
    ? Effect.void
    : switchSessionProvider(appleUtils, provider.providerId);

/** Take a chosen team, on its own provider when it has one. */
const withChosenTeam = (context: SessionContext, team: AppleTeam) =>
  Effect.gen(function* () {
    const { providers, current } = context;
    const provider = providerOfTeam(team, yield* context.teams, providers, current) ?? current;
    yield* switchTo(context, provider);
    return withTeam(team, provider);
  });

interface AppleUtilsAnswers {
  readonly team: AppleTeam | undefined;
  readonly provider: SessionProvider | undefined;
}

/** What the user told apple-utils during a login in which it was free to ask. */
const readAppleUtilsAnswers = (
  { teams, providers, current }: SessionContext,
  teamId: string | undefined,
): Effect.Effect<AppleUtilsAnswers, AppleAuthError> =>
  teams.pipe(
    Effect.map((all) => {
      const team = all.find((entry) => entry.teamId === teamId);
      // It asks for the provider only when it finds none by the team's name.
      const askedProvider =
        team !== undefined &&
        providers.length > 1 &&
        !providers.some((provider) => extendsTeamName(provider, team));
      return {
        team: all.length > 1 ? team : undefined,
        provider: askedProvider ? current : undefined,
      };
    }),
  );

const resolveWithoutProviderEnv = (context: SessionContext, answers: AppleUtilsAnswers) =>
  Effect.gen(function* () {
    if (answers.team !== undefined) {
      return answers.provider === undefined
        ? yield* withChosenTeam(context, answers.team)
        : withTeam(answers.team, answers.provider);
    }
    if (answers.provider !== undefined) {
      return yield* withProvider(context, answers.provider);
    }
    const teams = yield* context.teams;
    const everyTeamHasProvider = teams.every((team) =>
      context.providers.some((provider) => knownTeamId(provider, teams) === team.teamId),
    );
    if (everyTeamHasProvider) {
      return undefined;
    }
    const choice = yield* promptTeam(teams, context.providers);
    if (choice.kind === "team") {
      return yield* withChosenTeam(context, choice.team);
    }
    yield* switchTo(context, choice.provider);
    return yield* withProvider(context, choice.provider);
  });

/**
 * Settle the team and the App Store Connect provider of a session that Apple
 * accepted. The provider mostly decides the team, but a team can have none of
 * its own (an in-house team often does not), so the team is asked for whenever
 * no provider leads to it. The choice is made per run and never cached, so a
 * wrong pick can be corrected on the next one.
 *
 * `askedByAppleUtils` says that apple-utils was free to ask its own questions in
 * this login. Its answers stand and are not asked for again. Otherwise the team
 * in `state` is only the first one of the list, which says nothing.
 */
export const resolveSessionTeam = (
  appleUtils: TeamDirectory,
  state: Session.AuthState,
  { askedByAppleUtils }: { readonly askedByAppleUtils: boolean },
) =>
  Effect.gen(function* () {
    const { availableProviders, provider: current } = state.session;
    const providers = availableProviders.length > 0 ? availableProviders : [current];
    const teams = yield* Effect.cached(listTeams(appleUtils));
    const context: SessionContext = { appleUtils, teams, providers, current };
    const answers = askedByAppleUtils
      ? yield* readAppleUtilsAnswers(context, state.context.teamId)
      : { team: undefined, provider: undefined };

    const mode = yield* InteractiveMode;
    const envProviderId = yield* readEnvProviderId;
    if (mode.allow && envProviderId === undefined) {
      const chosen = yield* resolveWithoutProviderEnv(context, answers);
      if (chosen !== undefined) {
        return chosen;
      }
    }

    const resolution = yield* resolveProvider(appleUtils, availableProviders, current.providerId);
    const provider = resolution.switched
      ? providers.find((entry) => entry.providerId === resolution.providerId)
      : current;
    if (provider === undefined) {
      return yield* new AppleAuthError({
        message: `Selected provider ${String(resolution.providerId)} not in available providers list.`,
      });
    }
    if (answers.team !== undefined && !resolution.switched) {
      // The environment names the provider, which says nothing about a team without one.
      const owner = providerOfTeam(answers.team, yield* teams, providers, current);
      if (owner === undefined || owner.providerId === provider.providerId) {
        return withTeam(answers.team, provider);
      }
    }
    return yield* withProvider(context, provider);
  });
