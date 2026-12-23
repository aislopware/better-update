/// <reference types="vitest/globals" />
import { fromBase64 } from "@better-update/encoding";

import { openCredential, openEnvValue } from "./index";

// Synthetic, sealed by the release before age-encryption 0.4 and @noble 2.5. Never regenerate
// them: they prove that stored secrets still open, so the type names, the schema version and
// the AAD layout cannot change unnoticed.
const vaultKey = Uint8Array.from({ length: 32 }, (_, index) => index);
const dek = Uint8Array.from({ length: 32 }, (_, index) => 255 - index);
const envValues = [
  {
    id: "88771da4-4323-4ed2-88cb-08ceb8ce802b",
    ciphertext:
      "aidyzQo9PI1zbepQVhF19Emzaybe7bsjlWXk2Loa3LqgOlFNgM/7IGMF3wqYG28fwdabvKMBY2B9vURHeVV6SnyxpL8BcGpdFDSfacrhw8wXTZP2BzP8S2iOcbkPZ6s+w6Cukt3xs4cbhaIxakyxEvYENtmOG4f3+8HxQ77Fp/Iwvp+OablKo0U1GXyEW56u6Ki3TPUnO6U4RaKkGXgpEha1tA4KB+gBTBfEC91rzn2EhZXSSFWQC439WUyRxmzXIUOnSEhCtJH0t+YoqE+2YTHAdFGx5Rw7KUubvMQMUMt8FUO6QR2RTbemqHFrmzMwAr4GuGRuOM4/wF6djCI7",
    wrappedDek:
      "zEnf2Jme0mujeMTDuc16lY1H22EjbUNY4jxqsY8o4z0JrlPFV/qVQCO5pqLRUiOCFB4jY8qJbrMigKGmLHXF2H27ru9Hl2S6",
    vaultVersion: 1,
    vaultKind: "env",
  },
  {
    id: "fc0069b9-8eaf-4a97-8868-68673b40f7c6",
    ciphertext:
      "/8HfOOKMJxS3wjPp3OAd0BpEfoyeb1xp7NZIccnW1ROuiwL67JVlKuVDcwwXUeiIwATrVtjg5vokeSoSWWuXaGphaOKQtLMw/cmgVkE7Spay5cPeVNyulfnRsJyJv405ZJp4DZFTMoDXCk9z31B2BG8rwVvMntANrXuoDa1F+ez9P6i5JpuNnxd2lwgj/8AwH2BXpC9kh2NbVfhz9qxLRVytAHmZrV03K4sB7qqTTeGuGCKwPL+SLMEvZQ0YeaCdPcraxC+/q4hu0G3uDxgiA5T9HXWBvW8ffj+X1JlOzDQwpNAD+mT+kpppRIjo2oo6nxHQHsvB4zeFt8zGfMqN",
    wrappedDek:
      "4Zv+fKT8yulltusD4632YHB6DWvfimbw76pT3DCZVw6COspFK3rkYZZdx5TxJeOb17XNNyVx/vMwYpwu8fdSm1DMTCw0gkI9",
    vaultVersion: 1,
    vaultKind: "credentials",
  },
] as const;
const credential =
  "c8wIXHgc/Fyfsga5dSwIHVCMXWAjwXjy5iCHbco6LiOFYCGJMtJCXvOoypEM4nPySfDPcKxLxHpOz4lCx3DleY1tFSgM2d08AbED7T+qOwh+UqYsXYZbJElXKH0TONycFeraX0huzDGmYIIDAM/thHaPr2sNtm6tTZ92TyatTaRTo05sHgX2a7L0mqYIY6quhejwNr46W917pPvIR/l6q+BhERBfMSXKq5jGsX2wtHQ=";

describe("secrets stored by older releases", () => {
  it.each(envValues)("opens an env value of the $vaultKind vault", (stored) => {
    expect(
      openEnvValue({ ...stored, vaultKey, orgId: "org_1", credentialId: stored.id }),
    ).toStrictEqual({ value: "giá trị \u{1F511}\n", key: "API_URL", environment: "production" });
  });

  it("opens a credential blob", () => {
    expect(
      openCredential({
        dek,
        ciphertext: fromBase64(credential),
        expect: {
          schemaVersion: 1,
          orgId: "org_1",
          credentialId: "cred_1",
          credentialType: "ascApiKey",
        },
      }),
    ).toMatchObject({ metadata: { keyId: "ABC" }, secret: { pem: "x" } });
  });
});
