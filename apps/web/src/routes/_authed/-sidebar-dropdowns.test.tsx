import { Sidebar } from "@better-update/ui/components/sidebar";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { renderWithQuery } from "../../../tests/helpers/render-with-query";
import { ThemeProvider } from "../../lib/theme-context";
import { OrgSwitcher } from "./-org-switcher";
import { UserMenu } from "./-user-menu";

// Base UI throws when a menu label is rendered outside a group, which only an
// open menu shows.

const acme = { id: "org-1", name: "Acme Corp", slug: "acme" };
const globex = { id: "org-2", name: "Globex Inc", slug: "globex" };

const openSwitcher = async (canCreateOrg: boolean) => {
  renderWithQuery(
    <Sidebar.Provider>
      <OrgSwitcher activeOrg={acme} orgs={[acme, globex]} canCreateOrg={canCreateOrg} />
    </Sidebar.Provider>,
  );
  const trigger = screen.getByRole("button", { name: "Switch organization" });
  expect(trigger).toHaveTextContent(acme.name);
  await userEvent.click(trigger);
  return screen.findByRole("menu");
};

describe(OrgSwitcher, () => {
  it("lists the organizations under one label, then the way to create another", async () => {
    const menu = await openSwitcher(true);

    const group = within(menu).getByRole("group", { name: "Organizations" });
    expect(within(group).getByRole("menuitem", { name: /Acme Corp/u })).toBeInTheDocument();
    expect(within(group).getByRole("menuitem", { name: /Globex Inc/u })).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: "Create organization" })).toBeInTheDocument();
  });

  it("does not offer a new organization to a user who may not create one", async () => {
    const menu = await openSwitcher(false);

    expect(
      within(menu).queryByRole("menuitem", { name: "Create organization" }),
    ).not.toBeInTheDocument();
  });
});

describe(UserMenu, () => {
  it("names the user and offers the account, the themes and the way out", async () => {
    renderWithQuery(
      <ThemeProvider>
        <UserMenu user={{ name: "Test User", email: "test@example.com" }} />
      </ThemeProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Account" }));

    const menu = await screen.findByRole("menu");
    expect(within(menu).getByRole("group", { name: /Test User/u })).toHaveTextContent(
      "test@example.com",
    );
    expect(within(menu).getByRole("menuitem", { name: "Account" })).toBeInTheDocument();
    expect(within(menu).getAllByRole("menuitemradio")).toHaveLength(3);
    expect(within(menu).getByRole("menuitem", { name: "Log out" })).toBeInTheDocument();
  });
});
