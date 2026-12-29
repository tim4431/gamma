import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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

const entries = { js: "ui.js", ts: "view.ts", react: "view.tsx", python: "server.py" };
const cli = fileURLToPath(new URL("../create.mjs", import.meta.url));
const create = (folder, ...args) => spawnSync(process.execPath, [cli, folder, ...args], { encoding: "utf8" });

function temporary(t) {
  const root = mkdtempSync(join(tmpdir(), "gamma-starters-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("all four local starters include a matching entry and never overwrite work", (t) => {
  const root = temporary(t);
  for (const [kind, file] of Object.entries(entries)) {
    const folder = join(root, kind);
    const run = () => create(folder, "--template", kind);
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    const meta = JSON.parse(readFileSync(join(folder, "gamma.json")));
    assert.equal(meta.id, "local." + kind);
    assert.ok(readFileSync(join(folder, file)).length);
    assert.equal(existsSync(join(folder, ".github")), false);
    assert.equal(run().status, 1);
  }
});

test("each repository starter documents its data, ships the directory check and leaves the license to its author", (t) => {
  const root = temporary(t);
  const workflow = ".github/workflows/check.yml";
  const expected = readFileSync(new URL("../../../examples/gamma-extension/" + workflow, import.meta.url), "utf8");
  for (const [kind, file] of Object.entries(entries)) {
    const folder = join(root, kind);
    const result = create(folder, "--template", kind, "--repository", "3D-Lab/Reading_Notes");
    assert.equal(result.status, 0, result.stderr);
    const read = (name) => readFileSync(join(folder, name), "utf8");
    const meta = JSON.parse(read("gamma.json"));
    assert.equal(meta.id, "github.3d-lab.reading-notes");
    assert.ok(read(file).length);
    assert.ok(meta.description.trim());
    const readme = read("README.md");
    assert.ok(readme.includes(meta.description) && readme.includes(meta.id));
    assert.match(readme, kind === "python" ? /Gamma server for counting/ : /stays in the browser/);
    assert.match(readme, kind === "ts" || kind === "react" ? /npm run build/ : /No build step/);
    assert.equal(read(workflow), expected);
    assert.match(read(".gitignore"), /__pycache__/);
    assert.match(read(".gitignore"), /node_modules/);
    assert.equal(existsSync(join(folder, "LICENSE")), false);
    assert.match(result.stdout, /LICENSE/);
    assert.match(result.stdout, /--repository 3D-Lab\/Reading_Notes --ref v0\.1\.0/);
  }
});

test("repository validation accepts an explicit owner id and rejects mistakes before writing", (t) => {
  const folder = join(temporary(t), "new project");
  for (const [repo, id] of [
    ["", "acme.notes"], ["acme", "acme.notes"], ["acme/../repo", "acme.notes"],
    ["acme/notes", "other.notes"], ["acme/notes", "acme-tools.notes"], ["acme/notes", "acme.notes.json"],
    ["3d/notes", "other.notes"], ["acme/notes", "acme..notes"],
  ]) {
    const result = create(folder, "--repository", repo, "--id", id);
    assert.equal(result.status, 1);
    assert.equal(existsSync(folder), false);
  }
  const result = create(folder, "--repository", "Acme/Notes.git", "--id", "acme.bookmarks");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(readFileSync(join(folder, "gamma.json"))).id, "acme.bookmarks");
  assert.match(result.stdout, /--repository Acme\/Notes /);
});
