import { screen } from "@testing-library/react";

import { renderWithQuery } from "../../tests/helpers/render-with-query";
import { ErrorBoundary } from "./error-boundary";

const Thrower = ({ value }: { value: unknown }): never => {
  throw value;
};

describe(ErrorBoundary, () => {
  it("surfaces a reload screen at once when a non-Error value is thrown", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    renderWithQuery(
      <ErrorBoundary>
        <Thrower value={undefined} />
      </ErrorBoundary>,
    );

    expect(screen.getByText("Something went wrong")).toBeInTheDocument();
    expect(screen.getByText("The page failed to load.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reload page" })).toBeInTheDocument();
  });

  it("shows the message and a retry button for a real Error", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    renderWithQuery(
      <ErrorBoundary>
        <Thrower value={new Error("boom")} />
      </ErrorBoundary>,
    );

    expect(screen.getByText("Something went wrong")).toBeInTheDocument();
    expect(screen.getByText("boom")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});
