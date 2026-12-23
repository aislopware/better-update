import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@better-update/ui/components/table";
import { render, screen } from "@testing-library/react";
import { compile } from "tailwindcss";

// Which rule wins depends on specificity and on the order Tailwind emits them,
// so the test has to run on the compiled classes.
const THEME = `
  @theme {
    --color-kumo-base: rgb(1 1 1);
    --color-kumo-elevated: rgb(2 2 2);
    --color-kumo-tint: rgb(3 3 3);
  }
  @tailwind utilities;
`;

const applyStyles = async () => {
  const classNames = Array.from(document.querySelectorAll("[class]"), (el) => [...el.classList]);
  const compiler = await compile(THEME);
  const css = compiler.build(classNames.flat());
  document.head.insertAdjacentHTML("beforeend", `<style>${css}</style>`);
};

describe("table row highlight", () => {
  it("marks the row whose menu is open, on odd and even rows alike", async () => {
    render(
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Name</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {["one", "two", "three", "four"].map((name, index) => (
            <TableRow key={name} data-testid={name}>
              <TableCell>
                <button type="button" aria-expanded={index < 2}>
                  Menu
                </button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>,
    );
    await applyStyles();
    const background = (name: string) => getComputedStyle(screen.getByTestId(name)).backgroundColor;

    const highlighted = "rgb(3, 3, 3)";
    const resting = "rgb(1, 1, 1)";
    expect(["one", "two", "three", "four"].map(background)).toStrictEqual([
      highlighted,
      highlighted,
      resting,
      resting,
    ]);
  });
});
