import { it } from "@effect/vitest";
import { Effect } from "effect";

// eslint-disable-next-line import-plugin/no-namespace -- vi.mock factory return must satisfy the full module namespace type
import type * as AppleUtilsModule from "@expo/apple-utils";
import type { Build, RequestContext } from "@expo/apple-utils";

import { encryptionLabel, listBuilds, summarizeBuild } from "./apple-builds";

const mocks = vi.hoisted(() => ({
  buildGetAsync: vi.fn<(...args: unknown[]) => Promise<unknown[]>>(),
}));

vi.mock(import("@expo/apple-utils"), () => {
  const mocked = { Build: { getAsync: mocks.buildGetAsync } };
  return { ...mocked, default: mocked } as unknown as typeof AppleUtilsModule;
});

const ctx = {} as RequestContext;

const makeBuilds = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `b${index}`,
    attributes: {
      version: String(index),
      processingState: "VALID",
      usesNonExemptEncryption: false,
      expired: false,
      uploadedDate: "2026-01-01T00:00:00Z",
    },
  }));

beforeEach(() => {
  mocks.buildGetAsync.mockReset();
});

describe(listBuilds, () => {
  it.effect("reads a single page when the limit fits in one", () =>
    Effect.gen(function* () {
      mocks.buildGetAsync.mockResolvedValue(makeBuilds(50));
      const builds = yield* listBuilds(ctx, "app-1", 50);
      expect(builds).toHaveLength(50);
      expect(mocks.buildGetAsync).toHaveBeenCalledWith(ctx, {
        query: { filter: { app: "app-1" }, sort: "-uploadedDate", limit: 50 },
        autoPaginate: false,
      });
    }),
  );

  it.effect("follows pages of the largest size for a bigger limit, then cuts to it", () =>
    Effect.gen(function* () {
      mocks.buildGetAsync.mockResolvedValue(makeBuilds(300));
      const builds = yield* listBuilds(ctx, "app-1", 250);
      expect(builds).toHaveLength(250);
      expect(builds[0]?.id).toBe("b0");
      expect(mocks.buildGetAsync).toHaveBeenCalledWith(ctx, {
        query: { filter: { app: "app-1" }, sort: "-uploadedDate", limit: 200 },
        autoPaginate: true,
      });
    }),
  );
});

describe(encryptionLabel, () => {
  it("does not call a build exempt before the question is answered", () => {
    const build = {
      id: "b1",
      attributes: { version: "1", processingState: "VALID", expired: false },
    } as unknown as Build;
    const { usesNonExemptEncryption } = summarizeBuild(build);
    expect(usesNonExemptEncryption).toBeNull();
    expect(encryptionLabel(usesNonExemptEncryption)).toBe("unanswered");
    expect(encryptionLabel(true)).toBe("non-exempt");
    expect(encryptionLabel(false)).toBe("exempt");
  });
});
