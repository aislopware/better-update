import { compact } from "@better-update/type-guards";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { ManagementApi } from "../api";
import { logAudit } from "../audit/logger";
import { CurrentActor } from "../auth/current-actor";
import { assertOrgOwnership, assertProjectOwnership } from "../auth/ownership";
import { assertPermission } from "../auth/permissions";
import { toApiBadRequestReadEffect, toApiWriteEffect } from "../http/to-api-effect";
import { toDbNull } from "../lib/nullable";
import { WebhookRepo } from "../repositories/webhooks";

import type { WebhookModel } from "../repositories/webhooks";

const WEBHOOK_EVENTS = ["update.published", "build.completed"] as const;
type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

const isWebhookEvent = (value: string): value is WebhookEvent =>
  (WEBHOOK_EVENTS as readonly string[]).includes(value);

const filterWebhookEvents = (events: readonly string[]): readonly WebhookEvent[] =>
  events.filter(isWebhookEvent);

const toApiWebhook = (model: WebhookModel) => ({
  id: model.id,
  organizationId: model.organizationId,
  projectId: model.projectId,
  name: model.name,
  url: model.url,
  events: filterWebhookEvents(model.events),
  enabled: model.enabled,
  createdAt: model.createdAt,
  updatedAt: model.updatedAt,
});

const randomSecret = (): string => {
  const buf = new Uint8Array(32);
  crypto.getRandomValues(buf);
  return [...buf].map((byte) => byte.toString(16).padStart(2, "0")).join("");
};

// Nothing sends these events yet: subscriptions are only stored. A release that
// adds delivery must start every existing row disabled until an admin enables it
// again, send only to https URLs, and block private addresses.
export const WebhooksGroupLive = HttpApiBuilder.group(ManagementApi, "webhooks", (handlers) =>
  handlers
    .handle("list", () =>
      toApiBadRequestReadEffect(
        Effect.gen(function* () {
          yield* assertPermission("webhook", "read");
          const ctx = yield* CurrentActor;
          const repo = yield* WebhookRepo;
          const items = yield* repo.listByOrg({ organizationId: ctx.organizationId });
          return { items: items.map(toApiWebhook) };
        }),
      ),
    )
    .handle("create", ({ payload }) =>
      toApiWriteEffect(
        Effect.gen(function* () {
          yield* assertPermission("webhook", "create");
          if (payload.projectId !== undefined) {
            yield* assertProjectOwnership(payload.projectId);
          }
          const ctx = yield* CurrentActor;
          const repo = yield* WebhookRepo;
          const id = crypto.randomUUID();
          const now = new Date().toISOString();
          const secret = randomSecret();
          yield* repo.insert({
            id,
            organizationId: ctx.organizationId,
            projectId: toDbNull(payload.projectId),
            name: payload.name,
            url: payload.url,
            secret,
            events: payload.events,
            enabled: true,
            createdAt: now,
            updatedAt: now,
          });
          yield* logAudit({
            action: "webhook.create",
            resourceType: "webhook",
            resourceId: id,
            metadata: { url: payload.url, events: payload.events },
          });
          const model = yield* repo.findById({ id });
          return { ...toApiWebhook(model), secret };
        }),
      ),
    )
    .handle("get", ({ params }) =>
      toApiBadRequestReadEffect(
        Effect.gen(function* () {
          yield* assertPermission("webhook", "read");
          const repo = yield* WebhookRepo;
          const model = yield* repo.findById({ id: params.id });
          yield* assertOrgOwnership(model.organizationId, `Webhook ${params.id}`);
          return toApiWebhook(model);
        }),
      ),
    )
    .handle("update", ({ params, payload }) =>
      toApiBadRequestReadEffect(
        Effect.gen(function* () {
          yield* assertPermission("webhook", "update");
          const repo = yield* WebhookRepo;
          const existing = yield* repo.findById({ id: params.id });
          yield* assertOrgOwnership(existing.organizationId, `Webhook ${params.id}`);
          const model = yield* repo.update({
            id: params.id,
            updatedAt: new Date().toISOString(),
            ...compact({
              name: payload.name,
              url: payload.url,
              events: payload.events,
              enabled: payload.enabled,
            }),
          });
          yield* logAudit({
            action: "webhook.update",
            resourceType: "webhook",
            resourceId: params.id,
          });
          return toApiWebhook(model);
        }),
      ),
    )
    .handle("delete", ({ params }) =>
      toApiBadRequestReadEffect(
        Effect.gen(function* () {
          yield* assertPermission("webhook", "delete");
          const ctx = yield* CurrentActor;
          const repo = yield* WebhookRepo;
          // Org-scoped delete: stays idempotent (`deleted: 0` for a missing id)
          // AND closes the cross-org IDOR — another org's webhook id matches 0 rows
          // here, so it is neither leaked nor deletable.
          const result = yield* repo.delete({ id: params.id, organizationId: ctx.organizationId });
          yield* logAudit({
            action: "webhook.delete",
            resourceType: "webhook",
            resourceId: params.id,
          });
          return result;
        }),
      ),
    ),
);
