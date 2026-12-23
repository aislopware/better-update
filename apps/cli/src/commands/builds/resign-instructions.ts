/** The codesign identity to fill in: only the Keychain knows its SHA-1. */
const IDENTITY = '"<SHA-1>"';

/**
 * The steps that re-sign an IPA by hand. Every command is meant to be pasted:
 * codesign reads entitlements only from a regular file, and fastlane writes the
 * result over the IPA it is given.
 */
export const resignInstructions = (params: {
  readonly buildId: string;
  readonly artifactUrl: string;
  /** Build profile of the source build, reused for the upload. */
  readonly buildProfile: string;
  readonly profilePath: string | undefined;
  readonly appleTeamIdentifier: string | undefined;
}): string => {
  const profile = `"${params.profilePath ?? "/path/to/new.mobileprovision"}"`;
  const team = params.appleTeamIdentifier ?? "<TEAM ID>";

  return `Re-signing iOS build ${params.buildId}
=================================================

iOS code-signing requires native macOS tooling (codesign, security, plutil)
and the matching distribution certificate in your Keychain. better-update does
not bundle that toolchain — instead it gives you the inputs and a re-upload
path.

Step 1 — Download the existing IPA to /tmp/build.ipa
  ${params.artifactUrl}

Step 2 — Find the signing identity
  security find-identity -v -p codesigning

  Copy the SHA-1 of the "Apple Distribution" or "iPhone Distribution" line that
  ends in (${team}), and use it for <SHA-1> below.

Step 3 — Re-sign the IPA locally with your new provisioning profile.
  Pick one of:
  a) fastlane, the easier way when the app has extensions:
       cp /tmp/build.ipa /tmp/resigned.ipa
       fastlane sigh resign /tmp/resigned.ipa \\
         --signing_identity ${IDENTITY} \\
         --provisioning_profile ${profile}

  b) Apple's codesign:
       rm -rf /tmp/payload /tmp/resigned.ipa
       unzip -q /tmp/build.ipa -d /tmp/payload
       APP=$(echo /tmp/payload/Payload/*.app)
       cp ${profile} "$APP/embedded.mobileprovision"
       security cms -D -i ${profile} -o /tmp/profile.plist
       plutil -extract Entitlements xml1 -o /tmp/entitlements.plist /tmp/profile.plist
       [ -d "$APP/Frameworks" ] && find "$APP/Frameworks" -mindepth 1 -maxdepth 1 \\
         -exec codesign -f -s ${IDENTITY} {} \\;
       codesign -f -s ${IDENTITY} --entitlements /tmp/entitlements.plist "$APP"
       (cd /tmp/payload && zip -qr /tmp/resigned.ipa Payload)

     Each extension in "$APP/PlugIns" needs its own profile and entitlements.
     Sign every one of them the same way before the last codesign.

Step 4 — Upload the re-signed IPA as a fresh build:
  better-update builds upload /tmp/resigned.ipa --platform ios --profile "${params.buildProfile}"

The new build will get a fresh build ID. The original build remains for
rollback. Disable or delete it when the re-signed build is verified.
`;
};
