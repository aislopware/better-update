import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { mockFetch } from "../../../../../tests/helpers/mock-fetch";
import { renderWithQuery } from "../../../../../tests/helpers/render-with-query";
import { OrgGeneralForm } from "./-org-general-form";

const setup = () => {
  const saved = vi.fn<(body: unknown) => void>();
  mockFetch({
    "PATCH /api/organization": async (request) => {
      saved(await request.json());
      return Response.json({ id: "org-1", name: "Org", slug: "org", logoUrl: null });
    },
  });
  renderWithQuery(<OrgGeneralForm name="Old Org" slug="old-org" />);
  return {
    saved,
    name: screen.getByRole("textbox", { name: "Organization name" }),
    slug: screen.getByRole("textbox", { name: "URL slug" }),
    save: screen.getByRole("button", { name: "Save changes" }),
  };
};

describe(OrgGeneralForm, () => {
  it("keeps the slug when only the name changes", async () => {
    const { saved, name, slug, save } = setup();

    await userEvent.clear(name);
    await userEvent.type(name, "New Org Name");
    expect(slug).toHaveValue("old-org");
    await userEvent.click(save);

    await waitFor(() => {
      expect(saved).toHaveBeenCalledWith({ name: "New Org Name", slug: "old-org" });
    });
  });

  it("sends the name without the spaces around it", async () => {
    const { saved, name, save } = setup();

    await userEvent.clear(name);
    await userEvent.type(name, " My app ");
    await userEvent.click(save);

    await waitFor(() => {
      expect(saved).toHaveBeenCalledWith({ name: "My app", slug: "old-org" });
    });
  });

  it("sends a slug that was edited", async () => {
    const { saved, slug, save } = setup();

    await userEvent.type(slug, "-2");
    await userEvent.click(save);

    await waitFor(() => {
      expect(saved).toHaveBeenCalledWith({ name: "Old Org", slug: "old-org-2" });
    });
  });

  it("refuses a name that is too short", async () => {
    const { name, save } = setup();

    await userEvent.clear(name);
    await userEvent.type(name, "A");
    await userEvent.tab();

    expect(screen.getByText("Name must be at least 2 characters")).toBeInTheDocument();
    expect(save).toBeDisabled();
  });

  it("refuses a slug with capital letters", async () => {
    const { slug, save } = setup();

    await userEvent.clear(slug);
    await userEvent.type(slug, "AB");
    await userEvent.tab();

    expect(screen.getByText(/lowercase/u)).toBeInTheDocument();
    expect(save).toBeDisabled();
  });
});
