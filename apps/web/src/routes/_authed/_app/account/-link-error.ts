// Our own text for the codes a person can act on. `error_description` comes from
// the URL, so anyone can write it: never show it.
const LINK_ERRORS: ReadonlyMap<string, string> = new Map([
  [
    "email_not_verified",
    "Your email address is not verified at the provider. Verify it there, then connect again.",
  ],
  [
    "email_does_not_match",
    "That account uses a different email address from this one. " +
      "Connect an account with the same address.",
  ],
  [
    "account_already_linked_to_different_user",
    "That account is already connected to another user. Connect a different one, " +
      "or disconnect it from that user first.",
  ],
  ["access_denied", "The request was cancelled at the provider."],
]);

export const linkErrorMessage = (code: string): string =>
  LINK_ERRORS.get(code) ?? "Connecting the account did not finish. Try again.";
