import {
  fullBundleCachePolicy,
  isFullBundleSharedCacheable,
  isPatchBaseFetch,
  isValidPatchKey,
  parsePatchRequest,
  patchR2Key,
  patchResponseHeaders,
  selectPatchCandidates,
  validateAssetRuntime,
} from "./patch-negotiation";

const headersFrom = (init: Record<string, string>): Headers => new Headers(init);

describe(parsePatchRequest, () => {
  it("reads all negotiation headers and lowercases update ids", () => {
    const result = parsePatchRequest(
      headersFrom({
        "a-im": "bsdiff",
        "expo-current-update-id": "CURRENT-ID",
        "expo-embedded-update-id": "EMBEDDED-ID",
        "expo-requested-update-id": "TARGET-ID",
        "expo-runtime-version": "1.0.0",
        "expo-platform": "ios",
      }),
    );

    expect(result.supportsBsdiff).toBe(true);
    expect(result.currentUpdateId).toBe("current-id");
    expect(result.embeddedUpdateId).toBe("embedded-id");
    expect(result.requestedUpdateId).toBe("target-id");
    expect(result.runtimeVersion).toBe("1.0.0");
    expect(result.platform).toBe("ios");
  });

  it("treats absent a-im as no bsdiff support", () => {
    const result = parsePatchRequest(headersFrom({ "expo-platform": "android" }));
    expect(result.supportsBsdiff).toBe(false);
    expect(result.platform).toBe("android");
    expect(result.currentUpdateId).toBeUndefined();
    expect(result.embeddedUpdateId).toBeUndefined();
    expect(result.requestedUpdateId).toBeUndefined();
    expect(result.runtimeVersion).toBeUndefined();
  });

  it("detects bsdiff inside a comma-separated a-im list (case-insensitive)", () => {
    expect(parsePatchRequest(headersFrom({ "a-im": "gzip, BsDiff" })).supportsBsdiff).toBe(true);
    expect(parsePatchRequest(headersFrom({ "a-im": "gzip, deflate" })).supportsBsdiff).toBe(false);
  });

  it("ignores an unknown platform value", () => {
    expect(parsePatchRequest(headersFrom({ "expo-platform": "web" })).platform).toBeUndefined();
  });

  it("does not lowercase the runtime version", () => {
    expect(
      parsePatchRequest(headersFrom({ "expo-runtime-version": "Exposure-2024" })).runtimeVersion,
    ).toBe("Exposure-2024");
  });
});

describe(patchR2Key, () => {
  it("builds patches/{project}/{rv}/{platform}/{from}__{to}.bsdiff", () => {
    expect(
      patchR2Key({
        projectId: "proj1",
        runtimeVersion: "1.0.0",
        platform: "ios",
        fromUpdateId: "from-id",
        toUpdateId: "to-id",
      }),
    ).toBe("patches/proj1/1.0.0/ios/from-id__to-id.bsdiff");
  });

  it("lowercases both update ids", () => {
    expect(
      patchR2Key({
        projectId: "proj1",
        runtimeVersion: "1.0.0",
        platform: "android",
        fromUpdateId: "FROM",
        toUpdateId: "TO",
      }),
    ).toBe("patches/proj1/1.0.0/android/from__to.bsdiff");
  });
});

describe(isValidPatchKey, () => {
  const params = {
    projectId: "proj1",
    runtimeVersion: "1.0.0",
    platform: "ios",
    fromUpdateId: "from-id",
    toUpdateId: "to-id",
  };

  it("accepts the canonical key built for the tuple", () => {
    expect(isValidPatchKey(patchR2Key(params), params)).toBe(true);
  });

  it("rejects a key that does not match the canonical key", () => {
    expect(isValidPatchKey("patches/proj1/1.0.0/ios/other__to-id.bsdiff", params)).toBe(false);
  });

  it("rejects a tuple segment containing a path separator", () => {
    const evil = { ...params, projectId: "proj1/../../etc" };
    expect(isValidPatchKey(patchR2Key(evil), evil)).toBe(false);
  });

  it("rejects a tuple segment containing parent-directory traversal", () => {
    const evil = { ...params, runtimeVersion: ".." };
    expect(isValidPatchKey(patchR2Key(evil), evil)).toBe(false);
  });

  it("rejects a tuple segment containing a backslash", () => {
    const evil = { ...params, platform: String.raw`i\os` };
    expect(isValidPatchKey(patchR2Key(evil), evil)).toBe(false);
  });

  it("rejects a tuple segment containing a NUL byte", () => {
    const evil = { ...params, toUpdateId: "to\0id" };
    expect(isValidPatchKey(patchR2Key(evil), evil)).toBe(false);
  });

  it("rejects an empty tuple segment", () => {
    const evil = { ...params, fromUpdateId: "" };
    expect(isValidPatchKey(patchR2Key(evil), evil)).toBe(false);
  });

  it("matches case-insensitively via the canonical lowercased key", () => {
    const upper = { ...params, fromUpdateId: "FROM", toUpdateId: "TO" };
    // patchR2Key lowercases the ids, so the canonical key uses lowercase.
    expect(isValidPatchKey("patches/proj1/1.0.0/ios/from__to.bsdiff", upper)).toBe(true);
  });
});

describe(selectPatchCandidates, () => {
  const req = (overrides: Partial<ReturnType<typeof parsePatchRequest>>) => ({
    supportsBsdiff: true,
    currentUpdateId: undefined,
    embeddedUpdateId: undefined,
    requestedUpdateId: undefined,
    runtimeVersion: undefined,
    platform: undefined,
    ...overrides,
  });

  it("uses only the current update as the base", () => {
    expect(
      selectPatchCandidates(req({ currentUpdateId: "cur", embeddedUpdateId: "emb" }), "target"),
    ).toStrictEqual(["cur"]);
  });

  it("never offers the embedded update as a patch base (SDK-56 rejects it)", () => {
    expect(selectPatchCandidates(req({ embeddedUpdateId: "emb" }), "target")).toStrictEqual([]);
  });

  it("drops the current candidate when it equals the target (self-patch)", () => {
    expect(
      selectPatchCandidates(req({ currentUpdateId: "same", embeddedUpdateId: "emb" }), "SAME"),
    ).toStrictEqual([]);
  });

  it("lowercases the current candidate", () => {
    expect(
      selectPatchCandidates(req({ currentUpdateId: "CUR", embeddedUpdateId: "ignored" }), "target"),
    ).toStrictEqual(["cur"]);
  });

  it("returns empty when there is no current update", () => {
    expect(selectPatchCandidates(req({}), "target")).toStrictEqual([]);
  });
});

describe(isFullBundleSharedCacheable, () => {
  const request = (init: Record<string, string>) => parsePatchRequest(headersFrom(init));

  it("shares the full bundle with a client that does not offer bsdiff", () => {
    expect(isFullBundleSharedCacheable(request({ "expo-current-update-id": "cur" }), "t")).toBe(
      true,
    );
  });

  it("shares it when bsdiff is offered but no base is usable", () => {
    expect(isFullBundleSharedCacheable(request({ "a-im": "bsdiff" }), "t")).toBe(true);
    expect(
      isFullBundleSharedCacheable(
        request({ "a-im": "bsdiff", "expo-current-update-id": "T" }),
        "t",
      ),
    ).toBe(true);
  });

  // Platform is not in Vary: a request without it shares a cache variant with
  // one that has it, so it must not decide cacheability.
  it("keeps it private whenever a patch could have been served", () => {
    expect(
      isFullBundleSharedCacheable(
        request({ "a-im": "bsdiff", "expo-current-update-id": "cur", "expo-platform": "ios" }),
        "t",
      ),
    ).toBe(false);
    expect(
      isFullBundleSharedCacheable(
        request({ "a-im": "bsdiff", "expo-current-update-id": "cur" }),
        "t",
      ),
    ).toBe(false);
  });
});

describe(fullBundleCachePolicy, () => {
  const request = (init: Record<string, string>) => parsePatchRequest(headersFrom(init));
  const patchCapable = request({ "a-im": "bsdiff", "expo-current-update-id": "cur" });

  it("caches for a year when no request with these Vary inputs can get a patch", () => {
    expect(fullBundleCachePolicy(request({}), "t", "not-attempted")).toBe("immutable");
  });

  // An embedded-launch device, or a project that never uploads patches, still
  // has its downloads absorbed by the edge, just not for a year.
  it("shares briefly when the patch is simply not in R2 (yet)", () => {
    expect(fullBundleCachePolicy(patchCapable, "t", "missing")).toBe("short");
    // No platform header: no patch was attempted, but one with it could be.
    expect(fullBundleCachePolicy(patchCapable, "t", "not-attempted")).toBe("short");
  });

  it("keeps it out of shared caches when the patch read failed", () => {
    expect(fullBundleCachePolicy(patchCapable, "t", "failed")).toBe("private");
  });
});

describe(patchResponseHeaders, () => {
  it("emits im:bsdiff + lowercased expo-base-update-id", () => {
    expect(patchResponseHeaders("BASE-ID")).toStrictEqual({
      im: "bsdiff",
      "expo-base-update-id": "base-id",
    });
  });
});

describe(validateAssetRuntime, () => {
  it("treats an absent header as valid (pre-56.0.6 clients)", () => {
    expect(
      validateAssetRuntime({ headerRuntimeVersion: undefined, updateRuntimeVersion: "1.0.0" }),
    ).toBe(true);
  });

  it("is valid when header matches the update runtime version", () => {
    expect(
      validateAssetRuntime({ headerRuntimeVersion: "1.0.0", updateRuntimeVersion: "1.0.0" }),
    ).toBe(true);
  });

  it("is invalid when header mismatches", () => {
    expect(
      validateAssetRuntime({ headerRuntimeVersion: "2.0.0", updateRuntimeVersion: "1.0.0" }),
    ).toBe(false);
  });
});

describe(isPatchBaseFetch, () => {
  it("recognises the CLI's patch-base marker, case-insensitively", () => {
    expect(isPatchBaseFetch(new Headers({ "better-update-fetch-purpose": "patch-base" }))).toBe(
      true,
    );
    expect(isPatchBaseFetch(new Headers({ "Better-Update-Fetch-Purpose": " Patch-Base " }))).toBe(
      true,
    );
  });

  it("treats anything else as a device download", () => {
    expect(isPatchBaseFetch(new Headers())).toBe(false);
    expect(isPatchBaseFetch(new Headers({ "better-update-fetch-purpose": "other" }))).toBe(false);
  });
});
