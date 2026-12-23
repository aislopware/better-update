import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { mockFetch } from "../../../../../tests/helpers/mock-fetch";
import { renderWithQuery } from "../../../../../tests/helpers/render-with-query";
import { InviteDeviceDialog } from "./-invite-dialog";

const CREATED_AT = "2026-01-01T00:00:00Z";

describe(InviteDeviceDialog, () => {
  it("says what its QR code is", async () => {
    mockFetch({
      "POST /api/devices/registration-requests": () =>
        Response.json(
          {
            id: "request-1",
            organizationId: "org-1",
            deviceNameHint: null,
            deviceClassHint: null,
            appleTeamId: null,
            url: "https://updates.example.com/register-device/token",
            expiresAt: CREATED_AT,
            createdAt: CREATED_AT,
            consumedAt: null,
            consumedDeviceId: null,
          },
          { status: 201 },
        ),
    });
    const user = userEvent.setup();
    renderWithQuery(<InviteDeviceDialog orgId="org-1" />, {
      seedCache: [[["org", "org-1", "apple-teams"], { items: [] }]],
    });

    await user.click(screen.getByRole("button", { name: "Invite link" }));
    await user.click(await screen.findByRole("button", { name: "Generate link" }));

    await expect(
      screen.findByRole("img", { name: "QR code of the invite link" }),
    ).resolves.toBeInTheDocument();
  });
});
