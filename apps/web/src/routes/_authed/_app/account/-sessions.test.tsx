import { toastManager } from "@better-update/ui/components/toast";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { renderWithQuery } from "../../../../../tests/helpers/render-with-query";
import { sessionQueryOptions } from "../../../../queries/auth";
import { Route } from "./sessions";

// The auth client keeps the `fetch` it finds when its module loads, so the stub
// has to be in place before the imports above run.
const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<(input: string | URL | Request, init?: RequestInit) => Promise<Response>>();
  vi.stubGlobal("fetch", mock);
  return mock;
});

const makeSession = (id: string) => ({
  id,
  token: `token-${id}`,
  userId: "user-1",
  userAgent: null,
  ipAddress: "203.0.113.7",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  expiresAt: "2026-01-08T00:00:00.000Z",
});

const current = makeSession("current");
const other = makeSession("other");

/** Answer each `/api/auth/*` route with a fixed status and body. */
const serveAuth = (
  routes: Record<string, { readonly status?: number; readonly body: unknown }>,
) => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input);
    const route = routes[pathname.replace("/api/auth", "")];
    return Response.json(route?.body ?? null, { status: route?.status ?? 404 });
  });
};

const requestedPaths = () =>
  fetchMock.mock.calls.map(
    ([input]) => new URL(input instanceof Request ? input.url : input).pathname,
  );

const notFresh = {
  status: 403,
  body: { code: "SESSION_NOT_FRESH", message: "Session is not fresh" },
};

const SessionsPage = Route.options.component ?? (() => null);

const renderSessions = () =>
  renderWithQuery(<SessionsPage />, {
    seedCache: [[sessionQueryOptions.queryKey, { session: current, user: { id: "user-1" } }]],
  });

describe("sessions page", () => {
  it("lists the sessions and offers to revoke only the others", async () => {
    serveAuth({ "/list-sessions": { status: 200, body: [current, other] } });
    renderSessions();

    await expect(screen.findByText("This device")).resolves.toBeInTheDocument();
    expect(screen.getAllByText("Unknown device")).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "Revoke" })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Revoke all others" })).toBeInTheDocument();
    expect(screen.queryByText("Sign in again to see your sessions")).not.toBeInTheDocument();
  });

  it("asks for a new sign-in when the session is too old to list the others", async () => {
    serveAuth({
      "/list-sessions": notFresh,
      "/sign-out": { status: 200, body: { success: true } },
    });
    renderSessions();

    await expect(
      screen.findByText("Sign in again to see your sessions"),
    ).resolves.toBeInTheDocument();
    expect(screen.queryByText("This device")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Sign in again" }));
    await waitFor(() => {
      expect(requestedPaths()).toContain("/api/auth/sign-out");
    });
  });

  it("still revokes the other sessions when the list is out of reach", async () => {
    serveAuth({
      "/list-sessions": notFresh,
      "/revoke-other-sessions": { status: 200, body: { status: true } },
    });
    const addToast = vi.spyOn(toastManager, "add");
    renderSessions();

    await userEvent.click(await screen.findByRole("button", { name: "Revoke all others" }));

    await waitFor(() => {
      expect(addToast).toHaveBeenCalledWith({
        title: "All other sessions revoked",
        variant: "success",
      });
    });
  });

  it.each([
    { status: true, toast: { title: "Session revoked", variant: "success" } },
    {
      status: false,
      toast: { title: "Revocation sent. It can take a minute to apply.", variant: "info" },
    },
  ])("reports a revocation answered with status $status", async ({ status, toast }) => {
    serveAuth({
      "/list-sessions": { status: 200, body: [current, other] },
      "/revoke-session": { status: 200, body: { status } },
    });
    const addToast = vi.spyOn(toastManager, "add");
    renderSessions();

    await userEvent.click(await screen.findByRole("button", { name: "Revoke" }));

    await waitFor(() => {
      expect(addToast.mock.calls).toStrictEqual([[toast]]);
    });
    // Both outcomes read the list again.
    await waitFor(() => {
      expect(requestedPaths().filter((path) => path.endsWith("/list-sessions"))).toHaveLength(2);
    });
  });
});
