import { DOMParser } from "@xmldom/xmldom";

import type { Document, Element, Node } from "@xmldom/xmldom";

export type PlistValue = string | number | boolean | Date | PlistObject | readonly PlistValue[];

export interface PlistObject {
  readonly [key: string]: PlistValue;
}

const TEXT_NODE = 3;
const CDATA_NODE = 4;

const textValue = (node: Node): string =>
  [...node.childNodes]
    .filter((child) => child.nodeType === TEXT_NODE || child.nodeType === CDATA_NODE)
    .map((child) => child.nodeValue)
    .join("");

// Far more than a profile or a device reply nests, far less than the call stack holds.
const MAX_DEPTH = 64;

const parsePlistElement = (element: Element, depth: number): PlistValue | null => {
  if (depth > MAX_DEPTH) {
    return null;
  }
  switch (element.nodeName) {
    case "plist": {
      const children = [...element.children];
      const [child] = children;
      return children.length === 1 && child !== undefined
        ? parsePlistElement(child, depth + 1)
        : null;
    }
    case "dict": {
      const children = [...element.children];
      if (children.length % 2 !== 0) {
        return null;
      }
      const entries = Array.from({ length: children.length / 2 }, (_, entryIndex) => {
        const keyNode = children[entryIndex * 2];
        const valueNode = children[entryIndex * 2 + 1];
        if (keyNode?.nodeName !== "key" || valueNode === undefined) {
          return null;
        }
        const value = parsePlistElement(valueNode, depth + 1);
        return value === null ? null : ([textValue(keyNode), value] as const);
      });
      return entries.every((entry): entry is readonly [string, PlistValue] => entry !== null)
        ? Object.fromEntries(entries)
        : null;
    }
    case "array": {
      const values = [...element.children].map((child) => parsePlistElement(child, depth + 1));
      return values.every((value): value is PlistValue => value !== null) ? values : null;
    }
    case "key":
    case "string": {
      return textValue(element);
    }
    case "data": {
      return textValue(element).replaceAll(/\s+/gu, "");
    }
    case "date": {
      const date = new Date(textValue(element));
      return Number.isNaN(date.getTime()) ? null : date;
    }
    case "integer": {
      return Number.parseInt(textValue(element), 10);
    }
    case "real": {
      return Number.parseFloat(textValue(element));
    }
    case "true": {
      return true;
    }
    case "false": {
      return false;
    }
    default: {
      return null;
    }
  }
};

export const isPlistObject = (value: unknown): value is PlistObject =>
  typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);

const parseXmlDocument = (xml: string): Document | null => {
  // eslint-disable-next-line functional/no-try-statements -- xmldom throws ParseError for malformed XML; plist parsing should return null for invalid input
  try {
    return new DOMParser({ onError: () => undefined }).parseFromString(xml, "text/xml");
  } catch {
    return null;
  }
};

const PLIST_START = "<?xml";
const PLIST_END = "</plist>";

/**
 * The XML plist inside a CMS-signed (DER) document, which is how Apple wraps
 * both provisioning profiles and a device's Profile Service reply. A bare XML
 * document is returned as is. `null` when the bytes hold no plist.
 */
export const extractPlist = (bytes: Uint8Array): string | null => {
  // A single-byte decoding keeps string offsets equal to byte offsets.
  const text = new TextDecoder("latin1").decode(bytes);
  const start = text.indexOf(PLIST_START);
  if (start === -1) {
    return null;
  }
  const end = text.indexOf(PLIST_END, start);
  if (end === -1) {
    return null;
  }
  // The plist itself is UTF-8: a profile or device name need not be ASCII.
  return new TextDecoder().decode(bytes.subarray(start, end + PLIST_END.length));
};

export const parsePlistXml = (xml: string): PlistObject | null => {
  const root = parseXmlDocument(xml)?.documentElement;
  if (root?.nodeName !== "plist") {
    return null;
  }
  const parsed = parsePlistElement(root, 0);
  return isPlistObject(parsed) ? parsed : null;
};

export const getPlistString = (obj: PlistObject, key: string): string | null => {
  const value = obj[key];
  return typeof value === "string" ? value : null;
};

export const getPlistBoolean = (obj: PlistObject, key: string): boolean => obj[key] === true;

export const getPlistDateString = (obj: PlistObject, key: string): string | null => {
  const value = obj[key];
  return value instanceof Date ? value.toISOString() : null;
};

export const getPlistObject = (obj: PlistObject, key: string): PlistObject | null => {
  const value = obj[key];
  return isPlistObject(value) ? value : null;
};

export const getPlistStringArray = (obj: PlistObject, key: string): readonly string[] => {
  const value = obj[key];
  return Array.isArray(value)
    ? value.flatMap((item) => (typeof item === "string" && item.length > 0 ? [item] : []))
    : [];
};
