import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { renderWithQuery } from "../../../../../tests/helpers/render-with-query";
import { DeleteOrgSection } from "./-delete-org-section";

// The auth client keeps the `fetch` it finds when its module loads, so the stub
// has to be in place before the imports above run.
const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<(input: string | URL | Request, init?: RequestInit) => Promise<Response>>();
  vi.stubGlobal("fetch", mock);
  return mock;
});

const openDialog = async () => {
  const user = userEvent.setup();
  renderWithQuery(<DeleteOrgSection orgId="org-1" name="My Org" slug="my-org" />);
  await user.click(screen.getByRole("button", { name: "Delete" }));
  return {
    user,
    input: await screen.findByLabelText("Type my-org to confirm deletion"),
    confirm: screen.getByRole("button", { name: "Delete permanently" }),
  };
};

describe(DeleteOrgSection, () => {
  it("offers the deletion only while the exact slug is typed", async () => {
    const { user, input, confirm } = await openDialog();
    expect(confirm).toBeDisabled();

    await user.type(input, "my-or");
    expect(confirm).toBeDisabled();

    await user.type(input, "g");
    expect(confirm).toBeEnabled();

    await user.type(input, "x");
    expect(confirm).toBeDisabled();
  });

  it("offers to sign in again when the sign-in is too old", async () => {
    fetchMock.mockImplementation(async () =>
      Response.json({ code: "SESSION_NOT_FRESH", message: "Sign in again" }, { status: 403 }),
    );
    const { user, input, confirm } = await openDialog();

    await user.type(input, "my-org");
    await user.click(confirm);

    await expect(
      screen.findByRole("button", { name: "Sign in again" }),
    ).resolves.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete permanently" })).not.toBeInTheDocument();
  });

  it("keeps the form when the deletion fails for another reason", async () => {
    fetchMock.mockImplementation(async () =>
      Response.json({ code: "FORBIDDEN", message: "Not allowed" }, { status: 403 }),
    );
    const { user, input, confirm } = await openDialog();

    await user.type(input, "my-org");
    await user.click(confirm);

    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(confirm).toBeEnabled();
    });
    expect(screen.queryByRole("button", { name: "Sign in again" })).not.toBeInTheDocument();
  });

  it("does not offer a second deletion while the first is still running", async () => {
    const { promise } = Promise.withResolvers<Response>();
    fetchMock.mockImplementation(async () => promise);
    const { user, input, confirm } = await openDialog();

    await user.type(input, "my-org");
    await user.click(confirm);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await vi.waitFor(() => {
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Delete" }));
    const reopened = await screen.findByLabelText("Type my-org to confirm deletion");
    expect(reopened).toHaveValue("");
    await user.type(reopened, "my-org");

    const again = screen.getByRole("button", { name: /Delete permanently/u });
    expect(again).toBeDisabled();
    await user.click(again);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("asks for the slug again after the sign-in prompt is closed", async () => {
    fetchMock.mockImplementation(async () =>
      Response.json({ code: "SESSION_NOT_FRESH", message: "Sign in again" }, { status: 403 }),
    );
    const { user, input, confirm } = await openDialog();

    await user.type(input, "my-org");
    await user.click(confirm);
    await screen.findByRole("button", { name: "Sign in again" });
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await vi.waitFor(() => {
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Delete" }));
    await expect(
      screen.findByLabelText("Type my-org to confirm deletion"),
    ).resolves.toBeInTheDocument();
  });
});
