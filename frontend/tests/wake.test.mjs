// Coming back to the window (shared/lib/wake.js): the focus and the page
// shown again that bring a tab back are one wake, and a hidden page wakes
// nothing.
import assert from "node:assert/strict";
import { mock, test } from "node:test";

globalThis.window = new EventTarget();
globalThis.document = Object.assign(new EventTarget(), { visibilityState: "visible" });
const { onWake, WAKE_PAIR_MS } = await import("../src/shared/lib/wake.js");

const focus = () => window.dispatchEvent(new Event("focus"));
const visibility = (state) => {
  document.visibilityState = state;
  document.dispatchEvent(new Event("visibilitychange"));
};

test("the page shown and the focus that follow it are one wake; the next wake reads again", () => {
  mock.timers.enable({ apis: ["Date"], now: 100000 });
  try {
    let reads = 0;
    const stop = onWake(() => { reads += 1; });
    visibility("hidden");
    assert.equal(reads, 0, "going away is no wake");
    mock.timers.tick(30000);
    visibility("visible");
    mock.timers.tick(5);
    focus();
    assert.equal(reads, 1, "a tab brought back reads once");
    mock.timers.tick(WAKE_PAIR_MS);
    focus();
    assert.equal(reads, 2, "an alt-tab back, a focus alone, reads");
    document.visibilityState = "hidden";
    mock.timers.tick(WAKE_PAIR_MS);
    focus();
    assert.equal(reads, 2, "nothing while the page is hidden");
    document.visibilityState = "visible";
    stop();
    mock.timers.tick(WAKE_PAIR_MS);
    focus();
    assert.equal(reads, 2, "stopped");
  } finally {
    mock.timers.reset();
  }
});
