import { Button } from "@better-update/ui/components/button";
import { cn } from "@better-update/ui/lib/utils";

import { fireAndForget } from "../lib/data-table/use-search-navigate";

interface SearchLoadErrorProps {
  readonly message?: string;
  readonly onRetry?: (() => unknown) | undefined;
  readonly className?: string;
}

/**
 * The button that was pressed goes away with the error while the list reloads,
 * and focus would fall to the page behind the open picker. Its search box takes
 * it instead, or the popup itself while it has no such box.
 */
const keepFocusInPicker = (button: Element): void => {
  const popup = button.closest<HTMLElement>('[role="dialog"]');
  const searchBox = popup?.querySelector<HTMLElement>(
    'input[role="combobox"], input[type="search"]',
  );
  (searchBox ?? popup)?.focus();
};

/** Stands where a picker's options would: "none found" would be a false answer. */
export const SearchLoadError = ({
  message = "Could not load results.",
  onRetry,
  className,
}: SearchLoadErrorProps) => (
  <div
    role="alert"
    className={cn("text-kumo-subtle flex flex-wrap items-center gap-2 text-sm", className)}
  >
    <span>{message}</span>
    {onRetry ? (
      <Button
        type="button"
        variant="secondary"
        size="sm"
        onClick={(event) => {
          keepFocusInPicker(event.currentTarget);
          fireAndForget(Promise.resolve(onRetry()));
        }}
      >
        Try again
      </Button>
    ) : null}
  </div>
);
