import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

import { makeProject } from "../../../../tests/helpers/fixtures";
import { mockFetch } from "../../../../tests/helpers/mock-fetch";
import { renderWithQuery } from "../../../../tests/helpers/render-with-query";
import { ThemeProvider } from "../../../lib/theme-context";
import { CommandPalette } from "./-command-palette";

const Harness = () => {
  const [open, setOpen] = useState(false);
  return (
    <ThemeProvider initialTheme="light">
      <button
        type="button"
        onClick={() => {
          setOpen(true);
        }}
      >
        Open palette
      </button>
      <CommandPalette
        open={open}
        onOpenChange={setOpen}
        orgId="org-1"
        projectSlug={undefined}
        isSuperadmin={false}
      />
    </ThemeProvider>
  );
};

describe(CommandPalette, () => {
  it("reopens with an empty query after closing with Escape", async () => {
    mockFetch({
      "/api/projects": () => Response.json({ items: [], total: 0, page: 1, limit: 100 }),
    });
    const user = userEvent.setup();
    renderWithQuery(<Harness />);

    await user.click(screen.getByRole("button", { name: "Open palette" }));
    await user.type(await screen.findByPlaceholderText(/Search pages/u), "dark");
    expect(screen.getByText("Dark theme")).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByText("Light theme")).not.toBeInTheDocument();
      expect(screen.getByRole("dialog", { name: "Quick search" })).toBeInTheDocument();
    });

    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByPlaceholderText(/Search pages/u)).not.toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Open palette" }));
    await expect(screen.findByPlaceholderText(/Search pages/u)).resolves.toHaveValue("");
    expect(screen.getByText("Light theme")).toBeInTheDocument();
  });

  it("matches its own entries at once and searches the server once per pause", async () => {
    const queries: (string | null)[] = [];
    mockFetch({
      "/api/projects": (request) => {
        queries.push(new URL(request.url).searchParams.get("query"));
        return Response.json({ items: [], total: 0, page: 1, limit: 100 });
      },
    });
    const user = userEvent.setup();
    renderWithQuery(<Harness />);

    await user.click(screen.getByRole("button", { name: "Open palette" }));
    await user.type(await screen.findByPlaceholderText(/Search pages/u), "dark");
    expect(screen.queryByText("Light theme")).not.toBeInTheDocument();

    await waitFor(() => {
      expect(queries).toStrictEqual([null, "dark"]);
    });
  });

  it("does not call a failed project search an empty result", async () => {
    mockFetch({ "/api/projects": () => new Response("", { status: 500 }) });
    const user = userEvent.setup();
    renderWithQuery(<Harness />);

    await user.click(screen.getByRole("button", { name: "Open palette" }));
    await user.type(await screen.findByPlaceholderText(/Search pages/u), "storefront");
    expect(screen.getByText("Searching…")).toBeInTheDocument();

    await expect(screen.findByRole("alert")).resolves.toHaveTextContent("Could not load projects.");
    expect(screen.queryByText("No results found.")).not.toBeInTheDocument();

    mockFetch({
      "/api/projects": () =>
        Response.json({
          items: [makeProject({ name: "Storefront" })],
          total: 1,
          page: 1,
          limit: 100,
        }),
    });
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await expect(screen.findByText("Storefront")).resolves.toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Search pages/u)).toHaveFocus();
  });
});
