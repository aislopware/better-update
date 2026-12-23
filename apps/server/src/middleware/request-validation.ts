import { BadRequest, RequestValidation } from "@better-update/api";
import { Effect, SchemaIssue } from "effect";
import { HttpApiMiddleware } from "effect/http-api";

const REQUEST_PART = {
  Params: "path",
  Headers: "headers",
  Query: "query",
  Payload: "body",
} as const;

// A payload that fits no member of a union reports one issue per member.
const MAX_ISSUES = 5;

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1();

const describeIssue = (issue: SchemaIssue.Issue): string => {
  const { issues } = formatIssues(issue);
  const lines = issues.slice(0, MAX_ISSUES).map(({ path, message }) => {
    const field = (path ?? [])
      .map((segment) => String(typeof segment === "object" ? segment.key : segment))
      .join(".");
    return field === "" ? message : `${field}: ${message}`;
  });
  const hidden = issues.length - lines.length;
  return [...lines, ...(hidden > 0 ? [`and ${hidden} more`] : [])].join("; ");
};

/**
 * Without this, a request that does not match the endpoint's schema is answered
 * with an empty 400. The message never repeats a submitted value (it could be a
 * secret): the parser only records values when `reportInput` is on.
 */
export const RequestValidationLive = HttpApiMiddleware.layerSchemaErrorTransform(
  RequestValidation,
  (error) =>
    // The server's own response did not match the contract: stays a reported 500.
    error.kind === "Body" || error.kind === "ResponseHeaders"
      ? Effect.fail(error)
      : Effect.fail(
          new BadRequest({
            message: `Invalid request ${REQUEST_PART[error.kind]}: ${describeIssue(error.cause.issue)}`,
          }),
        ),
);
