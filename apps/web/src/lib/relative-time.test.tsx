import { act, render, screen } from "@testing-library/react";

import { RelativeFuture, RelativeTime } from "./relative-time";

const NOW = new Date("2026-03-01T12:00:30Z");

const passMinutes = (minutes: number) => {
  act(() => {
    vi.advanceTimersByTime(minutes * 60_000);
  });
};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
});

describe(RelativeTime, () => {
  it("keeps up with the clock while it stays on screen", () => {
    render(<RelativeTime value="2026-03-01T12:00:00Z" />);
    expect(screen.getByText("just now")).toBeInTheDocument();

    passMinutes(5);
    expect(screen.getByText("5 minutes ago")).toBeInTheDocument();

    passMinutes(120);
    expect(screen.getByText("2 hours ago")).toBeInTheDocument();
  });

  it("reads a value ahead of the clock as just now", () => {
    render(<RelativeTime value="2026-03-01T12:00:45Z" />);
    expect(screen.getByText("just now")).toBeInTheDocument();
  });

  it("shares one timer between all timestamps and stops it with the last one", () => {
    const first = render(<RelativeTime value="2026-03-01T12:00:00Z" />);
    const second = render(<RelativeTime value="2026-03-01T11:00:00Z" />);
    expect(vi.getTimerCount()).toBe(1);

    first.unmount();
    expect(vi.getTimerCount()).toBe(1);
    second.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe(RelativeFuture, () => {
  it("counts down and then says that the deadline has passed", () => {
    render(<RelativeFuture value="2026-03-01T12:10:00Z" />);
    expect(screen.getByText("in 10 minutes")).toBeInTheDocument();

    passMinutes(4);
    expect(screen.getByText("in 6 minutes")).toBeInTheDocument();

    passMinutes(6);
    expect(screen.getByText("expired")).toBeInTheDocument();
  });
});
