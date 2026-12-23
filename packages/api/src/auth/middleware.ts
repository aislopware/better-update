import { HttpApiMiddleware, HttpApiSecurity } from "effect/http-api";

import { Forbidden, Unauthorized } from "./errors";

import type { AuthContext } from "./context";

const bearerSecurity = HttpApiSecurity.bearer;
const cookieSecurity = HttpApiSecurity.apiKey({
  key: "__Secure-better-auth.session_token",
  in: "cookie",
});

export class Authentication extends HttpApiMiddleware.Service<
  Authentication,
  { provides: AuthContext }
>()("api/Authentication", {
  // `Unauthorized` (401): no/invalid credential, which a new login may fix.
  // `Forbidden` (403): a valid session whose user is not yet approved by a
  // superadmin, has no active organization, or is no longer a member of it.
  error: [Unauthorized, Forbidden],
  security: { bearer: bearerSecurity, cookie: cookieSecurity },
}) {}
