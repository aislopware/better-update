import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { EnvVar } from "@better-update/api";

import { mockFetch } from "../../../../../tests/helpers/mock-fetch";
import { renderWithQuery } from "../../../../../tests/helpers/render-with-query";
import { cacheEnvVaultKey, clearEnvVaultSession } from "../../../../lib/env-vault/cache";
import { EnvVarRowActions } from "./-env-var-row-actions";
import { EnvVarsView } from "./-env-vars-view";

const { hostModule } = vi.hoisted(() => ({ hostModule: "../../../../lib/env-vault/host" }));
vi.mock(hostModule, () => ({ VAULT_HOST: "vault.example.com", isVaultHost: () => true }));

const envVar = {
  id: "ev-1",
  organizationId: "org-1",
  projectId: null,
  scope: "global",
  environment: "production",
  key: "API_URL",
  visibility: "plaintext",
  currentRevisionId: "rev-1",
  revisionNumber: 1,
  revisionCount: 1,
  label: null,
  description: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
} satisfies EnvVar;

const openFromMenu = async (item: string) => {
  let items: EnvVar[] = [envVar];
  mockFetch({ "/api/env-vars": () => Response.json({ items }) });
  const user = userEvent.setup();
  const { queryClient } = renderWithQuery(
    <EnvVarsView
      mode={{ kind: "global", orgId: "org-1" }}
      search={{ query: "", scope: [], environments: [] }}
      onChangeSearch={vi.fn<() => void>()}
    />,
  );
  await user.click(await screen.findByRole("button", { name: "Actions for API_URL" }));
  await user.click(await screen.findByRole("menuitem", { name: item }));
  const refetchAs = async (next: EnvVar[]) => {
    items = next;
    await act(async () => {
      await queryClient.invalidateQueries();
    });
  };
  return { user, refetchAs };
};

describe(EnvVarRowActions, () => {
  beforeEach(() => {
    cacheEnvVaultKey("org-1", { vaultKey: new Uint8Array(32), envVaultVersion: 1 });
  });

  afterEach(() => {
    globalThis.sessionStorage.clear();
  });

  it("keeps an open dialog when its variable leaves the page", async () => {
    const { user, refetchAs } = await openFromMenu("Edit details");
    await user.type(await screen.findByLabelText(/^Label/u), "Draft");

    await refetchAs([{ ...envVar, id: "ev-2", key: "A_NEW_KEY" }]);
    await waitFor(() => {
      expect(screen.getByText("A_NEW_KEY")).toBeInTheDocument();
    });

    expect(screen.getByLabelText(/^Label/u)).toHaveValue("Draft");
  });

  it("takes an open dialog away when the vault locks", async () => {
    await openFromMenu("Delete");
    await expect(screen.findByRole("alertdialog")).resolves.toHaveTextContent("API_URL");

    act(() => {
      clearEnvVaultSession();
    });

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });
});
