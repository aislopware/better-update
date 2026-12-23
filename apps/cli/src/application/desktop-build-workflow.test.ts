import path from "node:path";

import { outputNames } from "./desktop-build-workflow";

describe(outputNames, () => {
  it("keeps bare file names while they differ", () => {
    expect(
      outputNames(["/build/dist/App-1.0.0.exe", "/build/dist/nested/App-1.0.0.msi"]),
    ).toStrictEqual(["App-1.0.0.exe", "App-1.0.0.msi"]);
  });

  it("keeps files that share a name apart by the directories that differ", () => {
    expect(
      outputNames([
        "/build/bin/arm64/Release/Setup.msi",
        "/build/bin/x64/Release/setup.msi",
        "/build/bin/x64/Release/App.exe",
      ]),
    ).toStrictEqual([
      path.join("arm64", "Release", "Setup.msi"),
      path.join("x64", "Release", "setup.msi"),
      path.join("x64", "Release", "App.exe"),
    ]);
  });

  it("handles one of them sitting in the common directory", () => {
    expect(outputNames(["/build/Setup.msi", "/build/x64/Setup.msi"])).toStrictEqual([
      "Setup.msi",
      path.join("x64", "Setup.msi"),
    ]);
  });
});
