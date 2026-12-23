import { act, screen } from "@testing-library/react";

import { renderWithQuery } from "../../tests/helpers/render-with-query";
import { useApiMutation } from "./use-api-mutation";

const Buttons = ({ send }: { send: (target: string) => Promise<unknown> }) => {
  const mutation = useApiMutation({ mutationFn: send });
  return ["first", "second"].map((target) => (
    <button
      key={target}
      type="button"
      onClick={() => {
        mutation.mutate(target);
      }}
    >
      {target}
    </button>
  ));
};

/** Clicks within one frame: React renders nothing in between. */
const clickInOneFrame = async (...names: readonly string[]) => {
  await act(async () => {
    names.forEach((name) => {
      screen.getByRole("button", { name }).click();
    });
  });
};

describe(useApiMutation, () => {
  it("sends one request for a double click", async () => {
    const send = vi.fn<(target: string) => Promise<unknown>>(async () => new Promise(() => {}));
    renderWithQuery(<Buttons send={send} />);

    await clickInOneFrame("first", "first");

    expect(send.mock.calls.map(([target]) => target)).toStrictEqual(["first"]);
  });

  it("keeps a request for another target apart", async () => {
    const send = vi.fn<(target: string) => Promise<unknown>>(async () => new Promise(() => {}));
    renderWithQuery(<Buttons send={send} />);

    await clickInOneFrame("first", "second");

    expect(send.mock.calls.map(([target]) => target)).toStrictEqual(["first", "second"]);
  });

  it("sends again once the request before it has succeeded or failed", async () => {
    const send = vi
      .fn<(target: string) => Promise<unknown>>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValueOnce(undefined);
    renderWithQuery(<Buttons send={send} />);

    await clickInOneFrame("first");
    await clickInOneFrame("first");
    await clickInOneFrame("first");

    expect(send).toHaveBeenCalledTimes(3);
  });
});
