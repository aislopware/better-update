import "./app.css";

import {
  configureApiBaseUrl,
  getTypedApiError,
  isTransientApiError,
} from "@better-update/api-client";
import { Button } from "@better-update/ui/components/button";
import { QueryClient, defaultShouldDehydrateQuery } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { setupRouterSsrQueryIntegration } from "@tanstack/react-router-ssr-query";

import { NotFoundState } from "./components/not-found-state";
import { QueryErrorState } from "./components/query-error-state";
import { AuthClientError } from "./lib/auth-client";
import { fireAndForget } from "./lib/data-table/use-search-navigate";
import { getBaseThemeSnapshot } from "./lib/theme";
import { useRetryFailedLoad } from "./lib/use-retry-failed-load";
import { routeTree } from "./routeTree.gen";

import type { ThemeSnapshot } from "./lib/theme";

// eslint-disable-next-line eslint-js/no-restricted-syntax -- Vite build-time env; empty fallback resolves API calls against current origin via Vite dev proxy.
const apiBaseUrl: string = import.meta.env.VITE_API_URL ?? "";
configureApiBaseUrl(apiBaseUrl);

// No `vite:preloadError` listener here: it fires for every failed import, so a
// link hover would reload the page and a missing decoration would do so forever.
// The router itself reloads once when a route it has to render lost its chunk.

const formatError = (error: unknown): string => {
  if (error instanceof Error) {
    return error.stack ?? `${error.name}: ${error.message}`;
  }
  if (error === undefined) {
    return "undefined (a non-Error value was thrown — check the call stack)";
  }
  if (error === null) {
    return "null";
  }
  if (typeof error === "string") {
    return error;
  }
  if (typeof error === "object") {
    const seen = new WeakSet<object>();
    return JSON.stringify(
      error,
      (_key, value: unknown) => {
        if (typeof value !== "object" || value === null) {
          return value;
        }
        if (seen.has(value)) {
          return "[Circular]";
        }
        seen.add(value);
        return value;
      },
      2,
    );
  }
  // eslint-disable-next-line typescript-eslint/no-base-to-string -- error is now `number | bigint | boolean | symbol`; primitive String() is safe and the fallback we want
  return String(error);
};

interface RouterErrorInfo {
  readonly componentStack?: string;
}

const RouterErrorFallback = ({ error, info }: { error: unknown; info?: RouterErrorInfo }) => {
  const retry = useRetryFailedLoad();
  // Failures the API reported (Forbidden, NotFound, …) get the user-facing error
  // surface; everything else keeps the developer-oriented stack dump.
  return getTypedApiError(error) || error instanceof AuthClientError ? (
    <div className="mx-auto w-full max-w-3xl p-8">
      <QueryErrorState error={error} onRetry={retry} />
    </div>
  ) : (
    <div className="mx-auto flex max-w-3xl flex-col items-start gap-4 p-8">
      <div className="flex flex-col gap-1">
        <h2 className="text-xl font-semibold">Something went wrong</h2>
        <p className="text-kumo-subtle text-sm">A route failed to load.</p>
      </div>
      <pre className="bg-kumo-tint/40 max-h-96 w-full overflow-auto rounded-md border p-3 text-xs leading-relaxed whitespace-pre-wrap">
        {formatError(error)}
      </pre>
      {info?.componentStack ? (
        <details className="w-full">
          <summary className="text-kumo-subtle cursor-pointer text-xs">Component stack</summary>
          <pre className="bg-kumo-tint/40 mt-2 max-h-72 w-full overflow-auto rounded-md border p-3 text-xs leading-relaxed whitespace-pre-wrap">
            {info.componentStack}
          </pre>
        </details>
      ) : null}
      <Button
        type="button"
        variant="secondary"
        onClick={() => {
          fireAndForget(retry());
        }}
      >
        Try again
      </Button>
    </div>
  );
};

// An answer the API declares (Forbidden, NotFound, …) stays the same on a retry,
// which only delays the error surface. A lost connection or an overloaded
// server is worth another try.
const isWorthRetrying = (error: unknown): boolean =>
  error instanceof AuthClientError
    ? error.isTransient
    : getTypedApiError(error) === null || isTransientApiError(error);

export const getRouter = () => {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 60_000,
        gcTime: 5 * 60_000,
        retry: (failureCount, error) => failureCount < 3 && isWorthRetrying(error),
      },
      dehydrate: {
        shouldDehydrateQuery: (query) =>
          defaultShouldDehydrateQuery(query) || query.state.status === "pending",
      },
    },
  });

  const router = createRouter({
    // A getter, not a value: the router holds this object for the lifetime of
    // the app and spreads it into every match context, so the theme has to be
    // read at navigation time rather than frozen at boot.
    context: {
      queryClient,
      get theme(): ThemeSnapshot {
        return getBaseThemeSnapshot();
      },
    },
    defaultPreload: "intent",
    defaultPreloadStaleTime: 0,
    // Route context is rebuilt on every navigation. This keeps the previous
    // reference while its values are equal, so `useRouteContext()` readers do
    // not re-render on every page, sort or search change.
    defaultStructuralSharing: true,
    // A page that stays mounted from one project (or build, or update) to the
    // next would keep the forms and selections of the first. Search changes stay
    // on the same page, so they are not part of this.
    defaultRemountDeps: ({ params }) => params,
    defaultNotFoundComponent: NotFoundState,
    defaultErrorComponent: RouterErrorFallback,
    routeTree,
    scrollRestoration: true,
  });

  setupRouterSsrQueryIntegration({ router, queryClient });

  return router;
};

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
