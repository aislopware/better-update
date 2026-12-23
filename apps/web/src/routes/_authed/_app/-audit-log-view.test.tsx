import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

import { mockFetch } from "../../../../tests/helpers/mock-fetch";
import { renderWithQuery } from "../../../../tests/helpers/render-with-query";
import { actionLabel } from "./-audit-log-labels";
import { AuditLogView, auditLogSearchSchema } from "./-audit-log-view";

import type { AuditLogSearch } from "./-audit-log-view";

const entry = {
  id: "log-1",
  organizationId: "org-1",
  actorId: "user-1",
  actorEmail: "ada@example.com",
  action: "project.create",
  resourceType: "project",
  resourceId: "proj-1",
  metadata: null,
  source: "session",
  createdAt: "2026-01-01T00:00:00.000Z",
};

const page = (items: readonly unknown[], nextCursor: string | null = null) =>
  Response.json({ items, nextCursor });

const renderView = (initial: Partial<AuditLogSearch> = {}) => {
  const Harness = () => {
    const [search, setSearch] = useState<AuditLogSearch>({ resourceType: [], ...initial });
    return (
      <AuditLogView
        orgId="org-1"
        scopeLabel="your organization"
        search={search}
        onChangeSearch={setSearch}
      />
    );
  };
  renderWithQuery(<Harness />);
};

const isFilteredRequest = (request: Request) =>
  new URL(request.url).searchParams.has("resourceType");

describe(AuditLogView, () => {
  it("keeps the filter open and the rows on screen while a filter loads", async () => {
    mockFetch({
      "/api/audit-logs": async (request) =>
        isFilteredRequest(request) ? new Promise<Response>(() => {}) : page([entry], "next"),
    });
    const user = userEvent.setup();
    renderView();
    await screen.findByText("ada@example.com");

    await user.click(screen.getByRole("button", { name: "Resource" }));
    await user.click(await screen.findByRole("option", { name: "Project" }));

    // A second value can be picked in the same visit.
    expect(screen.getByRole("option", { name: "Branch" })).toBeVisible();
    expect(screen.getByText("ada@example.com")).toBeVisible();
    expect(screen.getByText("First 1 event")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Load more", hidden: true })).toBeDisabled();
  });

  it("says that the filters match nothing, and clears them", async () => {
    mockFetch({
      "/api/audit-logs": (request) => page(isFilteredRequest(request) ? [] : [entry]),
    });
    const user = userEvent.setup();
    renderView({ resourceType: ["branch"] });

    await expect(screen.findByText("No events match your filters.")).resolves.toBeInTheDocument();
    expect(screen.queryByText("No activity yet")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Clear filters" }));

    await expect(screen.findByText("ada@example.com")).resolves.toBeInTheDocument();
  });

  it("does not call the log empty while cleared filters are loading", async () => {
    mockFetch({
      "/api/audit-logs": async (request) =>
        isFilteredRequest(request) ? page([]) : new Promise<Response>(() => {}),
    });
    const user = userEvent.setup();
    renderView({ resourceType: ["branch"] });

    await user.click(await screen.findByRole("button", { name: "Clear filters" }));

    await waitFor(() => {
      expect(screen.queryByText("No events match your filters.")).not.toBeInTheDocument();
    });
    expect(screen.queryByText("No activity yet")).not.toBeInTheDocument();
  });

  it("calls an unfiltered empty log empty", async () => {
    mockFetch({ "/api/audit-logs": () => page([]) });
    renderView();

    await expect(screen.findByText("No activity yet")).resolves.toBeInTheDocument();
  });

  it("says that more events could not be loaded, and tries again", async () => {
    let answer: () => Response | Promise<Response> = () => new Response("down", { status: 503 });
    mockFetch({
      "/api/audit-logs": async (request) =>
        new URL(request.url).searchParams.has("cursor") ? answer() : page([entry], "next"),
    });
    const user = userEvent.setup();
    renderView();

    await user.click(await screen.findByRole("button", { name: "Load more" }));
    await expect(screen.findByRole("alert")).resolves.toHaveTextContent(
      "Could not load more events.",
    );
    expect(screen.getByText("ada@example.com")).toBeInTheDocument();

    const { promise, resolve } = Promise.withResolvers<Response>();
    answer = async () => promise;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => {
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    resolve(page([{ ...entry, id: "log-2", actorEmail: "grace@example.com" }]));
    await expect(screen.findByText("grace@example.com")).resolves.toBeInTheDocument();
    expect(screen.getByText("2 events")).toBeInTheDocument();
  });

  it("reports a failed filter under the toolbar that can undo it", async () => {
    mockFetch({
      "/api/audit-logs": (request) =>
        isFilteredRequest(request) ? new Response("down", { status: 503 }) : page([entry]),
    });
    const user = userEvent.setup();
    renderView({ resourceType: ["branch"] });

    await expect(screen.findByRole("button", { name: "Try again" })).resolves.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Reset" }));

    await expect(screen.findByText("ada@example.com")).resolves.toBeInTheDocument();
  });
});

describe(actionLabel, () => {
  it("keeps an abbreviation in capitals", () => {
    expect(actionLabel("cli.login")).toBe("CLI login");
  });
});

describe("audit log search params", () => {
  it("keeps the instants the date picker writes", () => {
    const from = "2026-01-01T00:00:00.000Z";
    const to = "2026-01-31T23:59:59.999Z";
    expect(auditLogSearchSchema.parse({ from, to })).toMatchObject({ from, to });
  });

  it("drops a malformed date from a damaged link", () => {
    const search = auditLogSearchSchema.parse({ from: "foo", to: "2026-02-30T00:00:00.000Z" });
    expect(search.from).toBeUndefined();
    expect(search.to).toBeUndefined();
  });
});
