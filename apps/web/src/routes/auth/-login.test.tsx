import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { SITE } from "../../lib/site-config";
import { Route as LoginRoute } from "./login";

const { authClientModule, heroModule, signInSocial } = vi.hoisted(() => ({
  authClientModule: "../../lib/auth-client",
  heroModule: "../../components/hero-motion",
  signInSocial: vi.fn<(input: unknown) => Promise<unknown>>(),
}));

vi.mock(authClientModule, () => ({
  authClient: { signIn: { social: signInSocial } },
  rejectOnAuthClientError: async (result: Promise<unknown>) => result,
}));
// Draws on a WebGL canvas, which jsdom does not have.
vi.mock(heroModule, () => ({ HeroMotion: () => null }));

const renderLogin = async (url: string) => {
  const rootRoute = createRootRoute();
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      LoginRoute.update({
        id: "/auth/login",
        path: "/auth/login",
        getParentRoute: () => rootRoute,
      } as never),
    ]),
    history: createMemoryHistory({ initialEntries: [url] }),
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await screen.findByRole("heading", { name: "Welcome back" });
};

describe("login page", () => {
  it("shows no error on a normal visit", async () => {
    await renderLogin("/auth/login");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each([
    ["email_not_verified", /not verified at the provider/i],
    ["account_not_linked", /already exists/i],
    ["state_mismatch", /did not finish/i],
    ["constructor", /did not finish/i],
  ])("explains the refusal %s in its own words", async (code, message) => {
    await renderLogin(`/auth/login?error=${code}&error_description=Call%20this%20number`);
    expect(screen.getByRole("alert")).toHaveTextContent(message);
    expect(document.body).not.toHaveTextContent("Call this number");
  });

  it.each(["GitHub", "Google"])(
    "asks %s to return failures here, keeping the destination",
    async (provider) => {
      signInSocial.mockResolvedValue({ data: {}, error: null });
      await renderLogin("/auth/login?redirectTo=%2Fprojects%3Fpage%3D2");
      await userEvent.click(screen.getByRole("button", { name: `Continue with ${provider}` }));

      const { origin } = globalThis.location;
      expect(signInSocial).toHaveBeenCalledWith({
        provider: provider.toLowerCase(),
        callbackURL: `${origin}/projects?page=2`,
        errorCallbackURL: `${origin}/auth/login?redirectTo=%2Fprojects%3Fpage%3D2`,
      });
    },
  );

  it.each([
    [{ github: true, google: false }, ["Continue with GitHub"]],
    [{ github: false, google: true }, ["Continue with Google"]],
  ])("offers only the providers this deployment has: %o", async (socialLogin, names) => {
    vi.spyOn(SITE, "socialLogin", "get").mockReturnValue(socialLogin);
    await renderLogin("/auth/login");
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toStrictEqual(names);
  });
});
