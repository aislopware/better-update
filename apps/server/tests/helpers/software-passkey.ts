/** The browser's `AuthenticationResponseJSON`, as the passkey plugin receives it. */
interface PasskeyAssertion {
  readonly id: string;
  readonly rawId: string;
  readonly type: "public-key";
  readonly clientExtensionResults: Record<string, never>;
  readonly response: {
    readonly clientDataJSON: string;
    readonly authenticatorData: string;
    readonly signature: string;
  };
}

/**
 * A software WebAuthn authenticator: one ES256 credential that can answer a
 * login challenge the way a real security key does. It exists so the passkey
 * plugin's own origin, challenge and signature checks run in tests.
 */
interface SoftwarePasskey {
  /** base64url, as `passkey.credential_id` stores it. */
  readonly credentialId: string;
  /** Standard base64 of the COSE key, as `passkey.public_key` stores it. */
  readonly publicKey: string;
  readonly assert: (params: {
    readonly challenge: string;
    readonly origin: string;
    readonly rpId: string;
    readonly counter: number;
  }) => Promise<PasskeyAssertion>;
}

const USER_PRESENT = 0x01;
const COORDINATE_BYTES = 32;

const concat = (...parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> =>
  new Uint8Array(Buffer.concat(parts));

const sha256 = async (bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));

const base64Url = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64url");

/** CBOR map: kty EC2 (1: 2), alg ES256 (3: -7), crv P-256 (-1: 1), x (-2), y (-3). */
const toCoseKey = (xCoordinate: Uint8Array, yCoordinate: Uint8Array): Uint8Array =>
  concat(
    Uint8Array.of(0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20),
    xCoordinate,
    Uint8Array.of(0x22, 0x58, 0x20),
    yCoordinate,
  );

/** DER INTEGER: minimal length, with a zero byte in front of a set sign bit. */
const toDerInteger = (value: Uint8Array): Uint8Array => {
  const firstNonZero = value.findIndex((byte) => byte !== 0);
  const trimmed = value.subarray(firstNonZero);
  const signed = (trimmed[0] ?? 0) >= 0x80 ? concat(Uint8Array.of(0), trimmed) : trimmed;
  return concat(Uint8Array.of(0x02, signed.length), signed);
};

/** WebCrypto signs ECDSA as raw r||s; WebAuthn carries an ASN.1 DER sequence. */
const toDerSignature = (raw: Uint8Array): Uint8Array => {
  const body = concat(
    toDerInteger(raw.subarray(0, COORDINATE_BYTES)),
    toDerInteger(raw.subarray(COORDINATE_BYTES)),
  );
  return concat(Uint8Array.of(0x30, body.length), body);
};

export const createSoftwarePasskey = async (): Promise<SoftwarePasskey> => {
  const algorithm = { name: "ECDSA", namedCurve: "P-256" };
  const keyPair = await crypto.subtle.generateKey(algorithm, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", keyPair.publicKey);
  const coseKey = toCoseKey(
    Buffer.from(jwk.x ?? "", "base64url"),
    Buffer.from(jwk.y ?? "", "base64url"),
  );
  const credentialId = base64Url(crypto.getRandomValues(new Uint8Array(16)));

  return {
    credentialId,
    publicKey: Buffer.from(coseKey).toString("base64"),
    assert: async ({ challenge, origin, rpId, counter }) => {
      const encoder = new TextEncoder();
      const clientData = concat(
        encoder.encode(
          JSON.stringify({ type: "webauthn.get", challenge, origin, crossOrigin: false }),
        ),
      );
      const counterBytes = new Uint8Array(4);
      new DataView(counterBytes.buffer).setUint32(0, counter);
      const authenticatorData = concat(
        await sha256(concat(encoder.encode(rpId))),
        Uint8Array.of(USER_PRESENT),
        counterBytes,
      );
      const signature = await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        keyPair.privateKey,
        concat(authenticatorData, await sha256(clientData)),
      );
      return {
        id: credentialId,
        rawId: credentialId,
        type: "public-key",
        clientExtensionResults: {},
        response: {
          clientDataJSON: base64Url(clientData),
          authenticatorData: base64Url(authenticatorData),
          signature: base64Url(toDerSignature(new Uint8Array(signature))),
        },
      };
    },
  };
};
