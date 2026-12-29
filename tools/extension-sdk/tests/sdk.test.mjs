import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { mockGamma } from "../testing.mjs";
import { commands } from "../../../examples/gamma-extension/ui.js";

test("a command can cancel, try again and open its view through a notification", async () => {
  const gamma = mockGamma({ commands, answers: [null, "Title"], actions: { count: ({ title }) => assert.equal(title, "Title") } });
  await gamma.commands.execute("record");
  assert.equal(gamma.messages.size, 0);
  await gamma.commands.execute("record");
  const [message] = gamma.messages.values();
  assert.equal(message.level, "success");
  message.action.run();
  message.action.run();
  assert.equal(gamma.calls.filter((c) => c.method === "views.open").length, 1);
  assert.equal(gamma.calls.at(-1).args[0], "summary");
});

test("a stale write conflicts, reads are copies, and the event cleanup stops later deliveries", async () => {
  const gamma = mockGamma();
  const before = await gamma.getState();
  await gamma.storage.set("k", { n: 1 }, before);
  (await gamma.storage.get("k")).n = 2;
  assert.deepEqual(await gamma.storage.get("k"), { n: 1 });
  await assert.rejects(gamma.storage.set("k", 3, before), { status: 409, data: { kind: "storage" } });
  await gamma.configure({ zone: "UTC" }, before);
  await assert.rejects(gamma.configure({}, before), { status: 409, data: { kind: "settings" } });
  const ids = [];
  const stop = gamma.events.on("page.opened", ({ id }) => ids.push(id));
  await gamma.emit("page.opened", { id: "first" });
  stop();
  await gamma.emit("page.opened", { id: "late" });
  assert.deepEqual(ids, ["first"]);
  await assert.rejects(gamma.ui.confirm("Proceed?"), /No mock answer/);
  await assert.rejects(gamma.backend.call("missing"), /No mock action/);
});

test("all four starters include a matching entry and never overwrite work", () => {
  const root = mkdtempSync(join(tmpdir(), "gamma-starters-"));
  const cli = fileURLToPath(new URL("../create.mjs", import.meta.url));
  for (const [kind, file] of Object.entries({ js: "ui.js", ts: "view.ts", react: "view.tsx", python: "server.py" })) {
    const folder = join(root, kind);
    const run = () => spawnSync(process.execPath, [cli, folder, "--template", kind], { encoding: "utf8" });
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    const meta = JSON.parse(readFileSync(join(folder, "gamma.json")));
    assert.equal(meta.id, "local." + kind);
    assert.ok(readFileSync(join(folder, file)).length);
    assert.equal(run().status, 1);
  }
});
