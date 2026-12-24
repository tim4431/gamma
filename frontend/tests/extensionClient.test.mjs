import assert from "node:assert/strict";
import { test } from "node:test";
import "./fixtures/apiWindow.mjs";
import { commands } from "../../examples/gamma-extension/ui.js";

const { createClient } = await import("../src/extensions/client.js");

function client(overrides = {}) {
  const host = { context: () => ({ scope: "reader" }), ...overrides };
  return createClient({ id: "sample", actions: [{ id: "append" }] }, host);
}

test("a command run without an open view carries the version from before its first read", async (t) => {
  const { gamma } = client();
  let count = 8;
  let storageVersion = 1;
  t.mock.method(globalThis, "fetch", async (url, { method, body }) => {
    if (url.endsWith("/storage?name=count")) {
      const value = count;
      // The other device increments before this read reaches the command.
      count++;
      storageVersion++;
      await gamma.getState(); // a poll observing the change must not authorize a stale write
      return Response.json({ value });
    }
    if (method === "PATCH") {
      const { version, set } = JSON.parse(body);
      if (version !== storageVersion) return Response.json({ detail: "stale" }, { status: 409 });
      count = set.count;
      return Response.json({ version: ++storageVersion });
    }
    return Response.json({ revision: "same", storageVersion, settings: {} });
  });
  await assert.rejects(commands.increment(gamma), { status: 409 });
  assert.equal(count, 9);
});

test("a successful action survives a failed refresh and the next call reloads first", async (t) => {
  const instance = client();
  const attempts = [];
  let reads = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith("/actions/append")) {
      attempts.push(JSON.parse(init.body).revision);
      return Response.json({ result: attempts.length });
    }
    if (++reads === 2) return Response.json({ detail: "offline" }, { status: 503 });
    return Response.json({ revision: reads === 1 ? "before" : "after" });
  });
  assert.equal(await instance.gamma.backend.call("append"), 1);
  assert.match(instance.snapshot().error, /offline/);
  assert.equal(await instance.gamma.backend.call("append"), 2);
  assert.deepEqual(attempts, ["before", "after"]);
  assert.equal(instance.snapshot().error, "");
});

test("a revoked extension triggers a catalog refresh and a disposed client makes no further requests", async (t) => {
  let refreshes = 0;
  const instance = client({ reload: () => { refreshes++; } });
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ detail: "disabled" }, { status: 403 }));
  await assert.rejects(instance.gamma.storage.get("k"), { status: 403 });
  assert.equal(refreshes, 1);
  instance.dispose();
  await assert.rejects(instance.gamma.storage.get("k"), /no longer active/);
  assert.equal(fetch.mock.callCount(), 1);
});
