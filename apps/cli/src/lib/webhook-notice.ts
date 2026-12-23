import { Console } from "effect";

/** Shown in the help and after each command: a stored subscription looks active, but nothing sends. */
export const NOT_DELIVERED_NOTICE =
  "Webhook events are not delivered yet; this subscription is only stored.";

/** stderr, so stdout stays the command's own result in both output modes. */
export const printNotDeliveredNotice = Console.error(NOT_DELIVERED_NOTICE);
