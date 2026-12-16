// What the status pill says of an Accept or Reject step and of its Undo
// and Redo (src/chat/decisionWords.js): which decision and how many, a
// step still on its way saying nothing, and a refusal said in the words of
// where it came from.
import test from "node:test";
import assert from "node:assert/strict";
import { decisionNotice, decisionReport } from "../src/chat/decisionWords.js";

const step = (kind, n) => ({ kind, decided: Array.from({ length: n }, (_, i) => ({ changeId: `c${i}` })) });
const refused = (status, data, message) => Object.assign(new Error(message), { status, data });
const why = (text) => text.slice(text.indexOf(": ") + 2);

test("a step's notice and its answers name the decision and count its suggestions", () => {
  assert.notEqual(decisionNotice(step("accept", 1)), decisionNotice(step("reject", 1)));
  assert.match(decisionNotice(step("reject", 3)), /\b3\b/);
  assert.doesNotMatch(decisionNotice(step("accept", 1)), /\d/, "one suggestion is not counted");
  const undone = decisionReport({ ok: true }, step("accept", 2), false);
  const redone = decisionReport({ ok: true }, step("accept", 2), true);
  assert.notEqual(undone, redone);
  assert.match(undone, /\b2\b/);
  assert.notEqual(undone, decisionReport({ ok: true }, step("reject", 2), false));
});

test("while another step of the page is on its way, an Undo says nothing", () => {
  assert.equal(decisionReport({ ok: false, busy: true }, step("accept", 1), false), null);
});

test("a refusal is said in the words of where it came from", () => {
  const file = decisionReport({ ok: false, error: refused(409, { conflict: "file_changed" }, "file_changed") }, step("reject", 1), false);
  assert.doesNotMatch(why(file), /file_changed/, "a file's refusal in its row's words, never the code");
  const note = decisionReport({ ok: false, error: refused(409, { conflict: "changed" }, "The note was changed since.") }, step("reject", 1), true);
  assert.equal(why(note), "The note was changed since.", "a note's conflict in the server's sentence, never the revert dialog's offer to force it");
  const plain = decisionReport({ ok: false, error: new Error("This suggestion was decided since.") }, step("accept", 1), false);
  assert.equal(why(plain), "This suggestion was decided since.");
});
