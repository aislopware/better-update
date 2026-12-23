import { act, screen } from "@testing-library/react";

import type { fetchInstallLink } from "@better-update/api-client/react";

import { renderWithQuery } from "../../../../../../tests/helpers/render-with-query";
import { InstallLinkDialog } from "./-install-link-dialog";

const { apiClientModule, fetchLink } = vi.hoisted(() => ({
  apiClientModule: "@better-update/api-client/react",
  fetchLink: vi.fn<typeof fetchInstallLink>(),
}));

vi.mock(apiClientModule, async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchInstallLink: fetchLink,
}));

const NOW = new Date("2026-03-01T12:00:00Z");

const ARTIFACT_URL = "https://updates.example.com/artifact/app.aab";
const INSTALL_URL = "https://updates.example.com/install/app.apk";

const build = {
  id: "build-1",
  projectId: "proj-1",
  platform: "android" as const,
  profile: "production",
  distribution: "direct" as const,
  runtimeVersion: "1.0.0",
  appVersion: "1.0.0",
  buildNumber: "42",
  bundleId: "com.example.app",
  gitRef: null,
  gitCommit: null,
  gitDirty: false,
  message: null,
  metadataJson: "{}",
  fingerprintHash: null,
  createdAt: "2026-03-01T11:00:00Z",
  artifact: null,
  installArtifact: null,
  channels: [],
};

const openDialog = async (installUrl: string | null) => {
  fetchLink.mockResolvedValue({
    token: "token",
    artifactUrl: ARTIFACT_URL,
    installUrl,
    expires: NOW.getTime() / 1000 + 3600,
  });
  renderWithQuery(<InstallLinkDialog build={build} open />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
};

describe(InstallLinkDialog, () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("counts down to the end of the link", async () => {
    await openDialog(INSTALL_URL);
    expect(screen.getByText("Expires in 60 min")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(15 * 60_000);
    });
    expect(screen.getByText("Expires in 45 min")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(45 * 60_000);
    });
    expect(screen.getByText("Expired")).toBeInTheDocument();
  });

  it("captions the QR code, the install link and the bundle link", async () => {
    await openDialog(INSTALL_URL);
    expect(screen.getByRole("img", { name: "QR code of the install link" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Install link" })).toHaveValue(INSTALL_URL);
    expect(screen.getByRole("textbox", { name: "Artifact URL" })).toHaveValue(ARTIFACT_URL);
    expect(screen.getByText("Artifact URL")).toBeInTheDocument();
  });

  it("calls a link that cannot install anything a download", async () => {
    await openDialog(null);
    expect(screen.getByRole("textbox", { name: "Download link" })).toHaveValue(ARTIFACT_URL);
    expect(screen.queryByRole("textbox", { name: "Artifact URL" })).not.toBeInTheDocument();
  });
});
