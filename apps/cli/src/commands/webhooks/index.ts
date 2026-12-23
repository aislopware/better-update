import { Command } from "effect/cli";

import { NOT_DELIVERED_NOTICE } from "../../lib/webhook-notice";
import { createWebhookCommand } from "./create";
import { deleteWebhookCommand } from "./delete";
import { listWebhooksCommand } from "./list";
import { updateWebhookCommand } from "./update";
import { viewWebhookCommand } from "./view";

export const webhooksCommand = Command.make("webhooks").pipe(
  Command.withDescription(
    `Manage event subscriptions (update.published, build.completed). ${NOT_DELIVERED_NOTICE}`,
  ),
  Command.withSubcommands([
    listWebhooksCommand,
    createWebhookCommand,
    viewWebhookCommand,
    updateWebhookCommand,
    deleteWebhookCommand,
  ]),
);
