import { DateRangePicker } from "@better-update/ui/components/date-range-picker";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const openPicker = async (from = new Date(2026, 5, 1), to = new Date(2026, 5, 5)) => {
  const onChange = vi.fn<(value: unknown) => void>();
  const user = userEvent.setup();
  render(<DateRangePicker value={{ from, to }} onChange={onChange} />);
  await user.click(screen.getByRole("button", { name: /jun/i }));
  return { onChange, user };
};

describe("date range picker", () => {
  it("names its popover", async () => {
    await openPicker();
    expect(screen.getByRole("dialog", { name: "Date range" })).toBeInTheDocument();
  });

  it("covers whole days when both time fields are cleared", async () => {
    const { onChange, user } = await openPicker();

    fireEvent.change(screen.getByLabelText("From time"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("To time"), { target: { value: "" } });
    await user.click(screen.getByRole("button", { name: "Apply" }));

    expect(onChange).toHaveBeenCalledWith({
      from: new Date(2026, 5, 1, 0, 0, 0, 0),
      to: new Date(2026, 5, 5, 23, 59, 59, 999),
    });
  });

  it("applies the times that were typed", async () => {
    const { onChange, user } = await openPicker();

    fireEvent.change(screen.getByLabelText("From time"), { target: { value: "08:30" } });
    fireEvent.change(screen.getByLabelText("To time"), { target: { value: "17:15" } });
    await user.click(screen.getByRole("button", { name: "Apply" }));

    expect(onChange).toHaveBeenCalledWith({
      from: new Date(2026, 5, 1, 8, 30, 0, 0),
      to: new Date(2026, 5, 5, 17, 15, 59, 999),
    });
  });

  it("refuses a day that ends before it starts, and says which time is wrong", async () => {
    const day = new Date(2026, 5, 1);
    const { onChange, user } = await openPicker(day, day);
    const toTime = screen.getByLabelText("To time");
    fireEvent.change(screen.getByLabelText("From time"), { target: { value: "18:00" } });
    fireEvent.change(toTime, { target: { value: "09:00" } });

    expect(toTime).toHaveAccessibleDescription("Must not be before the From time");
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();

    fireEvent.change(toTime, { target: { value: "18:00" } });
    await user.click(screen.getByRole("button", { name: "Apply" }));

    expect(onChange).toHaveBeenCalledWith({
      from: new Date(2026, 5, 1, 18, 0, 0, 0),
      to: new Date(2026, 5, 1, 18, 0, 59, 999),
    });
  });

  it("lets a range over several days end at an earlier time than it starts", async () => {
    await openPicker();
    fireEvent.change(screen.getByLabelText("From time"), { target: { value: "18:00" } });
    fireEvent.change(screen.getByLabelText("To time"), { target: { value: "09:00" } });

    expect(screen.getByRole("button", { name: "Apply" })).toBeEnabled();
  });

  it("puts each arrow beside the month it moves from", async () => {
    await openPicker();
    const monthOf = (arrow: RegExp) => {
      const month = screen.getByRole("button", { name: arrow }).closest(".rdp-month");
      return within(month as HTMLElement).getByRole("status").textContent;
    };

    expect(monthOf(/previous month/i)).toBe("June 2026");
    expect(monthOf(/next month/i)).toBe("July 2026");
  });
});
