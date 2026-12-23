import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { renderWithQuery } from "../../../../../tests/helpers/render-with-query";
import { passkeysQueryOptions } from "../../../../queries/auth";
import { EnvVaultUnlockDialog } from "../environment-variables/-env-vault-unlock-dialog";
import { AddPasskeyDialog } from "./-passkey-dialogs";

const { authClientModule, hostModule, addPasskey } = vi.hoisted(() => ({
  authClientModule: "../../../../lib/auth-client",
  hostModule: "../../../../lib/env-vault/host",
  addPasskey: vi.fn<() => Promise<unknown>>(),
}));

vi.mock(authClientModule, async (importOriginal) => ({
  ...(await importOriginal<object>()),
  authClient: { passkey: { addPasskey } },
}));

vi.mock(hostModule, () => ({ VAULT_HOST: "vault.example.com", isVaultHost: () => true }));

describe("adding a passkey a day after signing in", () => {
  beforeEach(() => {
    addPasskey.mockResolvedValue({
      data: null,
      error: { code: "SESSION_NOT_FRESH", message: "Session is not fresh", status: 403 },
    });
  });

  it("offers to sign in again on the passkeys page", async () => {
    renderWithQuery(<AddPasskeyDialog invalidate={vi.fn<() => Promise<void>>()} />);
    await userEvent.click(screen.getByRole("button", { name: "Add passkey" }));
    await userEvent.type(await screen.findByLabelText("Name"), "Laptop");
    await userEvent.click(screen.getByRole("button", { name: "Add passkey" }));

    await expect(
      screen.findByRole("button", { name: "Sign in again" }),
    ).resolves.toBeInTheDocument();
  });

  it("offers to sign in again in the unlock dialog", async () => {
    renderWithQuery(
      <EnvVaultUnlockDialog orgId="org-1" onUnlocked={vi.fn<(vault: unknown) => void>()} />,
      { seedCache: [[passkeysQueryOptions.queryKey, []]] },
    );
    await userEvent.click(screen.getByRole("button", { name: "Unlock env vault" }));
    await userEvent.click(await screen.findByRole("button", { name: "Add a passkey" }));

    await expect(
      screen.findByRole("button", { name: "Sign in again" }),
    ).resolves.toBeInTheDocument();
  });
});
