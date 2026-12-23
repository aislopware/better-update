import { useSyncExternalStore } from "react";

const MINUTE_MS = 60_000;

const listeners = new Set<() => void>();
const clock: { timer: ReturnType<typeof setTimeout> | undefined } = { timer: undefined };

// Aimed at the next minute boundary rather than a minute from now, because that
// is when the snapshot below changes.
const scheduleTick = (): void => {
  clock.timer = setTimeout(
    () => {
      scheduleTick();
      listeners.forEach((listener) => {
        listener();
      });
    },
    MINUTE_MS - (Date.now() % MINUTE_MS),
  );
};

const subscribe = (listener: () => void): (() => void) => {
  if (listeners.size === 0) {
    scheduleTick();
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      clearTimeout(clock.timer);
    }
  };
};

const currentMinute = (): number => Math.floor(Date.now() / MINUTE_MS) * MINUTE_MS;

/**
 * The time at the start of the current minute, in epoch milliseconds, re-read
 * every minute from one timer shared by the whole page.
 *
 * Text that depends on the time has to be computed from this value. React
 * Compiler caches what a component renders on its inputs and cannot see a clock
 * read inside a helper, so such text would keep its first wording.
 */
export const useNow = (): number => useSyncExternalStore(subscribe, currentMinute, currentMinute);
