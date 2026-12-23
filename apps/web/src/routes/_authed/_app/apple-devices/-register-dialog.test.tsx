import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { renderWithQuery } from "../../../../../tests/helpers/render-with-query";
import { RegisterDeviceDialog } from "./-register-dialog";

const MOBILE_UDID = "00008030-001c45663c90802e";
const MAC_UDID = "abcdef01-2345-6789-abcd-ef0123456789";

const openDialog = async () => {
  const user = userEvent.setup();
  renderWithQuery(<RegisterDeviceDialog orgId="org-1" />, {
    seedCache: [[["org", "org-1", "apple-teams"], { items: [] }]],
  });
  await user.click(screen.getByRole("button", { name: "Add device" }));
  const dialog = within(screen.getByRole("dialog"));
  return {
    user,
    udid: dialog.getByLabelText("UDID"),
    deviceClass: dialog.getByRole("combobox", { name: "Class" }),
  };
};

describe(RegisterDeviceDialog, () => {
  it("guesses the class from the UDID", async () => {
    const { user, udid, deviceClass } = await openDialog();
    await user.click(udid);
    await user.paste(MAC_UDID);
    expect(deviceClass).toHaveTextContent("Mac");
  });

  it("keeps the class the user picked when a UDID follows", async () => {
    const { user, udid, deviceClass } = await openDialog();
    await user.click(deviceClass);
    await user.click(await screen.findByRole("option", { name: "iPad" }));
    await user.click(udid);
    await user.paste(MOBILE_UDID);
    expect(udid).toHaveValue(MOBILE_UDID);
    expect(deviceClass).toHaveTextContent("iPad");
  });
});
