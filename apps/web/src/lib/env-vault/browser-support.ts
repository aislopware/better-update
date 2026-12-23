// The vault crypto encodes with the native Uint8Array base64 methods, which
// browsers gained together, so one of them stands for all.
const OLD_BROWSER_HINT =
  "This browser is too old to use the env vault. Update it, then try again: Chrome or Edge 140, " +
  "Firefox 133 and Safari 18.2 are the oldest that work.";

export const supportsNativeBase64 = (): boolean => "fromBase64" in Uint8Array;

/**
 * Refuse a vault ceremony in a browser that cannot finish it. Call it before any
 * crypto: the raw failure reads as a TypeError, or as a wrong passphrase.
 */
export const assertBrowserSupport = (): void => {
  if (!supportsNativeBase64()) {
    // eslint-disable-next-line functional/no-throw-statements -- both callers are async ceremonies whose failure channel is a rejection
    throw new Error(OLD_BROWSER_HINT);
  }
};
