import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect } from "effect";

import { openUrl } from "./open-url";

describe(openUrl, () => {
  let binDir = "";

  beforeEach(() => {
    binDir = mkdtempSync(path.join(tmpdir(), "bu-open-url-"));
    vi.stubEnv("PATH", binDir);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(binDir, { recursive: true, force: true });
  });

  it("reports a missing opener instead of raising an uncaught error", async () => {
    await expect(Effect.runPromise(openUrl("https://example.com", "linux"))).resolves.toBe(false);
  });

  it("reports an opener that cannot be executed", async () => {
    writeFileSync(path.join(binDir, "xdg-open"), "#!/bin/sh\n", { mode: 0o644 });
    await expect(Effect.runPromise(openUrl("https://example.com", "linux"))).resolves.toBe(false);
  });

  it("reports an address that spawn throws on", async () => {
    await expect(Effect.runPromise(openUrl("https://example.com/\0", "linux"))).resolves.toBe(
      false,
    );
  });

  it("neither waits for the opener nor stops it", async () => {
    const marker = path.join(binDir, "still-running");
    // Stands in for a browser that `xdg-open` runs in the foreground.
    writeFileSync(
      path.join(binDir, "xdg-open"),
      '#!/bin/sh\n/bin/sleep 0.5\n: > "$BU_TEST_MARKER"\n',
      { mode: 0o755 },
    );
    vi.stubEnv("BU_TEST_MARKER", marker);

    await expect(Effect.runPromise(openUrl("https://example.com", "linux"))).resolves.toBe(true);
    expect(existsSync(marker)).toBe(false);
    await vi.waitFor(
      () => {
        expect(existsSync(marker)).toBe(true);
      },
      { timeout: 10_000 },
    );
  });
});
