import { siteDefines } from "../../site-defines";

const socialLogin = (github: string, google: string) => {
  vi.stubEnv("BU_GITHUB_CLIENT_ID", github);
  vi.stubEnv("BU_GOOGLE_CLIENT_ID", google);
  const defines = siteDefines();
  return {
    github: defines["import.meta.env.SITE_GITHUB_LOGIN"],
    google: defines["import.meta.env.SITE_GOOGLE_LOGIN"],
  };
};

describe("sign-in providers baked into the build", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("offers only the providers that have a client id", () => {
    expect(socialLogin("github-id", "")).toStrictEqual({ github: "true", google: "false" });
    expect(socialLogin("", "google-id")).toStrictEqual({ github: "false", google: "true" });
    expect(socialLogin("github-id", "google-id")).toStrictEqual({ github: "true", google: "true" });
  });

  it("offers both when the config names neither", () => {
    expect(socialLogin("", "")).toStrictEqual({ github: "true", google: "true" });
  });
});
