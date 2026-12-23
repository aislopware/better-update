import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@better-update/ui/components/table";
import { act, render, screen } from "@testing-library/react";

// jsdom has no layout, so the widths a browser would measure are set by hand.
const notifyResize = new Set<() => void>();

class ResizeObserverFake {
  public readonly observe: () => void;
  public readonly unobserve: () => void;
  public readonly disconnect: () => void;
  public constructor(callback: () => void) {
    this.observe = () => {
      notifyResize.add(callback);
    };
    this.unobserve = () => {};
    this.disconnect = () => {
      notifyResize.delete(callback);
    };
  }
}

const resize = (widths: { readonly table: number; readonly container: number }) => {
  vi.spyOn(Element.prototype, "scrollWidth", "get").mockReturnValue(widths.table);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(widths.container);
  act(() => {
    notifyResize.forEach((notify) => {
      notify();
    });
  });
};

const renderTable = () => {
  vi.stubGlobal("ResizeObserver", ResizeObserverFake);
  return render(
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Build</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow>
          <TableCell>1.0.0</TableCell>
        </TableRow>
      </TableBody>
    </Table>,
  );
};

describe("a table wider than its panel", () => {
  it("can be reached with the keyboard, and names itself", () => {
    renderTable();
    resize({ table: 900, container: 400 });

    const scroller = screen.getByRole("group", { name: "Scrollable table" });
    expect(scroller).toContainElement(screen.getByRole("table"));
    expect(scroller).toHaveAttribute("tabindex", "0");
  });

  it("is no tab stop while it fits", () => {
    const { container, unmount } = renderTable();
    resize({ table: 400, container: 400 });
    expect(container.querySelector("[tabindex]")).toBeNull();

    resize({ table: 900, container: 400 });
    expect(container.querySelector("[tabindex]")).not.toBeNull();
    resize({ table: 400, container: 400 });
    expect(container.querySelector("[tabindex]")).toBeNull();

    unmount();
    expect(notifyResize.size).toBe(0);
  });
});
