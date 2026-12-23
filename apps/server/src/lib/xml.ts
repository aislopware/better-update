/**
 * Characters XML 1.0 forbids in any form, escaped or in CDATA. One of them (an
 * ANSI colour code in release notes, say) makes a parser reject the document.
 */
// eslint-disable-next-line no-control-regex -- the point is to remove control characters
const FORBIDDEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/gu;

export const escapeXml = (value: string): string =>
  value
    .replaceAll(FORBIDDEN, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
