import { Empty } from "@better-update/ui/components/empty";
import { cn } from "@better-update/ui/lib/utils";

import type { ReactNode } from "react";

interface DetailHeaderProps {
  /** Entity name — single line, truncates with a hover tooltip when a string. */
  readonly title: ReactNode;
  /** Inline badges after the title (Built-in, Rollback, …). */
  readonly badges?: ReactNode;
  /**
   * Meta row under the title: mono id chips (CopyableId/CopyableMono),
   * StatusDot/Badge, and timestamps composed as one readable sentence.
   */
  readonly meta?: ReactNode;
  /** Right-aligned actions; place the primary action rightmost. */
  readonly actions?: ReactNode;
  readonly className?: string;
}

/**
 * The single header primitive for entity detail pages (channel, update, build,
 * runtime, fingerprint, submission): truncating title + badges, a quiet meta
 * sentence, and a trailing actions slot. On a phone the badges move to a line of
 * their own. Use PageHeader for list/settings pages; use DetailNotFound below for
 * the matching not-found state.
 */
export const DetailHeader = ({ title, badges, meta, actions, className }: DetailHeaderProps) => (
  <header className={cn("flex flex-wrap items-start justify-between gap-4", className)}>
    <div className="flex min-w-0 flex-col gap-1.5">
      {/* Same size as PageHeader's title: a detail page is a page, and a title
          that shrinks when you open a record reads as a sub-section of the list
          you came from rather than as the thing you navigated to. */}
      <h1 className="font-heading flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-3xl leading-tight font-semibold sm:flex-nowrap">
        <span className="min-w-0 truncate" title={typeof title === "string" ? title : undefined}>
          {title}
        </span>
        {badges ? (
          <span className="flex min-w-0 items-center gap-2 sm:max-w-1/2 sm:shrink-0">{badges}</span>
        ) : null}
      </h1>
      {meta ? (
        <div className="text-kumo-subtle flex flex-wrap items-center gap-x-3 gap-y-1 text-sm wrap-anywhere tabular-nums">
          {meta}
        </div>
      ) : null}
    </div>
    {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
  </header>
);

interface DetailNotFoundProps {
  /** Entity icon, e.g. `<BroadcastIcon />`. */
  readonly icon: ReactNode;
  readonly title: string;
  readonly description: string;
  /** Back-navigation action — pass a `RouterLinkButton` carrying its own label. */
  readonly backLink?: ReactNode;
}

/** Shared not-found state for entity detail pages. */
export const DetailNotFound = ({ icon, title, description, backLink }: DetailNotFoundProps) => (
  <Empty icon={icon} title={title} description={description} contents={backLink} />
);
