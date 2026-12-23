import { generateKeyPairSync } from "node:crypto";

import forge from "node-forge";

// 2048-bit RSA keypair + self-signed code-signing cert so signing is exercised with real crypto end to end (the way the device
// verifies). node:crypto emits the PEM private key; node-forge wraps the
// matching public key in a self-signed cert.
export const makeKeypairAndCert = (): {
  readonly privateKeyPem: string;
  readonly certificatePem: string;
} => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const privateKeyPem = privateKey.export({ type: "pkcs1", format: "pem" });
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" });

  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.publicKeyFromPem(publicKeyPem);
  cert.serialNumber = "01";
  cert.validity.notBefore = new Date();
  cert.validity.notAfter = new Date();
  cert.validity.notAfter.setFullYear(cert.validity.notBefore.getFullYear() + 1);
  const attrs = [{ name: "commonName", value: "Better Update Code Signing" }];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.setExtensions([
    { name: "keyUsage", digitalSignature: true, keyCertSign: true },
    { name: "basicConstraints", cA: true },
    { name: "extKeyUsage", codeSigning: true },
  ]);
  cert.sign(forge.pki.privateKeyFromPem(privateKeyPem), forge.md.sha256.create());

  return { privateKeyPem, certificatePem: forge.pki.certificateToPem(cert) };
};
