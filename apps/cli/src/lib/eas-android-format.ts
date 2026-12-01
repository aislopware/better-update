/**
 * EAS spells the Android artifact kind `android.buildType: "apk" | "app-bundle"`.
 * In this CLI `android.buildType` is the Gradle variant (`debug` / `release`)
 * and the artifact kind is `android.format`, so the EAS values used to be
 * dropped and every such profile built an AAB. Read them as the `format` they
 * mean; `undefined` for anything else (including `debug` / `release`).
 */
export const formatFromEasBuildType = (raw: unknown): "apk" | "aab" | undefined => {
  if (raw === "app-bundle") {
    return "aab";
  }
  return raw === "apk" ? "apk" : undefined;
};
