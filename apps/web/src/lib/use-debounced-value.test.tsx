import { act, renderHook } from "@testing-library/react";

import { useDebouncedValue } from "./use-debounced-value";

const DELAY_MS = 200;

const setup = () => {
  const view = renderHook(() => useDebouncedValue());
  return {
    current: () => view.result.current,
    type: (value: string) => {
      act(() => {
        view.result.current.setDraft(value);
      });
    },
    wait: (delayMs: number) => {
      act(() => {
        vi.advanceTimersByTime(delayMs);
      });
    },
  };
};

describe(useDebouncedValue, () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("settles on the trimmed text only once typing pauses", () => {
    const search = setup();
    search.type("f");
    search.wait(DELAY_MS - 1);
    search.type("foo ");
    search.wait(DELAY_MS - 1);

    expect(search.current()).toMatchObject({ draft: "foo ", settled: "", isSettling: true });

    search.wait(1);
    expect(search.current()).toMatchObject({ draft: "foo ", settled: "foo", isSettling: false });
  });

  it("settles an emptied input at once, and drops the value still pending", () => {
    const search = setup();
    search.type("foo");
    search.wait(DELAY_MS);
    search.type("foobar");
    search.type("");

    expect(search.current()).toMatchObject({ settled: "", isSearching: false, isSettling: false });

    search.wait(DELAY_MS);
    expect(search.current().settled).toBe("");
  });
});
