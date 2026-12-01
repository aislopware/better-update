import { expectedManifestUrl, updatesUrlWarning } from "./updates-url-check";

const PROJECT_ID = "00000000-0000-4000-8000-000000000001";
const BASE_URL = "https://updates.example.com";

const check = (updatesUrl: string | undefined) =>
  updatesUrlWarning({ updatesUrl, baseUrl: BASE_URL, projectId: PROJECT_ID, channel: "staging" });

describe(expectedManifestUrl, () => {
  it("joins the base URL and project id without a double slash", () => {
    expect(expectedManifestUrl(`${BASE_URL}/`, PROJECT_ID)).toBe(
      `${BASE_URL}/manifest/${PROJECT_ID}`,
    );
  });
});

describe(updatesUrlWarning, () => {
  it("accepts this project's manifest URL", () => {
    expect(check(`${BASE_URL}/manifest/${PROJECT_ID}`)).toBeUndefined();
  });

  it("ignores a trailing slash and host case", () => {
    expect(check(`https://UPDATES.example.com/manifest/${PROJECT_ID}/`)).toBeUndefined();
  });

  it("warns when updates.url is missing", () => {
    expect(check(undefined)).toContain("no updates.url");
    expect(check("  ")).toContain("better-update update configure");
  });

  it("warns when updates.url still points at EAS", () => {
    const warning = check("https://u.expo.dev/00000000-0000-4000-8000-000000000002");
    expect(warning).toContain("u.expo.dev");
    expect(warning).toContain(`${BASE_URL}/manifest/${PROJECT_ID}`);
    expect(warning).toContain('channel "staging"');
  });

  it("warns when updates.url names another project on the same server", () => {
    expect(check(`${BASE_URL}/manifest/00000000-0000-4000-8000-000000000003`)).toBeDefined();
  });

  it("warns on a value that is not a URL", () => {
    expect(check("not a url")).toContain("not a url");
  });
});
