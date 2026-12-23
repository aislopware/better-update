import { Dialog, DialogContent } from "@better-update/ui/components/dialog";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { mockFetch } from "../../../tests/helpers/mock-fetch";
import { renderWithQuery } from "../../../tests/helpers/render-with-query";
import { CreateOrgDialog } from "./-create-org-dialog";
import { CreateProjectFormContent } from "./_app/projects/-create-dialog";
import { Route as OnboardingRoute } from "./onboarding";

const { authClientModule, createOrganization } = vi.hoisted(() => ({
  authClientModule: "../../lib/auth-client",
  createOrganization: vi.fn<(input: unknown) => Promise<unknown>>(),
}));

vi.mock(authClientModule, async (importOriginal) => ({
  ...(await importOriginal<object>()),
  authClient: { organization: { create: createOrganization } },
}));

const noop = (): void => undefined;

const user = { email: "ada@example.com", role: "admin", approved: true };

const renderOnboarding = () => {
  const rootRoute = createRootRoute();
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      OnboardingRoute.update({
        id: "/_authed/onboarding",
        path: "/onboarding",
        getParentRoute: () => rootRoute,
      } as never),
    ]),
    context: { user, session: { user }, orgs: [] },
    history: createMemoryHistory({ initialEntries: ["/onboarding"] }),
  });
  renderWithQuery(<RouterProvider router={router as never} />);
};

describe.each([
  {
    form: "onboarding",
    show: renderOnboarding,
    nameLabel: "Organization name",
    slugLabel: "URL slug",
    submitLabel: "Create organization",
  },
  {
    form: "create organization",
    show: () => {
      renderWithQuery(<CreateOrgDialog open onOpenChange={noop} />);
    },
    nameLabel: "Organization name",
    slugLabel: "Organization URL",
    submitLabel: "Create organization",
  },
  {
    form: "create project",
    show: () => {
      renderWithQuery(
        <Dialog open>
          <DialogContent>
            <CreateProjectFormContent orgId="org-1" onSuccess={noop} />
          </DialogContent>
        </Dialog>,
      );
    },
    nameLabel: "Project name",
    slugLabel: "Slug",
    submitLabel: "Create project",
  },
])("$form: slug filled from the name", ({ show, nameLabel, slugLabel, submitLabel }) => {
  const open = async () => {
    show();
    return {
      name: await screen.findByRole("textbox", { name: nameLabel }),
      slug: screen.getByRole("textbox", { name: slugLabel }),
      submit: screen.getByRole("button", { name: submitLabel }),
    };
  };

  it("follows the name as it is typed, without an early error", async () => {
    const { name, slug } = await open();

    await userEvent.type(name, "A");
    expect(slug).toHaveValue("a");
    expect(screen.queryByText(/slug must be/iu)).not.toBeInTheDocument();

    await userEvent.type(name, "cme Inc.");
    expect(slug).toHaveValue("acme-inc");
  });

  it("stops following once the slug is edited, and starts again when it is cleared", async () => {
    const { name, slug } = await open();

    await userEvent.type(slug, "custom-slug");
    await userEvent.type(name, "Acme");
    expect(slug).toHaveValue("custom-slug");

    await userEvent.clear(slug);
    await userEvent.clear(name);
    await userEvent.type(name, "Beta Corp");
    expect(slug).toHaveValue("beta-corp");
  });

  it("sends the name without the spaces around it, and refuses only spaces", async () => {
    const sent = vi.fn<(input: unknown) => void>();
    // Refused, so that the form does not go on to the next page.
    createOrganization.mockImplementation(async (input) => {
      sent(input);
      return { data: null, error: { message: "Taken", status: 400 } };
    });
    mockFetch({
      "POST /api/projects": async (request) => {
        sent(await request.json());
        return new Response("Taken", { status: 409 });
      },
    });
    const { name, slug, submit } = await open();

    await userEvent.type(slug, "my-app");
    await userEvent.type(name, "  ");
    await userEvent.click(submit);
    expect(screen.getByText("Name must be at least 2 characters")).toBeInTheDocument();

    await userEvent.type(name, "My app ");
    await userEvent.tab();
    await userEvent.click(submit);
    await waitFor(() => {
      expect(sent).toHaveBeenCalledTimes(1);
    });
    expect(sent).toHaveBeenCalledWith(expect.objectContaining({ name: "My app", slug: "my-app" }));
  });

  it("drops the error of an empty slug that the name then fills", async () => {
    const { name, slug, submit } = await open();

    await userEvent.click(name);
    await userEvent.click(slug);
    await userEvent.click(name);
    expect(screen.getByText("Slug must be at least 2 characters")).toBeInTheDocument();
    expect(submit).toBeDisabled();

    await userEvent.type(name, "Acme");
    await userEvent.tab();
    expect(slug).toHaveValue("acme");
    expect(screen.queryByText(/slug must be/iu)).not.toBeInTheDocument();
    expect(submit).toBeEnabled();
  });

  it("drops the error of a slug that was too long once the name is shortened", async () => {
    const { name, submit } = await open();

    await userEvent.type(name, "a".repeat(49));
    await userEvent.click(submit);
    await screen.findByText("Slug must be at most 48 characters");

    await userEvent.type(name, "{Backspace}");
    expect(screen.queryByText(/slug must be/iu)).not.toBeInTheDocument();
    expect(submit).toBeEnabled();
  });
});
