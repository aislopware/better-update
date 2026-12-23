const SHORT_ID_LENGTH = 8;

/**
 * What to call an update or a build in `RowActionsMenu`: the first line of its
 * message, or its short id when it was published without one.
 */
export const rowName = (message: string | null, id: string): string =>
  message?.trim().split("\n", 1)[0] || id.slice(0, SHORT_ID_LENGTH);
