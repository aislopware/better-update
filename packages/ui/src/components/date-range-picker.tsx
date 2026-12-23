import { CalendarIcon } from "@phosphor-icons/react";
import { format } from "date-fns";
import { useState } from "react";

import type { ReactNode } from "react";

import { Badge } from "#/components/badge";
import { Button } from "#/components/button";
import type { DateRange } from "#/components/date-picker";
import { DatePicker } from "#/components/date-picker";
import { Input } from "#/components/input";
import { Popover } from "#/components/popover";
import { Separator } from "#/components/separator";
import { Toolbar } from "#/components/toolbar";
import { cn } from "#/lib/utils";

export interface DateRangePickerProps {
  readonly value: DateRange | undefined;
  readonly onChange: (value: DateRange | undefined) => void;
  readonly placeholder?: string;
  readonly numberOfMonths?: number;
  readonly className?: string;
  readonly triggerClassName?: string;
  /**
   * "outline" = form-field trigger showing the value inline;
   * "filter" = a `Toolbar` item showing it as a badge, for the row above a
   * data table. Only valid inside a `Toolbar`.
   */
  readonly triggerVariant?: "outline" | "filter";
}

const formatTime = (date: Date | undefined, fallback: string): string =>
  date ? format(date, "HH:mm") : fallback;

const renderLabel = (range: DateRange | undefined, placeholder: string): ReactNode => {
  if (!range?.from) {
    return <span className="text-kumo-subtle">{placeholder}</span>;
  }
  if (!range.to || range.from.getTime() === range.to.getTime()) {
    return format(range.from, "LLL dd, y HH:mm");
  }
  const sameYear = range.from.getFullYear() === range.to.getFullYear();
  if (sameYear) {
    return `${format(range.from, "LLL dd HH:mm")} – ${format(range.to, "LLL dd HH:mm, y")}`;
  }
  return `${format(range.from, "LLL dd, y HH:mm")} – ${format(range.to, "LLL dd, y HH:mm")}`;
};

const FilterTriggerContent = ({
  value,
  placeholder,
}: {
  value: DateRange | undefined;
  placeholder: string;
}) => (
  <>
    <CalendarIcon aria-hidden="true" />
    {placeholder}
    {value?.from ? (
      <>
        <Separator
          orientation="vertical"
          className="mx-0.5 my-auto data-[orientation=vertical]:h-4"
        />
        <Badge variant="secondary" className="rounded-sm px-1.5 font-normal">
          {renderLabel(value, placeholder)}
        </Badge>
      </>
    ) : null}
  </>
);

// A time input the user cleared reports "", which means the whole day: without
// the default, the end bound stays at midnight and the last day drops out.
const applyTimeToDate = (date: Date, time: string, isEnd: boolean): Date => {
  const [hourPart, minutePart] = (time || (isEnd ? "23:59" : "00:00")).split(":");
  const hours = Number(hourPart);
  const minutes = Number(minutePart);
  const next = new Date(date);
  next.setHours(hours, minutes, isEnd ? 59 : 0, isEnd ? 999 : 0);
  return next;
};

/**
 * The popover body. Split out so that its draft state — the range being picked
 * and the two time bounds — is seeded on mount and thrown away on close: the
 * popover only mounts its content while open, so reopening always starts from
 * the range actually in force rather than from an abandoned edit.
 */
const DateRangePanel = ({
  value,
  numberOfMonths,
  onApply,
  onReset,
}: {
  value: DateRange | undefined;
  numberOfMonths: number;
  onApply: (next: DateRange | undefined) => void;
  onReset: () => void;
}) => {
  const [pendingRange, setPendingRange] = useState<DateRange | undefined>(value);
  const [fromTime, setFromTime] = useState(formatTime(value?.from, "00:00"));
  const [toTime, setToTime] = useState(formatTime(value?.to, "23:59"));
  // The calendar reads this on its first render only: open onto the month
  // already in force, or this month when nothing is selected. The clock read
  // lives in a lazy initializer because React Compiler treats `new Date()` in
  // render as impure and would skip the whole component.
  // eslint-disable-next-line react/hook-use-state -- seeded once on mount, never set
  const [defaultMonth] = useState(() => value?.from ?? new Date());
  const applied = pendingRange?.from && {
    from: applyTimeToDate(pendingRange.from, fromTime, false),
    to: applyTimeToDate(pendingRange.to ?? pendingRange.from, toTime, true),
  };
  // Not swapped silently: the end may have been meant for the next day.
  const isReversed = applied !== undefined && applied.from > applied.to;

  return (
    <>
      <DatePicker
        mode="range"
        numberOfMonths={numberOfMonths}
        onChange={setPendingRange}
        selected={pendingRange}
        defaultMonth={defaultMonth}
        // The calendar sits in a `p-0` popover so the footer's rule can run
        // edge to edge; the breathing room the grid needs is therefore its own.
        className="p-3"
        // Each arrow sits beside the month it moves from. Kumo's default puts
        // both over the second month, where they read as a pager for it alone.
        navLayout="around"
      />
      <div className="border-kumo-hairline flex flex-col gap-3 border-t p-3">
        <div className="grid grid-cols-2 items-start gap-3">
          <Input
            label="From time"
            size="sm"
            type="time"
            value={fromTime}
            onChange={(event) => {
              setFromTime(event.target.value);
            }}
          />
          <Input
            label="To time"
            size="sm"
            type="time"
            value={toTime}
            error={isReversed ? "Must not be before the From time" : ""}
            onChange={(event) => {
              setToTime(event.target.value);
            }}
          />
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onReset}>
            Reset
          </Button>
          {/* Kumo's default button is the secondary one, so the pair read
              identically and the committing action had no more weight than the
              one that throws the edit away. */}
          <Button
            variant="primary"
            disabled={isReversed}
            onClick={() => {
              onApply(applied);
            }}
          >
            Apply
          </Button>
        </div>
      </div>
    </>
  );
};

/**
 * Hand-written, unlike its generated neighbours: Kumo's own `DateRangePicker`
 * keeps the selected range in local state with no way to seed or read it, so a
 * range held in the URL could neither open pre-filled nor be applied. This
 * composes the controlled calendar behind it (`DatePicker mode="range"`) with
 * the trigger, the time-of-day bounds and the apply/reset pair the audit-log
 * filter needs.
 */
export const DateRangePicker = ({
  value,
  onChange,
  placeholder = "Pick a date range",
  numberOfMonths = 2,
  className,
  triggerClassName,
  triggerVariant = "outline",
}: DateRangePickerProps) => {
  const [open, setOpen] = useState(false);

  const handleApply = (next: DateRange | undefined): void => {
    onChange(next);
    setOpen(false);
  };

  const handleReset = (): void => {
    onChange(undefined);
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        render={
          triggerVariant === "filter" ? (
            <Toolbar.Button className={cn(triggerClassName)} />
          ) : (
            <Button className={cn("justify-start", triggerClassName)} variant="secondary" />
          )
        }
      >
        {triggerVariant === "filter" ? (
          <FilterTriggerContent value={value} placeholder={placeholder} />
        ) : (
          <>
            <CalendarIcon aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate text-left">
              {renderLabel(value, placeholder)}
            </span>
          </>
        )}
      </Popover.Trigger>
      <Popover.Content align="start" className={cn("w-auto p-0", className)}>
        <Popover.Title className="sr-only">Date range</Popover.Title>
        {/* The months stack on a phone, taller than the space around the trigger:
            scroll there, so Apply stays in reach. Not on the popup itself, which
            would clip its arrow. */}
        <div className="max-h-(--available-height) overflow-y-auto rounded-[inherit]">
          <DateRangePanel
            value={value}
            numberOfMonths={numberOfMonths}
            onApply={handleApply}
            onReset={handleReset}
          />
        </div>
      </Popover.Content>
    </Popover>
  );
};
