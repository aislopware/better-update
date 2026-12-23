/// <reference types="vitest/globals" />

import { fromBase64, fromBase64Url, fromHex, toBase64, toBase64Url, toHex } from "./index";

// Fixed strings, so an encoder and a decoder that are wrong in the same way fail.
// The lengths cover every padding case, and 251/255 the characters that differ
// between the two alphabets.
const KNOWN_ANSWERS = [
  { name: "empty", bytes: [], base64: "", base64Url: "", hex: "" },
  { name: "1 byte", bytes: [251], base64: "+w==", base64Url: "-w", hex: "fb" },
  { name: "2 bytes", bytes: [251, 255], base64: "+/8=", base64Url: "-_8", hex: "fbff" },
  { name: "3 bytes", bytes: [0, 1, 255], base64: "AAH/", base64Url: "AAH_", hex: "0001ff" },
  {
    // SHA-256 of the empty string, the shape of an asset checksum.
    name: "32 bytes",
    bytes: [
      0xe3, 0xb0, 0xc4, 0x42, 0x98, 0xfc, 0x1c, 0x14, 0x9a, 0xfb, 0xf4, 0xc8, 0x99, 0x6f, 0xb9,
      0x24, 0x27, 0xae, 0x41, 0xe4, 0x64, 0x9b, 0x93, 0x4c, 0xa4, 0x95, 0x99, 0x1b, 0x78, 0x52,
      0xb8, 0x55,
    ],
    base64: "47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=",
    base64Url: "47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU",
    hex: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  },
];

describe("encoding helpers", () => {
  it.each(KNOWN_ANSWERS)("encodes $name", ({ bytes, base64, base64Url, hex }) => {
    const data = new Uint8Array(bytes);
    expect(toBase64(data)).toBe(base64);
    expect(toBase64Url(data)).toBe(base64Url);
    expect(toHex(data)).toBe(hex);
  });

  it.each(KNOWN_ANSWERS)("decodes $name", ({ bytes, base64, base64Url, hex }) => {
    const data = new Uint8Array(bytes);
    expect(fromBase64(base64)).toStrictEqual(data);
    expect(fromBase64Url(base64Url)).toStrictEqual(data);
    expect(fromHex(hex)).toStrictEqual(data);
  });

  it("encodes an ArrayBuffer and only the viewed part of a subarray", () => {
    const { buffer } = new Uint8Array([0, 251, 255, 0]);
    expect(toHex(buffer)).toBe("00fbff00");
    expect(toBase64(new Uint8Array(buffer, 1, 2))).toBe("+/8=");
  });

  it("decodes base64 without padding, base64url with it, and upper-case hex", () => {
    expect(fromBase64("+/8")).toStrictEqual(new Uint8Array([251, 255]));
    expect(fromBase64Url("-_8=")).toStrictEqual(new Uint8Array([251, 255]));
    expect(fromHex("FBFF")).toStrictEqual(new Uint8Array([251, 255]));
  });

  it("ignores line breaks and spaces in base64, as in a PEM body", () => {
    expect(fromBase64(" AA\r\nH/\n")).toStrictEqual(new Uint8Array([0, 1, 255]));
    expect(fromBase64Url("AA\nH_\n")).toStrictEqual(new Uint8Array([0, 1, 255]));
  });

  it.each(["abc", "zz", "0x"])("rejects malformed hex %j", (hex) => {
    expect(() => fromHex(hex)).toThrow(SyntaxError);
  });

  it.each(["abcde", "abc*", "-_8"])("rejects malformed base64 %j", (base64) => {
    expect(() => fromBase64(base64)).toThrow(SyntaxError);
  });

  it.each(["abcde", "abc*def", "+/8"])("rejects malformed base64url %j", (base64Url) => {
    expect(() => fromBase64Url(base64Url)).toThrow(SyntaxError);
  });
});
