import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { BranchItem } from "@better-update/api-client/react";

import { makeBranch } from "../../../../../../tests/helpers/fixtures";
import { mockFetch } from "../../../../../../tests/helpers/mock-fetch";
import { renderRoute } from "../../../../../../tests/helpers/render-route";
import { Route as BranchesRoute } from "./branches/index";

const page = (items: readonly BranchItem[]) =>
  Response.json({ items, total: items.length, page: 1, limit: 25 });

const renderBranches = (answer: (request: Request) => Response, search = "") => {
  mockFetch({ "/api/branches": answer });
  return renderRoute(BranchesRoute, {
    path: "/projects/$projectSlug/branches",
    url: `/projects/demo/branches${search}`,
    context: { project: { id: "proj-1", slug: "demo" } },
  });
};

const rowOf = async (name: string) => screen.findByRole("row", { name: new RegExp(name, "u") });

describe("branches page", () => {
  it("names the channels that serve a branch, and says when none does", async () => {
    renderBranches(() =>
      page([
        makeBranch({ id: "b1", name: "main", channelNames: ["production", "beta"] }),
        makeBranch({ id: "b2", name: "feature" }),
      ]),
    );

    const main = within(await rowOf("main"));
    expect(main.getByText("Served by production, beta")).toBeInTheDocument();
    const feature = within(await rowOf("feature"));
    expect(feature.getByText("No channel points here")).toBeInTheDocument();
  });

  it("marks the built-in branch, and tells a published one from one never used", async () => {
    renderBranches(() =>
      page([
        makeBranch({
          id: "b1",
          name: "main",
          isBuiltin: true,
          updateCount: 4,
          latestUpdateAt: new Date().toISOString(),
        }),
        makeBranch({ id: "b2", name: "feature" }),
      ]),
    );

    const main = within(await rowOf("main"));
    expect(main.getByText("Built-in")).toBeInTheDocument();
    expect(main.queryByText("Never")).not.toBeInTheDocument();
    const feature = within(await rowOf("feature"));
    expect(feature.getByText("Never")).toBeInTheDocument();
    expect(feature.queryByText("Built-in")).not.toBeInTheDocument();
  });

  it("invites a first branch when the project has none", async () => {
    renderBranches(() => page([]));

    await expect(screen.findByText("No branches yet")).resolves.toBeInTheDocument();
    expect(
      screen.getByText("Create your first branch to start managing deployments."),
    ).toBeInTheDocument();
  });

  it("says that the search matches nothing, and clears it", async () => {
    renderBranches(
      (request) =>
        page(new URL(request.url).searchParams.has("query") ? [] : [makeBranch({ name: "main" })]),
      "?query=missing",
    );
    const user = userEvent.setup();

    await expect(screen.findByText("No branches match your filters.")).resolves.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));

    await expect(screen.findByText("main")).resolves.toBeInTheDocument();
  });

  it("reports a failed request, and tries again", async () => {
    const respond = vi
      .fn<() => Response>()
      .mockReturnValueOnce(new Response("down", { status: 503 }))
      .mockImplementation(() => page([makeBranch({ name: "main" })]));
    renderBranches(respond);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Try again" }));

    await expect(screen.findByText("main")).resolves.toBeInTheDocument();
  });

  it.each(["Rename branch", "Delete branch"])(
    "keeps the %s dialog open when its row moves to the next page",
    async (item) => {
      let items = [makeBranch({ id: "b1", name: "older" })];
      const { queryClient } = renderBranches(() => page(items));
      const user = userEvent.setup();
      await user.click(await screen.findByRole("button", { name: "Actions for older" }));
      await user.click(await screen.findByRole("menuitem", { name: item }));
      await user.type(await screen.findByRole("textbox"), "-draft");
      const typed = screen.getByRole<HTMLInputElement>("textbox").value;

      items = [makeBranch({ id: "b2", name: "newer" })];
      await act(async () => {
        await queryClient.invalidateQueries();
      });
      await waitFor(() => {
        expect(screen.getByText("newer")).toBeInTheDocument();
      });

      expect(screen.getByRole("textbox")).toHaveValue(typed);
    },
  );
});
