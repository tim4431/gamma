import assert from "node:assert/strict";
import { test } from "node:test";
import { canPickFolder, canFilterExtensions } from "../src/shared/lib/pickFiles.js";

test("relative paths and unknown extension filters are independent", () => {
  const input = { webkitdirectory: false };
  const tablet = { userAgent: "Macintosh", maxTouchPoints: 5 };
  assert.equal(canPickFolder(null, {}, input), true);
  assert.equal(canPickFolder(null, {}, {}), false);
  assert.equal(canPickFolder(null, tablet, input), false);
  assert.equal(canPickFolder({ platform: "android" }, {}, input), false);
  const host = { pickFolder: true, filterExtensions: false };
  assert.equal(canPickFolder(host, tablet, input), true);
  assert.equal(canFilterExtensions(host, tablet), false);
  assert.equal(canFilterExtensions({ pickFolder: false, filterExtensions: true }, tablet), true);
});
