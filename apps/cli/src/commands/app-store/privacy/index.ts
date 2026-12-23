import { Command } from "effect/cli";

import { privacyClearCommand } from "./clear";
import { privacyGetCommand } from "./get";
import { privacyPublishCommand } from "./publish";
import { privacySetCommand } from "./set";

export const appStorePrivacyCommand = Command.make("privacy").pipe(
  Command.withDescription(
    "Manage the App Privacy nutrition label (Apple ID login required; not CI-safe)",
  ),
  Command.withSubcommands([
    privacyGetCommand,
    privacySetCommand,
    privacyPublishCommand,
    privacyClearCommand,
  ]),
);
