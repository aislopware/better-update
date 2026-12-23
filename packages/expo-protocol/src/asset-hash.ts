/**
 * The text whose SHA-256 (base64url, unpadded) is an asset's `hash`:
 * `contentType`, NUL, then the lower-case hex SHA-256 of the file bytes.
 *
 * The CLI hashes it to name an asset; the server hashes it again to check that
 * a declared hash belongs to the declared content. One definition, because a
 * difference would make the server refuse every publish.
 */
export const assetHashInput = (params: {
  readonly contentType: string;
  readonly contentSha256Hex: string;
}): string => `${params.contentType}\0${params.contentSha256Hex}`;
