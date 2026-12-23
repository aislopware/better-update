import { useMountEffect } from "@better-update/react-hooks";
import { useRef, useState } from "react";

interface UseDebouncedSearchOptions {
  readonly initial: string;
  readonly delayMs: number;
  readonly onCommit: (value: string) => void;
}

interface UseDebouncedSearchResult {
  readonly draft: string;
  readonly setDraft: (value: string) => void;
}

/**
 * Drives a debounced text input bound to a downstream search-param update.
 * Maintains a synchronous "draft" for the input value and commits the trimmed
 * value after `delayMs` of idle, via `onCommit`.
 *
 * `initial` may change under a mounted input: a sidebar link to the same page
 * drops the query, Back restores one. The draft follows those changes, but not
 * the ones this hook committed itself, which would undo anything typed since.
 */
export const useDebouncedSearch = ({
  initial,
  delayMs,
  onCommit,
}: UseDebouncedSearchOptions): UseDebouncedSearchResult => {
  const [draft, setDraft] = useState(initial);
  const [seenInitial, setSeenInitial] = useState(initial);
  const [lastCommitted, setLastCommitted] = useState(initial);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  if (initial !== seenInitial) {
    setSeenInitial(initial);
    if (initial !== lastCommitted) {
      setLastCommitted(initial);
      setDraft(initial);
    }
  }

  useMountEffect(() => () => {
    if (debounceRef.current !== null) {
      clearTimeout(debounceRef.current);
    }
  });

  const handleChange = (value: string): void => {
    setDraft(value);
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
    }
    const { pathname } = globalThis.location;
    debounceRef.current = setTimeout(() => {
      // On the way to another page this one stays up until that one is ready,
      // and a commit would bring the reader back.
      if (globalThis.location.pathname !== pathname) {
        return;
      }
      const committed = value.trim();
      // An outside change may have replaced the draft while this was pending;
      // put it back, so the input says what the list is about to be narrowed by.
      setDraft(value);
      setLastCommitted(committed);
      onCommit(committed);
    }, delayMs);
  };

  return { draft, setDraft: handleChange };
};
