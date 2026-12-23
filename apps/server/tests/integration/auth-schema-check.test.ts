import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";

import worker from "../../src";
import { incomingRequest } from "../helpers/incoming-request";

// better-auth validates the database schema at runtime unless told not to: each
// auth instance introspects every table (`sqlite_master`, then
// `pragma_table_info` and `PRAGMA index_list` per table), and auth requests
// wait for it. D1 migrations own the schema, so it is turned off.

/** `env.DB` that records the SQL of every statement it prepares. */
const recordingD1 = (db: D1Database, sql: string[]): D1Database =>
  new Proxy(db, {
    get: (target, property) => {
      if (property === "prepare") {
        return (query: string) => {
          sql.push(query);
          return target.prepare(query);
        };
      }
      if (property === "withSession") {
        return (constraint?: string) =>
          recordingD1(target.withSession(constraint) as unknown as D1Database, sql);
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

const send = async (path: string, init: RequestInit, workerEnv: Env) => {
  const ctx = createExecutionContext();
  const response = await worker.fetch(
    incomingRequest(`http://localhost${path}`, init),
    workerEnv,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return response;
};

const isIntrospection = (query: string) =>
  /pragma_table_info|index_list|sqlite_master/i.test(query);

describe("authenticated requests skip schema introspection", () => {
  const credentials = { email: "schema-check@example.com", password: "SecureP@ss123" };

  const signIn = async () => {
    const json = { method: "POST", headers: { "content-type": "application/json" } };
    await send(
      "/api/auth/sign-up/email",
      { ...json, body: JSON.stringify({ name: "Schema Check", ...credentials }) },
      env,
    );
    const response = await send(
      "/api/auth/sign-in/email",
      { ...json, body: JSON.stringify(credentials) },
      env,
    );
    const headers = {
      origin: "http://localhost",
      cookie: response.headers
        .getSetCookie()
        .filter((cookie) => cookie.startsWith("__Secure-better-auth.session_token="))
        .map((cookie) => cookie.split(";")[0])
        .join("; "),
    };
    // The management API needs an active organization; creating one sets it.
    const org = await send(
      "/api/auth/organization/create",
      {
        ...json,
        headers: { ...json.headers, ...headers },
        body: JSON.stringify({ name: "Schema Check", slug: `schema-check-${crypto.randomUUID()}` }),
      },
      env,
    );
    expect(org.status).toBe(200);
    return headers;
  };

  it.each(["/api/auth/get-session", "/api/projects"])("%s", async (path) => {
    const headers = await signIn();
    const sql: string[] = [];

    const response = await send(path, { headers }, { ...env, DB: recordingD1(env.DB, sql) });

    expect(response.status).toBe(200);
    expect(sql.filter(isIntrospection)).toStrictEqual([]);
  });
});
