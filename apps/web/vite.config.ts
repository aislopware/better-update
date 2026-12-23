import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { reactDevtools } from "agent-react-devtools/vite";
import { defineConfig, loadEnv } from "vite";

import { siteDefines } from "./site-defines.ts";

export default defineConfig(({ mode }) => {
  // Load .env* files into a local env bag — Vite does not auto-populate
  // `process.env` at config-evaluation time, so direct `process.env.FOO`
  // For .env vars would be undefined here.
  const env = loadEnv(mode, process.cwd(), "");
  // eslint-disable-next-line node/no-process-env -- config file
  const portless = process.env["PORTLESS"] === "1";
  const apiProxyTarget = env["WEB_API_PROXY_TARGET"];
  const devtoolsEnabled = env["REACT_DEVTOOLS"] === "1";
  // The e2e server turns it off: a developer's dev server holds the fixed port.
  const inspectorEnabled = env["WEB_INSPECTOR"] !== "0";

  return {
    define: siteDefines(),
    plugins: [
      ...(devtoolsEnabled ? [reactDevtools()] : []),
      tailwindcss(),
      cloudflare({ inspectorPort: inspectorEnabled ? 9230 : false }),
      tanstackStart(),
      // React Compiler (the Rust `oxc-transform-react` port) auto-memoizes
      // components and hooks, so hand-written useMemo/useCallback/memo wrappers
      // stop being the way to keep renders cheap. React 19 ships the required
      // `react/compiler-runtime`, so no extra runtime package is needed.
      viteReact({ compiler: true }),
    ],
    server: {
      port: Number(env["PORT"]) || 6780,
      ...(portless && {
        ws: { host: "better-update.localhost", protocol: "wss" as const, clientPort: 443 },
        allowedHosts: ["better-update.localhost"],
      }),
      ...(apiProxyTarget !== undefined &&
        apiProxyTarget !== "" && {
          // `secure: false` accepts the local portless certificate.
          proxy: { "/api/": { target: apiProxyTarget, changeOrigin: true, secure: false } },
        }),
    },
  };
});
