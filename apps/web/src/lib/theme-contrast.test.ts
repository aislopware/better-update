import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const readCss = (url: string) => readFileSync(fileURLToPath(url), "utf8");

const APP_CSS = readCss(new URL("../app.css", import.meta.url).href);
const KUMO_CSS = readCss(import.meta.resolve("@cloudflare/kumo/styles/theme-kumo"));

// The light values: what app.css says over Kumo's own.
const APP_LIGHT = /:root:not\(\[data-mode="dark"\]\) \{(?<body>[^}]*)\}/u.exec(APP_CSS)?.groups?.[
  "body"
];
const KUMO_LIGHT = /:root,\s*\[data-theme="kumo"\] \{(?<body>[^}]*)\}/u.exec(KUMO_CSS)?.groups?.[
  "body"
];

type Rgb = readonly [number, number, number];

/** The colour a token's `oklch(…)` stands for, in linear light, and its alpha. */
const lightToken = (name: string): { readonly rgb: Rgb; readonly alpha: number } => {
  const value = new RegExp(
    `--${name}:[^;]*?oklch\\((?<l>[\\d.]+)% (?<c>[\\d.]+) (?<h>[\\d.]+)(?: / (?<a>[\\d.]+))?\\)`,
    "u",
  );
  const parts = (value.exec(APP_LIGHT ?? "") ?? value.exec(KUMO_LIGHT ?? ""))?.groups ?? {};
  const lightness = Number(parts["l"]) / 100;
  const hue = (Number(parts["h"]) * Math.PI) / 180;
  const greenRed = Number(parts["c"]) * Math.cos(hue);
  const blueYellow = Number(parts["c"]) * Math.sin(hue);
  const long = (lightness + 0.3963377774 * greenRed + 0.2158037573 * blueYellow) ** 3;
  const medium = (lightness - 0.1055613458 * greenRed - 0.0638541728 * blueYellow) ** 3;
  const short = (lightness - 0.0894841775 * greenRed - 1.291485548 * blueYellow) ** 3;
  const clamp = (channel: number) => Math.min(1, Math.max(0, channel));
  return {
    rgb: [
      clamp(4.0767416621 * long - 3.3077115913 * medium + 0.2309699292 * short),
      clamp(-1.2684380046 * long + 2.6097574011 * medium - 0.3413193965 * short),
      clamp(-0.0041960863 * long - 0.7034186147 * medium + 1.707614701 * short),
    ],
    alpha: Number(parts["a"] ?? 1),
  };
};

const encode = (channel: number) =>
  channel <= 0.0031308 ? 12.92 * channel : 1.055 * channel ** (1 / 2.4) - 0.055;
const decode = (channel: number) =>
  channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;

/** The luminance of a fill, laid over the page's own when it is translucent. */
const luminance = (name: string): number => {
  const { rgb, alpha } = lightToken(name);
  const page = lightToken("color-kumo-canvas").rgb;
  const [red, green, blue] = rgb.map((channel, index) =>
    decode(encode(channel) * alpha + encode(page[index] ?? 0) * (1 - alpha)),
  );
  return 0.2126 * (red ?? 0) + 0.7152 * (green ?? 0) + 0.0722 * (blue ?? 0);
};

const contrast = (ink: string, fill: string): number => {
  const [dark = 0, light = 0] = [luminance(ink), luminance(fill)].toSorted(
    (left, right) => left - right,
  );
  return (light + 0.05) / (dark + 0.05);
};

describe("light theme contrast", () => {
  // WCAG 2.2 AA for text below 18pt.
  it.each([
    ["text-color-kumo-warning", "color-kumo-warning-tint"],
    ["text-color-kumo-warning", "color-kumo-recessed"],
    ["text-color-kumo-warning", "color-kumo-tint"],
    ["text-color-kumo-subtle", "color-kumo-canvas"],
    ["text-color-kumo-subtle", "color-kumo-elevated"],
    ["text-color-kumo-subtle", "color-kumo-recessed"],
    ["text-color-kumo-subtle", "color-kumo-tint"],
  ])("%s is readable on %s", (ink, fill) => {
    expect(contrast(ink, fill)).toBeGreaterThanOrEqual(4.5);
  });
});
