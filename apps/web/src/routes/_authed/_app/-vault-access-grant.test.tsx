import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { makeMember } from "../../../../tests/helpers/fixtures";
import { VaultAccessGrant } from "./-vault-access-grant";

// Inject the unlocked-vault controller + stub the crypto/grant bindings so we can
// assert the grant wiring: the unlocked env-vault key is wrapped to the target's
// PUBLIC age recipient and submitted as an `account` env wrap. Module paths come
// from hoisted string vars so the partial factories use the loose vi.mock overload.
const {
  cryptoModule,
  encodingModule,
  apiModule,
  orgModule,
  vaultModule,
  unlockModule,
  state,
  fns,
} = vi.hoisted(() => {
  const hoistedState: {
    enabled: boolean;
    unlocked: { vaultKey: Uint8Array; envVaultVersion: number } | null;
    accountKeys: {
      items: {
        id: string;
        userId: string;
        agePublicKey: string;
        fingerprint: string;
        createdAt: string;
      }[];
    };
    wraps: { recipients: { recipientKind: string; recipientId: string }[] };
    members: { userId: string; user: { name: string; email: string } }[];
    failing: string[];
  } = {
    enabled: true,
    unlocked: { vaultKey: new Uint8Array([9, 9, 9]), envVaultVersion: 3 },
    accountKeys: { items: [] },
    wraps: { recipients: [] },
    members: [],
    failing: [],
  };
  return {
    cryptoModule: "@better-update/credentials-crypto",
    encodingModule: "@better-update/encoding",
    apiModule: "@better-update/api-client/react",
    orgModule: "../../../queries/org",
    vaultModule: "../../../lib/env-vault/use-env-vault",
    unlockModule: "./environment-variables/-env-vault-unlock-dialog",
    state: hoistedState,
    fns: {
      addEnvWrap: vi.fn<() => Promise<unknown>>(),
      wrapVaultKey: vi.fn<() => Promise<Uint8Array>>(),
      toBase64: vi.fn<() => string>(),
    },
  };
});

const answer = async <T,>(name: string, data: T): Promise<T> =>
  state.failing.includes(name) ? Promise.reject(new Error(`${name} is down`)) : data;

vi.mock(orgModule, () => ({
  membersQueryOptions: (orgId: string) => ({
    queryKey: ["org", orgId, "members"],
    queryFn: async () => answer("members", state.members),
  }),
}));
vi.mock(cryptoModule, () => ({ wrapVaultKey: fns.wrapVaultKey }));
vi.mock(encodingModule, () => ({ toBase64: fns.toBase64 }));
vi.mock(apiModule, () => ({
  addEnvWrap: fns.addEnvWrap,
  accountKeysQueryOptions: (orgId: string) => ({
    queryKey: ["org", orgId, "account-keys"],
    queryFn: async () => answer("accountKeys", state.accountKeys),
  }),
  envVaultWrapsQueryOptions: (orgId: string) => ({
    queryKey: ["org", orgId, "env-vault-wraps"],
    queryFn: async () => answer("wraps", state.wraps),
  }),
  accountKeysQueryKey: (orgId: string) => ["org", orgId, "account-keys"],
  envVaultWrapsQueryKey: (orgId: string) => ["org", orgId, "env-vault-wraps"],
}));
vi.mock(vaultModule, () => ({
  useEnvVault: () => ({
    enabled: state.enabled,
    unlocked: state.unlocked,
    onUnlocked: vi.fn<() => void>(),
    lock: vi.fn<() => void>(),
  }),
}));
vi.mock(unlockModule, () => ({
  EnvVaultUnlockDialog: () => <div>unlock-dialog</div>,
}));

const renderGrant = () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: Infinity } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <VaultAccessGrant orgId="org-1" />
    </QueryClientProvider>,
  );
};

const ADA = makeMember({
  userId: "u-ada",
  user: { id: "u-ada", name: "Ada Example", email: "ada@example.com" },
});

const accountKeyOf = (userId: string) => ({
  id: "ak-1",
  userId,
  agePublicKey: "age1target",
  fingerprint: "SHA256:fp",
  createdAt: "2026-06-01T00:00:00Z",
});

describe(VaultAccessGrant, () => {
  beforeEach(() => {
    state.enabled = true;
    state.unlocked = { vaultKey: new Uint8Array([9, 9, 9]), envVaultVersion: 3 };
    state.accountKeys = { items: [] };
    state.wraps = { recipients: [] };
    state.members = [ADA];
    state.failing = [];
    fns.addEnvWrap.mockReset();
    fns.wrapVaultKey.mockReset();
    fns.toBase64.mockReset();
    fns.addEnvWrap.mockResolvedValue({});
    fns.wrapVaultKey.mockResolvedValue(new Uint8Array([1, 2, 3]));
    fns.toBase64.mockReturnValue("wrapped-key-b64");
  });

  it("renders nothing off the vault origin", () => {
    state.enabled = false;
    renderGrant();
    expect(screen.queryByText("Env-vault access")).not.toBeInTheDocument();
  });

  it("prompts to unlock when the admin has not unlocked the env vault", () => {
    state.unlocked = null;
    renderGrant();
    expect(screen.getByText("unlock-dialog")).toBeInTheDocument();
    expect(screen.getByText(/The env vault is locked/)).toBeInTheDocument();
  });

  it("grants by wrapping the env key to the target's public recipient", async () => {
    state.accountKeys = { items: [accountKeyOf("u-ada")] };
    state.wraps = { recipients: [] };
    const user = userEvent.setup();
    renderGrant();

    await user.click(
      await screen.findByRole("button", { name: "Grant env access to Ada Example" }),
    );

    await waitFor(() => {
      expect(fns.wrapVaultKey).toHaveBeenCalledWith({
        vaultKey: state.unlocked?.vaultKey,
        recipient: "age1target",
      });
    });
    expect(fns.addEnvWrap).toHaveBeenCalledWith({
      envVaultVersion: 3,
      wrap: { recipientKind: "account", recipientId: "ak-1", wrappedKey: "wrapped-key-b64" },
    });
  });

  it("names the member behind each key", async () => {
    state.accountKeys = { items: [accountKeyOf("u-ada")] };
    renderGrant();

    await expect(screen.findByText("Ada Example")).resolves.toBeInTheDocument();
    expect(screen.getByText("ada@example.com")).toBeInTheDocument();
    expect(screen.getByTitle("SHA256:fp")).toBeInTheDocument();
  });

  it("says so when a key belongs to nobody in the member list", async () => {
    state.accountKeys = { items: [accountKeyOf("u-gone")] };
    renderGrant();

    await expect(screen.findByText("Unknown member")).resolves.toBeInTheDocument();
  });

  it.each(["accountKeys", "wraps", "members"])(
    "makes no claim about access while the %s request fails",
    async (name) => {
      state.accountKeys = { items: [accountKeyOf("u-ada")] };
      state.failing = [name];
      const user = userEvent.setup();
      renderGrant();

      const retry = await screen.findByRole("button", { name: "Try again" });
      expect(screen.queryByText(/already has env-vault access/)).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Grant env access/ })).not.toBeInTheDocument();

      state.failing = [];
      await user.click(retry);

      await expect(
        screen.findByRole("button", { name: "Grant env access to Ada Example" }),
      ).resolves.toBeInTheDocument();
    },
  );

  it("hides an account key that already holds an env wrap", async () => {
    state.accountKeys = { items: [accountKeyOf("u-ada")] };
    state.wraps = { recipients: [{ recipientKind: "account", recipientId: "ak-1" }] };
    renderGrant();

    await waitFor(() => {
      expect(
        screen.getByText(/Every enrolled member already has env-vault access/),
      ).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: /Grant env access/ })).not.toBeInTheDocument();
  });
});
