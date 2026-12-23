const CHANNEL_NAME = "better-update-auth";

const tab: { channel: BroadcastChannel | undefined } = { channel: undefined };

/**
 * One channel per tab, never closed: a channel does not receive what it sends,
 * so the tab that signs out or switches organization does not react to its own
 * message as well.
 */
const getChannel = (): BroadcastChannel | null => {
  if (typeof BroadcastChannel === "undefined") {
    return null;
  }
  tab.channel ??= new BroadcastChannel(CHANNEL_NAME);
  return tab.channel;
};

/** Tells the other tabs, which share this one's session, what happened to it. */
export const postToOtherTabs = (message: unknown): void => {
  getChannel()?.postMessage(message);
};

/** Returns the function that stops listening. */
export const listenToOtherTabs = (onMessage: (message: unknown) => void): (() => void) => {
  const channel = getChannel();
  if (!channel) {
    return () => undefined;
  }
  const handler = (event: MessageEvent<unknown>): void => {
    onMessage(event.data);
  };
  channel.addEventListener("message", handler);
  return () => {
    channel.removeEventListener("message", handler);
  };
};
