import { Console, Effect } from "effect";

import {
  distributionCertChoice,
  iosCertificatesOnly,
  makeAppleTeamLabeler,
  pushKeyChoice,
} from "../lib/credential-choices";
import { revokeLocalApnsKey } from "../lib/credentials-generator-apns";
import { revokeLocalDistributionCertificate } from "../lib/credentials-generator-apple-revoke";
import { MissingCredentialsError } from "../lib/exit-codes";
import { printKeyValue } from "../lib/output";
import { promptConfirm, promptSelect } from "../lib/prompts";
import { AppleAuth } from "../services/apple-auth";
import { pickRevocationAscKey } from "./revocation-asc-key";

import type { WizardContext } from "./credentials-manager-shared";

export const revokeIosDistributionCert = (ctx: WizardContext) =>
  Effect.gen(function* () {
    const listing = yield* ctx.api.appleDistributionCertificates.list();
    // The iOS section of the wizard. macOS certificates are revoked from
    // `credentials revoke --id <id>`, which takes any certificate kind.
    const certs = { items: iosCertificatesOnly(listing.items) };
    if (certs.items.length === 0) {
      return yield* new MissingCredentialsError({
        message: "No distribution certificates in this account.",
        hint: "Run 'Add a new distribution certificate' to create one first.",
      });
    }
    const teamLabel = makeAppleTeamLabeler((yield* ctx.api.appleTeams.list()).items);
    const localId = yield* promptSelect<string>(
      "Select a distribution certificate to revoke",
      certs.items.map((cert) => distributionCertChoice(cert, teamLabel(cert.appleTeamId))),
    );
    const target = certs.items.find((entry) => entry.id === localId);
    if (target === undefined) {
      return yield* new MissingCredentialsError({
        message: `Selected certificate ${localId} not found.`,
        hint: "Re-run and pick again.",
      });
    }
    const ascApiKeyId = yield* pickRevocationAscKey(ctx.api, target.appleTeamId);
    const keepLocal = yield* promptConfirm("Keep the certificate in this account after revoking?", {
      initialValue: false,
    });
    yield* Console.log("Calling Apple to revoke the certificate...");
    const result = yield* revokeLocalDistributionCertificate(ctx.api, {
      ascApiKeyId,
      distributionCertificateId: localId,
      keepLocal,
    });
    yield* Console.log("Revoke complete.");
    yield* printKeyValue([
      ["Local ID", result.localId],
      ["Serial", result.serialNumber],
      ["Revoked on Apple", result.revokedOnApple ? "yes" : "no (not present on portal)"],
      ["Deleted locally", result.deletedLocally ? "yes" : "no (kept)"],
    ]);
    return undefined;
  });

export const revokeIosPushKey = (ctx: WizardContext) =>
  Effect.gen(function* () {
    const { items } = yield* ctx.api.applePushKeys.list();
    if (items.length === 0) {
      return yield* new MissingCredentialsError({
        message: "No APNs push keys in this account.",
        hint: "Run 'Add a new push key' to create one first.",
      });
    }
    const teamLabel = makeAppleTeamLabeler((yield* ctx.api.appleTeams.list()).items);
    const localId = yield* promptSelect<string>(
      "Select a push key to revoke",
      items.map((key) => pushKeyChoice(key, teamLabel(key.appleTeamId))),
    );
    const target = items.find((entry) => entry.id === localId);
    if (target === undefined) {
      return yield* new MissingCredentialsError({
        message: `Selected push key ${localId} not found.`,
        hint: "Re-run and pick again.",
      });
    }
    const keepLocal = yield* promptConfirm("Keep the key in this account after revoking?", {
      initialValue: false,
    });
    const auth = yield* AppleAuth;
    const session = yield* auth.ensureLoggedIn();
    yield* Console.log("Logging in to Apple and revoking the push key...");
    const result = yield* revokeLocalApnsKey(ctx.api, {
      context: auth.buildRequestContext(session),
      pushKeyId: target.id,
      keyId: target.keyId,
      keepLocal,
    });
    yield* Console.log("Revoke complete.");
    yield* printKeyValue([
      ["Local ID", result.localId],
      ["Key ID", result.keyId],
      ["Revoked on Apple", result.revokedOnApple ? "yes" : "no (not present on portal)"],
      ["Deleted locally", result.deletedLocally ? "yes" : "no (kept)"],
    ]);
    return undefined;
  });
