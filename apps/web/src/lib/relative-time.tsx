import { formatShortDateTime } from "./format-date";
import { formatRelativeFuture, formatRelativeTime } from "./format-relative-time";
import { useNow } from "./use-now";

import type { DateInput } from "./format-date";

// Canonical timestamp cell: relative text with the absolute datetime on hover.
export const RelativeTime = ({
  value,
  className,
}: {
  value: DateInput | null | undefined;
  className?: string;
}) => {
  const now = useNow();
  return value ? (
    <span title={formatShortDateTime(value)} className={className}>
      {formatRelativeTime(value, now)}
    </span>
  ) : (
    <span className="text-kumo-subtle">—</span>
  );
};

/** The text of a deadline ahead, "in 3 days", for use inside a sentence. */
export const RelativeFuture = ({ value }: { value: DateInput }) => {
  const now = useNow();
  return formatRelativeFuture(value, now);
};
