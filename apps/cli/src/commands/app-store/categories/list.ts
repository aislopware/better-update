import { Effect } from "effect";
import { Command } from "effect/cli";

import {
  ASC_COMMON_ARGS,
  ASC_PLATFORM_FLAG,
  normalizePlatform,
  openAscSession,
} from "../../../application/app-store-connect";
import { listCategories } from "../../../application/app-store-info";
import { printHumanList } from "../../../lib/output";
import { runCommand } from "../../../lib/run-command";

export const categoriesListCommand = Command.make(
  "list",
  {
    ...ASC_COMMON_ARGS,
    platform: ASC_PLATFORM_FLAG,
  },
  Effect.fn(
    function* (args) {
      const platform = yield* normalizePlatform(args.platform);
      const session = yield* openAscSession(args);
      const categories = yield* listCategories(session.ctx, platform);
      yield* printHumanList(
        ["Category", "Platforms"],
        categories.map((category) => [category.id, category.platforms.join(", ")]),
        "No categories found.",
      );
      return { items: categories };
    },
    runCommand({ json: "value" }),
  ),
).pipe(Command.withDescription("List valid App Store category ids for a platform"));
