import { loadDeployConfig } from "@better-update/deploy-config";

/**
 * The deployment identity the web app bakes in at build time, as Vite
 * `define` entries for `import.meta.env.SITE_*` (typed in `src/vite-env.d.ts`,
 * read through `src/lib/site-config.ts`). Shared by `vite.config.ts` and
 * `vitest.config.ts` so tests see the same values a build does.
 */
export const siteDefines = (): Record<string, string> => {
  const config = loadDeployConfig();
  const github = config.githubClientId.length > 0;
  const google = config.googleClientId.length > 0;
  // Local development and tests keep the client ids in the server's own env, so
  // a config that names neither says nothing about which providers are on.
  const unknown = !github && !google;
  return {
    "import.meta.env.SITE_APP_HOST": JSON.stringify(config.appHost),
    "import.meta.env.SITE_APP_URL": JSON.stringify(config.appUrl),
    // Empty when the isolated env-vault origin is disabled — `isVaultHost()`
    // then matches local development hosts only.
    "import.meta.env.SITE_VAULT_HOST": JSON.stringify(config.vaultHost),
    "import.meta.env.SITE_LEGAL_EMAIL": JSON.stringify(config.legalEmail),
    "import.meta.env.SITE_ORG_CREATION": JSON.stringify(config.orgCreation),
    "import.meta.env.SITE_GITHUB_LOGIN": JSON.stringify(github || unknown),
    "import.meta.env.SITE_GOOGLE_LOGIN": JSON.stringify(google || unknown),
  };
};
