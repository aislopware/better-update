import { fromBase64Url, toBase64Url, toHex } from "@better-update/encoding";
import { assetHashInput } from "@better-update/expo-protocol";
import { Effect } from "effect";

import { CryptoService } from "./crypto-service";

import type { CryptoError } from "./crypto-service";

const SHA256_BYTES = 32;

/** The digest behind an unpadded base64url string, or null unless that is its canonical spelling. */
const decodeSha256 = (checksum: string) =>
  Effect.try({ try: () => fromBase64Url(checksum), catch: () => null }).pipe(
    Effect.orElseSucceed(() => null),
    Effect.map((bytes) =>
      bytes?.byteLength === SHA256_BYTES && toBase64Url(bytes) === checksum ? bytes : null,
    ),
  );

/**
 * Whether an asset's hash is derived from its content type and checksum.
 *
 * Assets are one table for every organization, so a row whose hash does not
 * match its checksum would hand one publisher's content to another. The older
 * form, where the hash is only the file's own checksum, does not pass: the text
 * behind a derived hash is itself a file somebody could upload in that form.
 */
export const matchesAssetHash = (asset: {
  readonly hash: string;
  readonly contentType: string;
  readonly contentChecksum: string;
}): Effect.Effect<boolean, CryptoError, CryptoService> =>
  Effect.gen(function* () {
    const digest = yield* decodeSha256(asset.contentChecksum);
    if (digest === null) {
      return false;
    }
    const cryptoService = yield* CryptoService;
    const expected = yield* cryptoService.sha256Base64Url(
      assetHashInput({ contentType: asset.contentType, contentSha256Hex: toHex(digest) }),
    );
    return expected === asset.hash;
  });
