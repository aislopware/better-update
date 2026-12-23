import { X509Certificate, generateKeyPairSync } from "node:crypto";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import forge from "node-forge";

import { certificateCommonName, createSigningRequest } from "./apple-csr";

describe(createSigningRequest, () => {
  it.effect("writes a name outside Latin-1 as readable UTF-8", () =>
    Effect.gen(function* () {
      const name = "Nguyễn Văn Ví Dụ";
      const { csrPem } = yield* createSigningRequest({ commonName: name, email: "vd@example.com" });

      const csr = forge.pki.certificationRequestFromPem(csrPem);
      expect(csr.verify()).toBe(true);
      const [commonName, email] = csr.subject.attributes as {
        value: string;
        valueTagClass: number;
      }[];
      expect(commonName?.valueTagClass).toBe(forge.asn1.Type.UTF8);
      expect(Buffer.from(commonName!.value, "latin1").toString("utf8")).toBe(name);
      expect(email?.valueTagClass).toBe(forge.asn1.Type.IA5STRING);
      expect(email?.value).toBe("vd@example.com");
    }),
  );

  it.effect("refuses an email address a certificate request cannot hold", () =>
    Effect.gen(function* () {
      const error = yield* createSigningRequest({
        commonName: "Example",
        email: "ví-dụ@example.com",
      }).pipe(Effect.flip);

      expect(error._tag).toBe("CredentialValidationError");
      expect(error.message).toMatch(/ascii/iu);
    }),
  );
});

describe(certificateCommonName, () => {
  const certificateNamed = (commonName: string | undefined) => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const cert = forge.pki.createCertificate();
    cert.publicKey = forge.pki.publicKeyFromPem(publicKey.export({ type: "spki", format: "pem" }));
    cert.setSubject([
      { shortName: "OU", value: "ABCDE12345" },
      ...(commonName === undefined
        ? []
        : [
            {
              name: "commonName",
              value: commonName,
              valueTagClass: forge.asn1.Type.UTF8 as unknown as forge.asn1.Class,
            },
          ]),
    ]);
    cert.sign(
      forge.pki.privateKeyFromPem(privateKey.export({ type: "pkcs8", format: "pem" })),
      forge.md.sha256.create(),
    );
    return new X509Certificate(forge.pki.certificateToPem(cert));
  };

  it("returns the name as written, not its escaped RFC 2253 form", () => {
    const name = "Developer ID Application: Société Exemple, Inc. (ABCDE12345)";
    expect(certificateCommonName(certificateNamed(name))).toBe(name);
  });

  it("is undefined for a certificate without one", () => {
    expect(certificateCommonName(certificateNamed(undefined))).toBeUndefined();
  });
});
