import { useMountEffect } from "@better-update/react-hooks";
import { useRef, useState } from "react";

const SEARCH_DELAY_MS = 200;

interface DebouncedValue {
  /** What the input shows, on every keystroke. */
  readonly draft: string;
  readonly setDraft: (next: string) => void;
  /** The trimmed draft once typing paused: the value for a query key. */
  readonly settled: string;
  /** Something is typed, whether or not `settled` caught up with it. */
  readonly isSearching: boolean;
  /** The draft is ahead of `settled`: a request for it is still to come. */
  readonly isSettling: boolean;
}

/**
 * A picker's search text and the debounced copy of it that goes to the server.
 * An emptied input settles at once, so clearing or closing a picker returns to
 * its default list without a pause.
 *
 * A search box bound to a URL param uses `useDebouncedSearch` instead.
 */
export const useDebouncedValue = (): DebouncedValue => {
  const [draft, setDraft] = useState("");
  const [settled, setSettled] = useState("");
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useMountEffect(() => () => {
    clearTimeout(timerRef.current);
  });

  const trimmed = draft.trim();

  return {
    draft,
    setDraft: (next) => {
      setDraft(next);
      clearTimeout(timerRef.current);
      const value = next.trim();
      if (value === "") {
        setSettled("");
        return;
      }
      timerRef.current = setTimeout(() => {
        setSettled(value);
      }, SEARCH_DELAY_MS);
    },
    settled,
    isSearching: trimmed !== "",
    isSettling: trimmed !== settled,
  };
};
