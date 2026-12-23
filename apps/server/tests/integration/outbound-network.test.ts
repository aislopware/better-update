import { env } from "cloudflare:workers";

// These suites are documented as local: a request that reached the network would
// pass or fail with the machine's connection.
describe("test pool network", () => {
  it("answers the Analytics Engine API itself", async () => {
    const response = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${env.ACCOUNT_ID}/analytics_engine/sql`,
      { method: "POST", body: "SELECT 1" },
    );

    expect(response.status).toBe(403);
    await expect(response.text()).resolves.toBe("Refused by the test pool");
  });

  it("fails any other outbound request, naming it", async () => {
    const response = await fetch("https://example.com/unplanned");

    expect(response.status).toBe(500);
    await expect(response.text()).resolves.toContain("https://example.com/unplanned");
  });
});
