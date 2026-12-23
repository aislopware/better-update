import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

import { renderWithQuery } from "../../tests/helpers/render-with-query";
import { ServerSearchCombobox, useServerSearchList } from "./server-search-combobox";

const FIRST_PAGE = ["Alpha App", "Beta App", "Gamma App"];
// Beyond the first page: only a search reaches it.
const NAMES = [...FIRST_PAGE, "Needle App"];

// The fake server: substring-filters like the real list endpoints do.
const answer = (query: string | undefined): readonly string[] =>
  query ? NAMES.filter((name) => name.toLowerCase().includes(query.toLowerCase())) : FIRST_PAGE;

const idOf = (name: string): string => name.toLowerCase().replaceAll(" ", "-");

const Harness = ({
  initial = "",
  selectedLabel,
  onRequest = answer,
}: {
  initial?: string;
  selectedLabel?: string;
  onRequest?: (query: string | undefined) => readonly string[];
}) => {
  const [value, setValue] = useState(initial);
  const list = useServerSearchList((query) => ({
    queryKey: ["test-projects", query ?? ""],
    queryFn: async () => ({
      items: onRequest(query).map((name) => ({ id: idOf(name), name })),
    }),
  }));
  const { refetch } = list;

  return (
    <ServerSearchCombobox
      value={value}
      onValueChange={setValue}
      selectedLabel={selectedLabel}
      options={list.items.map((item) => ({ value: item.id, label: item.name }))}
      search={list.search}
      onSearchChange={list.handleSearchChange}
      isPending={list.isPending}
      isError={list.isError}
      onRetry={refetch}
      placeholder="Select a project"
      ariaLabel="Project"
    />
  );
};

const trigger = () => screen.getByRole("combobox", { name: "Project" });

describe(ServerSearchCombobox, () => {
  it("opens with the default list and reflects a picked option on the trigger", async () => {
    const user = userEvent.setup();
    renderWithQuery(<Harness />);

    expect(trigger()).toHaveTextContent("Select a project");
    await user.click(trigger());

    await expect(screen.findByText("Alpha App")).resolves.toBeInTheDocument();
    expect(screen.getByText("Gamma App")).toBeInTheDocument();

    await user.click(screen.getByText("Beta App"));
    await waitFor(() => {
      expect(trigger()).toHaveTextContent("Beta App");
    });
  });

  it("keeps the label of an item the default list does not have", async () => {
    const user = userEvent.setup();
    renderWithQuery(<Harness />);

    await user.click(trigger());
    await screen.findByText("Alpha App");
    expect(screen.queryByText("Needle App")).not.toBeInTheDocument();

    await user.type(screen.getByPlaceholderText("Search…"), "needle");
    await user.click(await screen.findByRole("option", { name: "Needle App" }));

    // Closing clears the search: once the list is back at the default page, only
    // the label remembered from the pick can still name the selection.
    await waitFor(() => {
      expect(screen.queryByPlaceholderText("Search…")).not.toBeInTheDocument();
    });
    await user.click(trigger());
    await expect(screen.findByRole("option", { name: "Alpha App" })).resolves.toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Needle App" })).not.toBeInTheDocument();
    expect(screen.getByText("Needle App")).toBeInTheDocument();
  });

  it("names a value from outside the list by the label its caller knows", async () => {
    renderWithQuery(<Harness initial="needle-app" selectedLabel="Needle App" />);

    expect(trigger()).toHaveTextContent("Needle App");
  });

  it("asks the server once for a typed word, not once per keystroke", async () => {
    const user = userEvent.setup();
    const onRequest = vi.fn<typeof answer>(answer);
    renderWithQuery(<Harness onRequest={onRequest} />);

    await user.click(trigger());
    await user.type(await screen.findByPlaceholderText("Search…"), "needle");
    await screen.findByRole("option", { name: "Needle App" });

    expect(onRequest.mock.calls).toStrictEqual([[undefined], ["needle"]]);
  });

  it("says the list failed to load instead of claiming there is none, and retries", async () => {
    const user = userEvent.setup();
    const onRequest = vi.fn<typeof answer>(answer).mockImplementationOnce(() => {
      throw new Error("Internal error");
    });
    renderWithQuery(<Harness onRequest={onRequest} />);

    await user.click(trigger());
    await expect(screen.findByRole("alert")).resolves.toHaveTextContent("Could not load results.");
    expect(screen.queryByText("No matches found.")).not.toBeInTheDocument();

    // By keyboard, straight from the search box the popup opens on.
    await waitFor(() => {
      expect(screen.getByPlaceholderText("Search…")).toHaveFocus();
    });
    await user.tab();
    expect(screen.getByRole("button", { name: "Try again" })).toHaveFocus();
    await user.keyboard("{Enter}");
    await expect(screen.findByRole("option", { name: "Alpha App" })).resolves.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    // Straight on to a search, with no click back into the box.
    const input = screen.getByPlaceholderText("Search…");
    expect(input).toHaveFocus();
    await user.keyboard("beta");
    expect(input).toHaveValue("beta");
    await waitFor(() => {
      expect(screen.queryByRole("option", { name: "Alpha App" })).not.toBeInTheDocument();
    });
    await user.keyboard("{ArrowDown}{Enter}");
    await waitFor(() => {
      expect(trigger()).toHaveTextContent("Beta App");
    });
  });
});
