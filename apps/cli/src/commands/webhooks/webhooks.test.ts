import { it } from "@effect/vitest";
import { Effect } from "effect";

import { runStubbedCommand } from "../../lib/test-command";
import { webhooksCommand } from "./index";

import type { ApiClient } from "../../services/api-client";

const NOTICE = "Webhook events are not delivered yet; this subscription is only stored.";

const webhook = {
  id: "wh-1",
  organizationId: "org-1",
  projectId: null,
  name: "Deploy notifier",
  url: "https://example.com/hook",
  events: ["update.published"],
  enabled: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const api = {
  webhooks: {
    list: () => Effect.succeed({ items: [webhook] }),
    get: () => Effect.succeed(webhook),
    update: () => Effect.succeed(webhook),
    create: () => Effect.succeed({ ...webhook, secret: "signing-secret" }),
    delete: () => Effect.succeed({}),
  },
} as unknown as ApiClient;

const COMMANDS = [
  ["create", "--name", "Deploy notifier", "--url", webhook.url, "--events", "update.published"],
  ["update", "wh-1", "--name", "Deploy notifier"],
  ["list"],
  ["view", "wh-1"],
];

describe("webhooks", () => {
  it.effect.each(COMMANDS)("%s says on stderr that nothing is delivered", (args) =>
    Effect.gen(function* () {
      const human = yield* runStubbedCommand(webhooksCommand, args, { api });
      expect(human.exitCode).toBe(0);
      expect(human.stderr).toBe(NOTICE);
      expect(human.stdout).toContain(webhook.url);
      expect(human.stdout).not.toContain(NOTICE);
    }),
  );

  it.effect.each(COMMANDS)("%s --json keeps stdout to its one document", (args) =>
    Effect.gen(function* () {
      const json = yield* runStubbedCommand(webhooksCommand, args, { api, json: true });
      expect(json.exitCode).toBe(0);
      expect(json.stderr).toBe(NOTICE);
      expect(JSON.parse(json.stdout)).toMatchObject({ ok: true });
      expect(json.stdout).not.toContain(NOTICE);
    }),
  );

  it.effect("delete --json prints one document with the deleted id", () =>
    Effect.gen(function* () {
      const json = yield* runStubbedCommand(webhooksCommand, ["delete", "wh-1", "--yes"], {
        api,
        json: true,
      });
      expect(json.exitCode).toBe(0);
      expect(JSON.parse(json.stdout)).toMatchObject({
        ok: true,
        data: { id: "wh-1", deleted: true },
      });
    }),
  );
});
