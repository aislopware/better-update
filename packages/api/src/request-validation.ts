import { HttpApiMiddleware } from "effect/http-api";

import { BadRequest } from "./domain/errors";

/** Answers a request that does not match its endpoint's schema with a `BadRequest` that says why. */
export class RequestValidation extends HttpApiMiddleware.Service<RequestValidation>()(
  "api/RequestValidation",
  { error: BadRequest },
) {}
