import { isCanonicalTimestamp } from "./timestamp";

describe(isCanonicalTimestamp, () => {
  it("accepts UTC with milliseconds and a trailing Z", () => {
    expect(isCanonicalTimestamp("2026-01-01T00:00:00.000Z")).toBe(true);
    expect(isCanonicalTimestamp(new Date(0).toISOString())).toBe(true);
  });

  it.each([
    ["no milliseconds", "2026-01-01T00:00:00Z"],
    ["a date only", "2026-01-01"],
    ["a year only", "2026"],
    ["a zero numeric offset", "2026-01-01T00:00:00.000+00:00"],
    ["a numeric offset", "2026-01-01T07:00:00.000+07:00"],
    ["an RFC 2822 date", "Thu, 01 Jan 2026 00:00:00 GMT"],
    ["free text Date.parse accepts", "May 10 2026"],
    ["an impossible date", "2026-02-30T00:00:00.000Z"],
    ["text that is no date", "yesterday"],
    ["an empty string", ""],
    ["a number", 1_767_225_600_000],
    ["nothing", undefined],
  ])("rejects %s", (_label, value) => {
    expect(isCanonicalTimestamp(value)).toBe(false);
  });
});
