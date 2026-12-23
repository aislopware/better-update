import { Button } from "@better-update/ui/components/button";
import { useRouterState } from "@tanstack/react-router";
import { ErrorBoundary as ReactErrorBoundary } from "react-error-boundary";

import type { ReactNode } from "react";
import type { FallbackProps } from "react-error-boundary";

import { fireAndForget } from "./data-table/use-search-navigate";
import { useRetryFailedLoad } from "./use-retry-failed-load";

const ErrorScreen = ({
  message,
  actionLabel,
  onAction,
}: {
  message: string;
  actionLabel: string;
  onAction: () => void;
}) => (
  <div className="mx-auto flex max-w-2xl flex-col items-start gap-4 py-16">
    <div className="flex flex-col gap-1">
      <h2 className="text-xl font-semibold">Something went wrong</h2>
      <p className="text-kumo-subtle text-sm">{message}</p>
    </div>
    <Button onClick={onAction} variant="secondary">
      {actionLabel}
    </Button>
  </div>
);

const reloadPage = () => {
  globalThis.location.reload();
};

const DefaultFallback = ({ error, resetErrorBoundary }: FallbackProps) => {
  const retry = useRetryFailedLoad();
  return error instanceof Error ? (
    <ErrorScreen
      actionLabel="Try again"
      message={error.message}
      onAction={() => {
        fireAndForget(retry());
        resetErrorBoundary();
      }}
    />
  ) : (
    <ErrorScreen
      actionLabel="Reload page"
      message="The page failed to load."
      onAction={reloadPage}
    />
  );
};

export const ErrorBoundary = ({ children }: { children: ReactNode }) => {
  // The page on screen, not `location`: that one names the next page as soon as
  // a navigation starts. Resetting then would only fail the old page once more,
  // and its error would still stand when the next page arrives.
  const href = useRouterState({
    select: (state) => (state.resolvedLocation ?? state.location).href,
  });
  return (
    <ReactErrorBoundary FallbackComponent={DefaultFallback} resetKeys={[href]}>
      {children}
    </ReactErrorBoundary>
  );
};
