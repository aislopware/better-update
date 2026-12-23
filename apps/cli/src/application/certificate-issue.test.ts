import { it } from "@effect/vitest";
import { Effect } from "effect";

import { CertificateLimitError } from "../lib/credentials-generator";
import { quietServices } from "../lib/test-fake-tools";
import { issueCertificate } from "./certificate-issue";

// eslint-disable-next-line import-plugin/no-namespace -- vi.mock factory return must satisfy the full module namespace type
import type * as GeneratorModule from "../lib/credentials-generator-apple";
// eslint-disable-next-line import-plugin/no-namespace -- same reason
import type * as PromptsModule from "../lib/prompts";
import type { ApiClient } from "../services/api-client";

const mocks = vi.hoisted(() => ({
  generate: vi.fn<(...args: unknown[]) => unknown>(),
  list: vi.fn<(...args: unknown[]) => unknown>(),
  revoke: vi.fn<(...args: unknown[]) => unknown>(),
  promptMultiSelect:
    vi.fn<(message: string, options: readonly { value: string; label: string }[]) => string[]>(),
}));

vi.mock(import("../lib/prompts"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    promptMultiSelect: (message: string, options: readonly { value: string; label: string }[]) =>
      Effect.sync(() => mocks.promptMultiSelect(message, options)),
  } as unknown as typeof PromptsModule;
});

vi.mock(import("../lib/credentials-generator-apple"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    generateAndUploadDistributionCertificate: () => Effect.suspend(mocks.generate as never),
    listDistributionCerts: (...args: unknown[]) => Effect.sync(() => mocks.list(...args)),
    revokeDistributionCert: (...args: unknown[]) => Effect.sync(() => mocks.revoke(...args)),
  } as unknown as typeof GeneratorModule;
});

describe(issueCertificate, () => {
  it.effect("at Apple's limit offers certificates of the kind being issued, then retries", () =>
    Effect.gen(function* () {
      mocks.generate
        .mockReturnValueOnce(Effect.fail(new CertificateLimitError({ message: "limit" })))
        .mockReturnValueOnce(Effect.succeed({ id: "cert-new" }));
      mocks.list.mockReturnValue([
        {
          developerPortalIdentifier: "portal-1",
          serialNumber: "0123456789ABCDEF",
          displayName: "Example",
          certificateType: "DEVELOPMENT",
          expirationDate: "2030-01-01T00:00:00.000+0000",
        },
      ]);
      mocks.promptMultiSelect.mockReturnValue(["portal-1"]);

      const created = yield* issueCertificate({} as ApiClient, {}, "IOS_DEVELOPMENT");

      expect(created.id).toBe("cert-new");
      expect(mocks.list).toHaveBeenCalledWith({}, "IOS_DEVELOPMENT");
      expect(mocks.promptMultiSelect.mock.calls[0]![1]).toStrictEqual([
        { value: "portal-1", label: "0123456789AB… (Example, DEVELOPMENT, exp 2030-01-01)" },
      ]);
      expect(mocks.revoke).toHaveBeenCalledWith({}, "portal-1");
    }).pipe(Effect.provide(quietServices)),
  );
});
