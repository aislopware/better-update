/**
 * Where Xcode looks for installed provisioning profiles. Xcode resolves them
 * under the account's home directory as the user database records it, not
 * under `$HOME`, and the two part ways whenever `HOME` is redirected (a CI job,
 * `sudo -E`, an isolated test home). `os.homedir()` follows `$HOME`;
 * `os.userInfo().homedir` reads the user database (Bun 1.5+).
 */
import os from "node:os";
import path from "node:path";

/**
 * Xcode 16+'s profile directory, then the one earlier versions (and iOS tooling)
 * use. A function, not a constant: `os.userInfo()` throws when the uid has no
 * passwd entry, and this module is imported on every platform.
 */
export const xcodeProfileDirectories = () => {
  const { homedir } = os.userInfo();
  return {
    userData: path.join(
      homedir,
      "Library",
      "Developer",
      "Xcode",
      "UserData",
      "Provisioning Profiles",
    ),
    mobileDevice: path.join(homedir, "Library", "MobileDevice", "Provisioning Profiles"),
  };
};
