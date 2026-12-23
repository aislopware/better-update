import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import type { Context } from "effect";

import { quietServices } from "../lib/test-fake-tools";
import { AppleAuth } from "../services/apple-auth";
import { iosMenu } from "./credentials-manager-ios";

// eslint-disable-next-line import-plugin/no-namespace -- vi.mock factory return must satisfy the full module namespace type
import type * as ManagerModule from "../lib/credentials-manager";
// eslint-disable-next-line import-plugin/no-namespace -- same reason
import type * as PromptsModule from "../lib/prompts";
import type { ApiClient } from "../services/api-client";

interface TextOptions {
  readonly defaultValue?: string;
}

const mocks = vi.hoisted(() => ({
  promptSelect: vi.fn<(message: string) => string>(),
  promptText: vi.fn<(message: string, options?: TextOptions) => string>(),
  uploadCredential: vi.fn<(input: unknown) => unknown>(),
}));

vi.mock(import("../lib/prompts"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    promptSelect: (message: string) => Effect.sync(() => mocks.promptSelect(message)),
    promptText: (message: string, options?: TextOptions) =>
      Effect.sync(() => mocks.promptText(message, options)),
    promptIssuerId: () => Effect.succeed("00000000-0000-4000-8000-000000000000"),
  } as unknown as typeof PromptsModule;
});

vi.mock(import("../lib/credentials-manager"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    uploadCredential: (_api: unknown, input: unknown) =>
      Effect.sync(() => mocks.uploadCredential(input)),
  } as unknown as typeof ManagerModule;
});

const TEAM_ROW = "00000000-0000-4000-8000-00000000000a";

const updates: unknown[] = [];

const api = {
  appleTeams: {
    list: () =>
      Effect.succeed({ items: [{ id: TEAM_ROW, appleTeamId: "AAAAAAAAAA", name: "Team A" }] }),
  },
  ascApiKeys: {
    list: () => Effect.succeed({ items: [{ id: "asc-a", appleTeamId: TEAM_ROW }] }),
  },
  applePushKeys: { list: () => Effect.succeed({ items: [] }) },
  iosBundleConfigurations: {
    list: () =>
      Effect.succeed({
        items: [
          {
            id: "config-1",
            bundleIdentifier: "com.example.app",
            distributionType: "APP_STORE",
            appleTeamId: TEAM_ROW,
          },
        ],
      }),
    update: (args: unknown) =>
      Effect.sync(() => {
        updates.push(args);
        return {};
      }),
  },
} as unknown as ApiClient;

/** Walk the iOS menu with these picks, then back out of it. */
const walk = (...picks: readonly string[]) => {
  for (const pick of picks) {
    mocks.promptSelect.mockReturnValueOnce(pick);
  }
  mocks.promptSelect.mockReturnValue("__back__");
  return iosMenu({
    api,
    projectId: "project-1",
    iosBundleId: undefined,
    androidPackage: undefined,
  }).pipe(
    Effect.provide(
      Layer.merge(
        quietServices,
        Layer.succeed(AppleAuth, "unused" as unknown as Context.Service.Shape<typeof AppleAuth>),
      ),
    ),
  );
};

beforeEach(() => {
  updates.length = 0;
  // The user types a key ID and accepts every default.
  mocks.promptText.mockImplementation((message, options) => {
    if (message.includes("key ID")) {
      return "KEY1234567";
    }
    return options?.defaultValue ?? "key.p8";
  });
  mocks.uploadCredential.mockReturnValue({ id: "stored-1", name: "KEY1234567" });
});

describe(iosMenu, () => {
  it.effect("suggests Apple's Team ID, not the internal team id, for a push key", () =>
    Effect.gen(function* () {
      yield* walk("push", "add", "upload");

      expect(mocks.uploadCredential).toHaveBeenCalledWith(
        expect.objectContaining({ type: "push-key", appleTeamIdentifier: "AAAAAAAAAA" }),
      );
    }),
  );

  it.effect("sets up a push key on the bundle configuration's team", () =>
    Effect.gen(function* () {
      yield* walk("push", "setup", "upload");

      expect(mocks.uploadCredential).toHaveBeenCalledWith(
        expect.objectContaining({ appleTeamIdentifier: "AAAAAAAAAA" }),
      );
      expect(updates).toStrictEqual([
        { params: { id: "config-1" }, payload: { applePushKeyId: "stored-1" } },
      ]);
    }),
  );

  it.effect("links an uploaded ASC API key to the bundle configuration's team", () =>
    Effect.gen(function* () {
      yield* walk("asc", "setup", "upload");

      expect(mocks.uploadCredential).toHaveBeenCalledWith(
        expect.objectContaining({ type: "asc-api-key", appleTeamIdentifier: "AAAAAAAAAA" }),
      );
      expect(updates).toStrictEqual([
        { params: { id: "config-1" }, payload: { ascApiKeyId: "stored-1" } },
      ]);
    }),
  );

  it.effect("asks for the team of an ASC API key added on its own", () =>
    Effect.gen(function* () {
      mocks.promptText.mockImplementation((message) =>
        message.startsWith("Apple Team ID") ? " bbbbbbbbbb " : "KEY1234567",
      );

      yield* walk("asc", "upload");

      expect(mocks.uploadCredential).toHaveBeenCalledWith(
        expect.objectContaining({ appleTeamIdentifier: "BBBBBBBBBB" }),
      );
    }),
  );
});
