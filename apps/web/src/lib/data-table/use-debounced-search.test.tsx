import { act, renderHook } from "@testing-library/react";

import { useDebouncedSearch } from "./use-debounced-search";

const DELAY_MS = 300;

const setup = (query: string) => {
  const onCommit = vi.fn<(value: string) => void>();
  const view = renderHook(
    ({ initial }: { initial: string }) =>
      useDebouncedSearch({ initial, delayMs: DELAY_MS, onCommit }),
    { initialProps: { initial: query } },
  );
  return {
    onCommit,
    draft: () => view.result.current.draft,
    type: (value: string) => {
      act(() => {
        view.result.current.setDraft(value);
      });
    },
    idle: () => {
      act(() => {
        vi.advanceTimersByTime(DELAY_MS);
      });
    },
    navigate: (initial: string) => {
      view.rerender({ initial });
    },
  };
};

describe(useDebouncedSearch, () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("drops what is still pending once the reader leaves for another page", () => {
    onTestFinished(() => {
      globalThis.history.replaceState(null, "", "/");
    });
    const search = setup("");
    search.type("foo");
    globalThis.history.replaceState(null, "", "/elsewhere");
    search.idle();

    expect(search.onCommit).not.toHaveBeenCalled();
  });

  it("commits the trimmed value once the input is idle", () => {
    const search = setup("");
    search.type("fo");
    search.type("foo ");
    search.idle();

    expect(search.onCommit).toHaveBeenCalledExactlyOnceWith("foo");
  });

  it("follows a query that changes outside it, also back to an earlier one", () => {
    const search = setup("");
    search.type("foo");
    search.idle();
    search.navigate("foo");

    search.navigate("");
    expect(search.draft()).toBe("");

    search.navigate("foo");
    expect(search.draft()).toBe("foo");
  });

  it("keeps what was typed when its own commit reaches the URL", () => {
    const search = setup("");
    search.type("foo ");
    search.idle();
    search.type("foo bar");
    search.navigate("foo");

    expect(search.draft()).toBe("foo bar");
  });

  it("agrees with the URL when a commit lands after an outside change", () => {
    const search = setup("old");
    search.type("new");
    search.navigate("");
    search.idle();
    search.navigate("new");

    expect(search.onCommit).toHaveBeenCalledExactlyOnceWith("new");
    expect(search.draft()).toBe("new");
  });
});
