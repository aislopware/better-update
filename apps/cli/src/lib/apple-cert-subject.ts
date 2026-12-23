/**
 * Subject-attribute reads that node-forge cannot do by name.
 *
 * Apple carries the Developer ID identifier in the X.520 `UID` attribute, but
 * node-forge's OID table has no entry for `0.9.2342.19200300.100.1.1`, so the
 * parsed attribute comes back with `shortName`/`name` both undefined and
 * `subject.getField("UID")` returns null for every certificate that has one.
 * Matching on the OID is the only way to read it.
 *
 * It also hands a UTF8String value back as its undecoded bytes, so a name such
 * as "Société" has to be decoded by whoever reads it.
 */
import forge from "node-forge";

/** X.520 `UID` (userId), the attribute Apple puts the Developer ID in. */
const UID_OID = "0.9.2342.19200300.100.1.1";

export interface SubjectAttributeLike {
  readonly shortName?: string | undefined;
  readonly type?: string | undefined;
  readonly value?: unknown;
  /** The ASN.1 string type the value was encoded with. */
  readonly valueTagClass?: unknown;
}

/** An attribute's text, or `undefined` when it is absent or not a string. */
export const subjectText = (
  attribute: SubjectAttributeLike | null | undefined,
): string | undefined => {
  const value = attribute?.value;
  if (typeof value !== "string") {
    return undefined;
  }
  // Read as Buffer bytes rather than `forge.util.decodeUtf8`, which throws on a
  // malformed name and would make the whole certificate unreadable over it.
  return attribute?.valueTagClass === forge.asn1.Type.UTF8
    ? Buffer.from(value, "latin1").toString("utf8")
    : value;
};

/**
 * The `UID` subject attribute, which only Developer ID certificates carry.
 * `shortName` is still checked first so a node-forge that learns the OID keeps
 * working.
 */
export const readDeveloperIdIdentifier = (
  attributes: readonly SubjectAttributeLike[],
): string | undefined =>
  subjectText(attributes.find((attr) => attr.shortName === "UID" || attr.type === UID_OID));
