// Our own text for the codes a person can act on. `error_description` comes from
// the URL, so anyone can write it: never show it.
const LOGIN_ERRORS: ReadonlyMap<string, string> = new Map([
  [
    "email_not_verified",
    "Your email address is not verified at the provider. Verify it there, then sign in again.",
  ],
  [
    // Also what an unverified address gets when an account already uses it.
    "account_not_linked",
    "An account with this email address already exists, and this provider could not be linked to it. " +
      "Sign in with the provider you used before, or verify the address at this provider and try again.",
  ],
  [
    "email_not_found",
    "The provider did not share an email address. Add one to your account there, then sign in again.",
  ],
  ["access_denied", "Sign-in was cancelled at the provider."],
]);

export const loginErrorMessage = (code: string): string =>
  LOGIN_ERRORS.get(code) ?? "Sign-in did not finish. Try again.";

/** Where the provider flow returns on failure: this page, keeping the destination. */
export const loginErrorCallbackUrl = (origin: string, redirectTo: string): string =>
  `${origin}/auth/login?${new URLSearchParams({ redirectTo }).toString()}`;
