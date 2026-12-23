import "@testing-library/jest-dom/vitest";

import { configure } from "@testing-library/react";

// The default of 1 s is too short for the first render of a file on a busy CI
// machine. Still below the test timeout, so a miss prints what was on the page.
configure({ asyncUtilTimeout: 4000 });

// jsdom ships neither ResizeObserver nor scrollIntoView; cmdk (Command) and
// the base-ui positioners need both to mount. No-op stubs are enough — no
// test asserts on layout. The stub must be a real constructible class:
// floating-ui does `new ResizeObserver(...)`.
class ResizeObserverStub {
  public readonly observe: () => void;
  public readonly unobserve: () => void;
  public readonly disconnect: () => void;
  public constructor() {
    this.observe = () => {};
    this.unobserve = () => {};
    this.disconnect = () => {};
  }
}
globalThis.ResizeObserver = ResizeObserverStub;
Element.prototype.scrollIntoView = () => {};
