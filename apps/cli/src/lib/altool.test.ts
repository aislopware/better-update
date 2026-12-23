import { it } from "@effect/vitest";
import { Effect } from "effect";

import { extractAltoolErrors, isDuplicateBuildUpload, runAltool } from "./altool";

describe(runAltool, () => {
  it.effect("returns a result naming xcrun on a machine without it", () =>
    Effect.gen(function* () {
      const result = yield* runAltool(["--upload-app"], { PATH: "/var/empty" });
      expect(result.exitCode).toBe(127);
      expect(result.stderr).toContain("xcrun");
    }),
  );
});

describe(extractAltoolErrors, () => {
  it("pulls product-error messages from an altool xml plist, unescaping entities", () => {
    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      "<plist><dict><key>product-errors</key><array>",
      "<dict><key>message</key><string>Asset validation failed: missing icon &amp; bad bundle</string>",
      "<key>code</key><integer>90001</integer></dict>",
      "<dict><key>message</key><string>The build number 1 has already been used</string></dict>",
      "</array></dict></plist>",
    ].join("");

    expect(extractAltoolErrors(xml)).toStrictEqual([
      "Asset validation failed: missing icon & bad bundle",
      "The build number 1 has already been used",
    ]);
  });

  it("returns no messages when the output has no product-errors", () => {
    expect(extractAltoolErrors("UPLOAD FAILED with 1 error\nExitFailure (31)")).toStrictEqual([]);
  });
});

describe(isDuplicateBuildUpload, () => {
  it("recognizes the generic 'already been used' 409", () => {
    expect(
      isDuplicateBuildUpload(
        "The provided entity includes an attribute with a value that has already been used",
      ),
    ).toBe(true);
  });

  it("recognizes the 'Redundant Binary Upload' delivery banner", () => {
    expect(
      isDuplicateBuildUpload("ERROR ITMS-90189: Redundant Binary Upload. There already exists..."),
    ).toBe(true);
  });

  it("does not match unrelated upload failures", () => {
    expect(isDuplicateBuildUpload("Asset validation failed: missing icon")).toBe(false);
  });
});
