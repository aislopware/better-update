import { render, screen } from "@testing-library/react";

import { AppearanceRadioGroup } from "./appearance-radio";

describe(AppearanceRadioGroup, () => {
  it("names the group and lays out only the options", () => {
    render(
      <AppearanceRadioGroup
        label="Theme"
        name="theme"
        value="light"
        onValueChange={() => {}}
        options={[
          { value: "light", label: "Light", preview: null },
          { value: "dark", label: "Dark", preview: null },
        ]}
      />,
    );

    const group = screen.getByRole("radiogroup", { name: "Theme" });
    expect(screen.getAllByRole("radio")).toHaveLength(2);
    // The grid classes select on this marker, so it has to sit on a direct child.
    expect(group.querySelector(":scope > [data-kumo-part=items]")).toContainElement(
      screen.getByRole("radio", { name: "Dark" }),
    );
  });
});
