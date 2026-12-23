const asUint8Array = (data: Uint8Array | ArrayBuffer): Uint8Array =>
  data instanceof Uint8Array ? data : new Uint8Array(data);

// The decoders throw a SyntaxError on malformed input; callers that need an
// error value wrap them in `Effect.try`. They accept base64 with or without
// padding and skip whitespace.

export const toBase64 = (data: Uint8Array | ArrayBuffer): string => asUint8Array(data).toBase64();

export const fromBase64 = (str: string): Uint8Array<ArrayBuffer> => Uint8Array.fromBase64(str);

export const toBase64Url = (data: Uint8Array | ArrayBuffer): string =>
  asUint8Array(data).toBase64({ alphabet: "base64url", omitPadding: true });

export const fromBase64Url = (str: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.fromBase64(str, { alphabet: "base64url" });

export const toHex = (bytes: Uint8Array | ArrayBuffer): string => asUint8Array(bytes).toHex();

export const fromHex = (hex: string): Uint8Array<ArrayBuffer> => Uint8Array.fromHex(hex);
