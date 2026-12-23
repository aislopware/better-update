// Superadmin bootstrap + global-role helpers. Pure so they can be unit-tested
// without a Worker runtime. The Better Auth `admin` plugin stores the global
// role as a (potentially comma-separated) string; `role = "admin"` marks a
// superadmin who may approve other users.

export const parseSuperadminEmails = (raw: string | undefined): ReadonlySet<string> => {
  if (raw === undefined || raw.length === 0) {
    return new Set();
  }
  return new Set(
    raw
      .split(",")
      .map((email) => email.trim().toLowerCase())
      .filter((email) => email.length > 0),
  );
};

export const isSuperadminEmail = (
  email: string | null | undefined,
  superadmins: ReadonlySet<string>,
): boolean => {
  if (!email) {
    return false;
  }
  return superadmins.has(email.trim().toLowerCase());
};

/**
 * What a new user starts with beyond what the sign-up sent. A SUPERADMIN_EMAILS
 * address becomes an approved superadmin, but only when the provider vouches for
 * the address: the match on it is the whole proof. Test mode has no provider
 * (email/password sign-ups are never verified), and approves everyone so the
 * suites exercise the app as approved users.
 */
export const newUserAccess = (
  user: { readonly email: string; readonly emailVerified?: boolean | undefined },
  options: { readonly superadminEmails: ReadonlySet<string>; readonly testMode: boolean },
): { readonly role?: "admin"; readonly approved?: true } => {
  const trusted = options.testMode || user.emailVerified === true;
  if (trusted && isSuperadminEmail(user.email, options.superadminEmails)) {
    return { role: "admin", approved: true };
  }
  return options.testMode ? { approved: true } : {};
};

/**
 * Whether to refuse an identity whose address the provider has not verified. It
 * would block the real owner of the address later. Someone who already has an
 * account keeps signing in.
 */
export const isUnverifiedIdentity = (
  user: { readonly emailVerified?: unknown },
  source: { readonly method: string; readonly action: string },
): boolean =>
  source.method === "oauth" &&
  (source.action === "create-user" || source.action === "link-account") &&
  user.emailVerified !== true;

export const roleIsSuperadmin = (role: string | null | undefined): boolean => {
  if (!role) {
    return false;
  }
  return role
    .split(",")
    .map((part) => part.trim())
    .includes("admin");
};

// Who may create an organization (`ORG_CREATION`). "superadmin" restricts it to
// superadmins; anything else keeps the default: any approved user (or superadmin).
export const mayCreateOrganization = (
  user: { readonly approved: boolean; readonly role: string | null | undefined },
  policy: string | undefined,
): boolean => roleIsSuperadmin(user.role) || (policy?.trim() !== "superadmin" && user.approved);
