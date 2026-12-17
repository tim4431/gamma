// node --test tests/pageScale.test.mjs (from frontend/)
import assert from "node:assert/strict";
import { test } from "node:test";
import { createPageScale } from "../src/pdf/pageScale.js";

test("the raster hears each new scale at once, only while subscribed", () => {
  const zoom = createPageScale(1);
  const a = [], b = [];
  const offA = zoom.subscribe(() => a.push(zoom.get()));
  zoom.subscribe(() => b.push(zoom.get()));
  assert.equal(zoom.get(), 1);
  zoom.set(1);
  zoom.set(1.25);
  assert.deepEqual(a, [1.25]);
  zoom.set(1.25);
  offA();
  zoom.set(1.5);
  assert.deepEqual(a, [1.25]);
  assert.deepEqual(b, [1.25, 1.5]);
});
