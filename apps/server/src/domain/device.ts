import type { DeviceClass } from "../models";

const LEGACY_UDID = /^[A-Fa-f0-9]{40}$/u;
const MODERN_UDID = /^[A-Fa-f0-9]{8}-[A-Fa-f0-9]{16}$/u;
const MAC_UUID = /^[A-Fa-f0-9]{8}-[A-Fa-f0-9]{4}-[A-Fa-f0-9]{4}-[A-Fa-f0-9]{4}-[A-Fa-f0-9]{12}$/u;

export const normalizeIdentifier = (raw: string): string => raw.trim().toLowerCase();

export const isValidIdentifier = (identifier: string): boolean =>
  LEGACY_UDID.test(identifier) || MODERN_UDID.test(identifier) || MAC_UUID.test(identifier);

export const inferDeviceClass = (identifier: string): DeviceClass => {
  const normalized = normalizeIdentifier(identifier);
  if (MAC_UUID.test(normalized)) {
    return "MAC";
  }
  if (MODERN_UDID.test(normalized) || LEGACY_UDID.test(normalized)) {
    return "IPHONE";
  }
  return "UNKNOWN";
};

/**
 * The class a device reports through its hardware model (`iPad13,4`,
 * `iPhone14,2`, `MacBookPro18,1`, `iMac21,1`), or `null` for a model we do not
 * know. More reliable than the UDID, whose formats iPhones and iPads share.
 */
export const deviceClassFromProduct = (product: string | null): DeviceClass | null => {
  if (product === null) {
    return null;
  }
  if (product.startsWith("iPad")) {
    return "IPAD";
  }
  if (/^i(?:Phone|Pod)/u.test(product)) {
    return "IPHONE";
  }
  return /^i?Mac/u.test(product) ? "MAC" : null;
};
