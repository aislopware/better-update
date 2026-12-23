import { generateVaultKey, sealEnvValue } from "@better-update/credentials-crypto";

import { revealEnvValue } from "./reveal";

const vaultKey = generateVaultKey();
const seal = (key: string, environment: string) =>
  sealEnvValue({
    vaultKey,
    vaultVersion: 1,
    vaultKind: "env",
    orgId: "org_1",
    key,
    environment,
    value: `${key}-${environment}`,
  });
const reveal = (envelope: ReturnType<typeof seal>, expectKey: string, expectEnvironment: string) =>
  revealEnvValue({
    vault: { vaultKey, envVaultVersion: 1 },
    orgId: "org_1",
    envelope,
    expectKey,
    expectEnvironment,
  });

describe(revealEnvValue, () => {
  it("shows a value that belongs to the row", () => {
    expect(reveal(seal("API_URL", "production"), "API_URL", "production")).toStrictEqual({
      ok: true,
      value: "API_URL-production",
    });
  });

  it("refuses the value of another variable or environment", () => {
    const envelope = seal("API_URL", "production");
    expect(reveal(envelope, "OTHER", "production").ok).toBe(false);
    expect(reveal(envelope, "API_URL", "preview").ok).toBe(false);
  });
});
