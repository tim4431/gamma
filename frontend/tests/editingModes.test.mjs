// The account's Editing / Reviewing per editing surface (editor/
// editingModes.js): read from its own pref, switched at once and put back
// when the write fails, a read never undoing a switch, the notes' and the
// file's apart, and a choice in a switcher landing on its surface alone.
import assert from "node:assert/strict";
import { test } from "node:test";
import { editingModes, surfaceOfKey } from "../src/editor/editingModes.js";
import { pageReading } from "../src/editor/pageReading.js";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const mode = (surface = "notes") => editingModes.reviewing(surface);
// A server answering at once from `stored` (pref key → value), failing a
// write while `fail()` says so; the requests asked, as [path, body].
function server(stored = {}, fail = () => false) {
  const asked = [];
  editingModes.setRequest(async (path, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    asked.push([path, body]);
    const key = path.replace("/prefs/", "");
    if (init?.method === "PUT") {
      if (fail()) throw new Error("The server is away.");
      stored[key] = body.value;
      return { key };
    }
    return { key, value: stored[key] ?? null };
  });
  return asked;
}

test("each surface's mode is read from its own pref and switched at once; a failed switch is put back", async () => {
  let failing = false;
  const stored = {};
  const asked = server(stored, () => failing);
  await editingModes.load();
  assert.deepEqual([mode("notes"), mode("file")], [false, false], "none stored: Editing");
  const switching = editingModes.setReviewing("file", true);
  assert.equal(mode("file"), true, "shown before the server answers");
  await switching;
  assert.deepEqual([asked.at(-1), stored], [["/prefs/file-review", { value: true }], { "file-review": true }]);
  assert.equal(mode("notes"), false, "the notes go on as they were");
  await editingModes.load("notes");
  assert.deepEqual([mode("notes"), mode("file")], [false, true]);
  failing = true;
  await assert.rejects(editingModes.setReviewing("file", false), /The server is away/);
  assert.equal(mode("file"), true, "the write failed: as it was");
  failing = false;
  await editingModes.setReviewing("file", false);
});

test("a read of a surface sent while its switch is being written never undoes it, and a failed switch is still put back", async () => {
  // The server answers each request when the test lets it, in any order.
  const waiting = [];
  editingModes.setRequest((path, init) => new Promise((resolve, reject) => waiting.push({ put: init?.method === "PUT", resolve, reject })));
  const answer = (i, value) => waiting[i].resolve(waiting[i].put ? { key: "ai-review" } : { key: "ai-review", value });
  assert.equal(mode(), false);
  const switching = editingModes.setReviewing("notes", true);
  const reading = editingModes.load("notes"); // the menu opening while the write is on its way
  answer(1, false); // the server read the pref before it wrote it
  await flush();
  assert.equal(mode(), true, "the read answered while the write was on its way is left");
  answer(0);
  await Promise.all([switching, reading]);
  // a read sent before the switch, answered after the write: left as well
  const before = editingModes.load("notes");
  const back = editingModes.setReviewing("notes", false);
  answer(3);
  await back;
  answer(2, true);
  await before;
  assert.equal(mode(), false, "the read sent before the switch was overtaken by it");
  // a failed write puts the mode back, though a read was sent meanwhile
  const failing = editingModes.setReviewing("notes", true);
  const meanwhile = editingModes.load("notes");
  waiting[4].reject(new Error("The server is away."));
  await assert.rejects(failing, /The server is away/);
  assert.equal(mode(), false, "put back as it was");
  answer(5, false);
  await meanwhile;
  // once nothing is being written, a read stands
  const later = editingModes.load("notes");
  answer(6, true);
  await later;
  assert.equal(mode(), true, "a read with no write about stands");
  const reset = editingModes.setReviewing("notes", false);
  answer(7);
  await reset;
});

test("a choice lands what is written on its surface first, then sets Reading or the mode, a Reading lifted last", async () => {
  const stored = {};
  server(stored);
  const steps = [];
  pageReading.setRequest(async (path, init) => {
    const body = JSON.parse(init.body);
    steps.push(["reading", body.surface, body.on]);
    return { page_id: "p", on: body.on };
  });
  editingModes.setRequest(async (path, init) => {
    const key = path.replace("/prefs/", "");
    if (init?.method === "PUT") { stored[key] = JSON.parse(init.body).value; steps.push(["mode", key, stored[key]]); return { key }; }
    return { key, value: stored[key] ?? null };
  });
  const flush = async (pageId, surface, value) => { steps.push(["flush", surface, value]); };
  await editingModes.choose("p", "file", "reading", flush);
  assert.deepEqual(steps, [["flush", "file", "reading"], ["reading", "file", true]]);
  assert.deepEqual([pageReading.reading("p", "file"), pageReading.reading("p", "notes")], [true, false]);
  steps.length = 0;
  await editingModes.choose("p", "notes", "reviewing", flush);
  assert.deepEqual(steps, [["flush", "notes", "reviewing"], ["mode", "ai-review", true]], "the file's Reading stays");
  steps.length = 0;
  await editingModes.choose("p", "file", "reviewing", flush);
  assert.deepEqual(steps, [["flush", "file", "reviewing"], ["mode", "file-review", true], ["reading", "file", false]],
    "the mode is set before the Reading is lifted");
  // a flush that could not land changes nothing
  await assert.rejects(editingModes.choose("p", "file", "editing", async () => { throw new Error("not saved"); }), /not saved/);
  assert.equal(mode("file"), true);
  await editingModes.choose("p", "file", "reviewing", () => assert.fail("nothing to choose"));
  // typing only the new mode takes is sent once that mode is in place
  steps.length = 0;
  await editingModes.choose("p", "file", "editing", async () => () => steps.push(["sent"]));
  assert.deepEqual(steps, [["mode", "file-review", false], ["sent"]]);
  // from a file set to Reading: sent before the lift, so a lift that fails does not hold it back
  await editingModes.setReviewing("file", true);
  await pageReading.setReading("p", true, "file");
  steps.length = 0;
  pageReading.setRequest(async () => { steps.push(["lift"]); throw new Error("offline"); });
  await assert.rejects(editingModes.choose("p", "file", "editing", async () => () => steps.push(["sent"])), /offline/);
  assert.deepEqual(steps, [["mode", "file-review", false], ["sent"], ["lift"]]);
  await editingModes.setReviewing("notes", false);
  await editingModes.setReviewing("file", false);
});

test("the server's word on a pref reads the surface it names, both for none", async () => {
  const asked = server();
  const target = new EventTarget();
  const stop = editingModes.listen(target);
  target.dispatchEvent(new CustomEvent("gamma:review-mode", { detail: { key: "file-review" } }));
  await flush();
  assert.deepEqual(asked.map(([path]) => path), ["/prefs/file-review"]);
  target.dispatchEvent(new CustomEvent("gamma:review-mode", { detail: { key: "" } }));
  await flush();
  assert.deepEqual(asked.slice(1).map(([path]) => path).sort(), ["/prefs/ai-review", "/prefs/file-review"]);
  assert.deepEqual([surfaceOfKey("ai-review"), surfaceOfKey("file-review"), surfaceOfKey("theme")], ["notes", "file", null]);
  stop();
});
