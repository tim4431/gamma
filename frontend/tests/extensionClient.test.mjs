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

test("a failed action shows what it had saved, and its error reaches the caller", async (t) => {
  const instance = client();
  let storageVersion = 1;
  t.mock.method(globalThis, "fetch", async (url) => {
    if (!url.endsWith("/actions/append")) return Response.json({ revision: "same", storageVersion });
    storageVersion++;
    return Response.json({ detail: "This extension may not use your AI." }, { status: 400 });
  });
  await assert.rejects(instance.gamma.backend.call("append"), { status: 400 });
  assert.equal(instance.snapshot().state.storageVersion, 2);
  assert.equal(instance.snapshot().pending, false);
});

// A package that declares AI, on a server that stores the answers.
function asking(t, grants = {}) {
  const stored = { revision: "one", grants, saves: [] };
  t.mock.method(globalThis, "fetch", async () => Response.json({
    revision: stored.revision, storageVersion: 1, permissions: { ai: stored.grants.ai === true } }));
  const instance = createClient({ id: "sample", actions: [], permissions: { ai: "Sums up." } }, {
    context: () => ({ scope: "reader" }),
    save: async ({ revision }, changes) => {
      assert.equal(revision, stored.revision, "written on the revision just read");
      stored.saves.push(changes);
      stored.revision += "+";
      Object.assign(stored.grants, changes.grants);
    },
  });
  // The question opens once the state is read.
  const question = () => new Promise((resolve) => {
    const look = () => instance.snapshot().question && resolve(instance.snapshot().question);
    instance.subscribe(look);
    look();
  });
  return { instance, stored, question, request: () => instance.gamma.permissions.request("ai") };
}

test("a package's settings call cannot carry a permission along", async (t) => {
  const { instance, stored } = asking(t);
  await instance.gamma.configure({ settings: { topic: "optics" }, grants: { ai: true }, aiModel: "dear", enabled: false, build: "x" });
  assert.deepEqual(JSON.parse(JSON.stringify(stored.saves)), [{ settings: { topic: "optics" }, enabled: true }]);
});

test("a permission is asked for once, stored before the package hears it, and not asked again", async (t) => {
  const { instance, stored, question, request } = asking(t);
  await assert.rejects(instance.gamma.permissions.request("files"), /does not declare/);
  const both = [request(), request()];
  assert.equal((await question()).name, "ai");
  await instance.answer(true, undefined);
  assert.deepEqual(await Promise.all(both), [true, true]);
  assert.deepEqual(stored.saves, [{ enabled: true, grants: { ai: true } }]);
  assert.equal(instance.snapshot().state.permissions.ai, true, "the view sees it with the answer");
  assert.equal(await request(), true);
  assert.equal(instance.snapshot().question, null);
});

test("no is an answer that is stored once, and closing the question is none", async (t) => {
  const { instance, stored, question, request } = asking(t);
  let answered = request();
  await question();
  instance.dismiss();
  assert.equal(await answered, false);
  assert.deepEqual(stored.saves, []);
  answered = request();
  await question();
  await instance.answer(false, undefined);
  assert.equal(await answered, false);
  answered = request();
  await question();
  await instance.answer(false, false);
  assert.equal(await answered, false);
  assert.deepEqual(stored.saves, [{ enabled: true, grants: { ai: false } }], "a running action is not stopped for a second no");
  // Allowed in another window while the question was open here.
  answered = request();
  await question();
  stored.grants.ai = true;
  await instance.answer(false, false);
  assert.equal(await answered, false);
  assert.equal(stored.grants.ai, false);
});

test("a refused answer keeps the question open, and an extension that goes away ends it", async (t) => {
  const { instance, stored, question, request } = asking(t);
  const answered = request();
  await question();
  stored.revision = "changed elsewhere";
  await assert.rejects(instance.answer(true, undefined));
  assert.equal(instance.snapshot().question.name, "ai");
  await instance.answer(true, undefined); // the failure read the state again
  assert.equal(await answered, true);
  stored.grants.ai = false;
  const late = request();
  await question();
  instance.dispose();
  assert.equal(await late, false);
});
