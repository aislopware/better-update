import { Kysely } from "kysely";

import { makeD1Dialect } from "../cloudflare/d1-dialect";
import { envVarListWhere } from "./env-vars-sql";

import type { DB } from "../db/schema";
import type { EnvVarListFilters } from "./env-vars-sql";

// Compile-only Kysely: the SQLite compiler renders the statement, and the driver
// is never invoked (we only call `.compile()`), so the stub binding is inert.
const db = new Kysely<DB>({ dialect: makeD1Dialect({ database: {} as never }) });

const compileSearch = (search: string) =>
  db
    .selectFrom("env_vars")
    .select("env_vars.id")
    .where((eb) =>
      envVarListWhere(eb, { organizationId: "org", scope: "all", search } as EnvVarListFilters),
    )
    .compile();

describe(envVarListWhere, () => {
  // D1 rejects a LIKE pattern over 50 bytes, and `_` in it matches any character.
  it("binds a search term of any length as it is, without LIKE", () => {
    const key = "EXPO_PUBLIC_STOREFRONT_PERSISTENT_KEY_ENCRYPTION_SECRET";
    const compiled = compileSearch(` ${key} `);
    expect(compiled.sql).toContain(`instr(lower("env_vars"."key"), lower(?)) > 0`);
    expect(compiled.sql).not.toContain("LIKE");
    expect(compiled.parameters).toContain(key);
  });

  it("does not filter on a blank search term", () => {
    expect(compileSearch("  ").sql).not.toContain("instr");
  });
});
