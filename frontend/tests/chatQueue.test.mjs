import assert from "node:assert/strict";
import { test } from "node:test";
import * as q from "../src/chat/chatQueue.js";

let n = 0;
const fresh = () => `conversation-${++n}`;
const texts = (key) => q.queueOf(key).items.map((m) => `${m.text}${m.state === "steering" ? "*" : ""}`);
const queued = (key, ...words) => words.forEach((text) => q.enqueue(key, { id: text, text }));

test("New chat and History on the same page keep each conversation's pending follow-ups separate", () => {
  const first = q.keyFor("paper", "gamma", "turn1");
  const next = q.keyFor("paper", "gamma", "turn2");
  queued(first, "use the earlier passage");
  q.ended(first, false);
  q.ended(next, true);
  assert.deepEqual(texts(next), []);
  assert.deepEqual(texts(q.keyFor("paper", "codex", "turn1")), []);
  assert.deepEqual(texts(q.keyFor("other", "gamma", "turn1")), []);
  assert.equal(q.transcriptKey("paper", "gamma", [{ id: "turn2" }]), "");
  assert.equal(q.transcriptKey("paper", "gamma", [{ id: "turn2" }, { id: "turn1" }, { id: "reply" }]), first);
  assert.equal(q.queueOf(q.keyFor("paper", "gamma", "turn1")).paused, true);
  assert.deepEqual(texts(first), ["use the earlier passage"]);
  q.discard(first);
  assert.deepEqual(texts(first), []);
  assert.equal(q.keyFor("paper", "codex", null), "");
});

test("the queue goes on after a reply that ended on its own, and waits after Stop until an explicit resume", () => {
  const key = fresh();
  queued(key, "a", "b");
  q.ended(key, true);
  assert.equal(q.next(key).text, "a");
  q.ended(key, false); // stopped
  assert.equal(q.next(key), null);
  assert.equal(q.queueOf(key).paused, true);
  q.ended(key, true); // a later prompt succeeded
  assert.equal(q.next(key), null);
  q.resume(key);
  assert.equal(q.next(key).text, "b");
  assert.equal(q.next(key), null);
});

test("retrying the first turn keeps its queue paused under the replacement id", () => {
  const first = fresh();
  const retry = fresh();
  queued(first, "a");
  q.ended(first, false);
  q.continueIn(first, retry);
  q.ended(retry, true);
  assert.deepEqual(texts(first), []);
  assert.deepEqual(texts(retry), ["a"]);
  assert.equal(q.next(retry), null);
  q.discard(retry);
});

test("a queued edit holds its place through reply completion until saved or canceled", () => {
  const key = fresh();
  queued(key, "first", "second");
  q.draft(key, "first", "unfinished revision");
  q.ended(key, true);
  assert.equal(q.next(key), null);
  assert.equal(q.steer(key, "first"), null);
  assert.equal(q.queueOf(key).items[0].draft, "unfinished revision");
  q.edit(key, "first", "revision");
  assert.equal(q.next(key).text, "revision");
  q.draft(key, "second", "cancel this");
  q.draft(key, "second", undefined);
  assert.equal(q.next(key).text, "second");
});

test("Clear only discards confirmed waiting rows, preserving steers and new drafts", () => {
  const key = fresh();
  queued(key, "a", "b");
  q.ended(key, false);
  q.steerTo(key, "reply");
  q.steer(key, "b");
  queued(key, "c");
  q.clearQueued(key, ["a", "b"]);
  assert.deepEqual(texts(key), ["b*", "c"]);
  assert.equal(q.queueOf(key).paused, true);
  q.landed(key, ["b"]);
  q.remove(key, "c");
  assert.equal(q.queueOf(key).reply, "reply");
  assert.equal(q.queueOf(key).paused, false);
  q.ended(key, true);
});

test("Steer compares the queued page, notes and PDF settings against each new reply", () => {
  const context = { pages: ["x"], includeNotes: true, attachPdf: true };
  const item = { text: "Read its appendix", parts: { context } };
  const same = { contextPages: [{ id: "x" }], includeNotes: true, pdfDocs: ["file"] };
  assert.equal(q.canSteer(item, false, same), true);
  for (const changes of [{ contextPages: [{ id: "y" }] }, { includeNotes: false }, { pdfDocs: [] }]) {
    assert.equal(q.steerLimit(item, false, { ...same, ...changes }), "context");
  }
  assert.equal(q.canSteer(item, false, same), true);
});

test("Steer keeps the running reply's extensions: other ones need their own message", () => {
  const digest = { id: "example.digest", title: "Reading digest", icon: "book" };
  const list = { id: "example.reading-list", title: "Reading list", icon: "book" };
  const item = (...extensions) => ({ text: "and this", parts: { context: { pages: [], extensions, includeNotes: false, attachPdf: false } } });
  const user = { contextExtensions: [digest, list] };
  assert.equal(q.steerLimit(item(list, digest), false, user), "", "the same, in any order");
  for (const extensions of [[], [digest], [digest, { ...list, id: "example.other" }]]) {
    assert.equal(q.steerLimit(item(...extensions), false, user), "extensions");
  }
  assert.equal(q.steerLimit(item(digest), false, {}), "extensions", "one attached while the reply runs");
  assert.equal(q.steerLimit(item(), false, {}), "");
  assert.deepEqual(q.steeredMessage([item(digest), item(digest)], "u1").contextExtensions, [digest]);
  assert.equal("contextExtensions" in q.steeredMessage([item()], "u1"), false);
});

test("Steer checks the complete prompt and quotes without cutting off text or counting surrogate pairs twice", () => {
  const item = { text: "😀".repeat(32000), parts: {} };
  assert.equal(q.canSteer(item), true);
  item.parts.quotes = ["Excerpt"];
  assert.equal(q.steerLimit(item), "length");
  assert.equal(q.steerBody(item).text, "> Excerpt\n\n" + item.text);
});

test("a message being steered in goes first, keeps its place, and is queued again when the reply ends without it", () => {
  const key = fresh();
  queued(key, "a", "b", "c");
  q.steer(key, "c");
  assert.deepEqual(texts(key), ["c*", "a", "b"]);
  // Nothing goes ahead of it, and it can't be moved.
  q.move(key, "b", 0);
  assert.deepEqual(texts(key), ["c*", "b", "a"]);
  q.move(key, "c", 3);
  assert.deepEqual(texts(key), ["c*", "b", "a"]);
  q.steer(key, "a");
  assert.deepEqual(texts(key), ["c*", "a*", "b"]);
  // The reply took one in; the other was still waiting when it ended.
  assert.deepEqual(q.landed(key, ["c"]).map((m) => m.text), ["c"]);
  q.ended(key, true);
  assert.deepEqual(texts(key), ["a", "b"]);
  assert.equal(q.next(key).text, "a");
});

test("a drop lands where useDragOrder says: before the slot at that index, or last", () => {
  const key = fresh();
  queued(key, "a", "b", "c");
  q.move(key, "a", 3);
  assert.deepEqual(texts(key), ["b", "c", "a"]);
  q.move(key, "a", 1);
  assert.deepEqual(texts(key), ["b", "a", "c"]);
  q.move(key, "c", 0);
  assert.deepEqual(texts(key), ["c", "b", "a"]);
});

test("Steer carries the text, the quoted passages and the pictures; files and attached blocks go as a message of their own", () => {
  const picture = { kind: "upload", url: "/api/uploads/x.png" };
  const item = {
    id: "m1", text: "focus on this ",
    parts: { images: [picture], selections: [{ text: "Line one\nline two" }], notes: [{ kind: "note", text: "my note" }] },
  };
  assert.equal(q.canSteer(item), true);
  assert.deepEqual(q.steerBody(item), {
    id: "m1", text: "focus on this\n\n> Line one\n> line two\n\n---\n\n> my note", images: [picture],
  });
  assert.equal(q.canSteer({ parts: { files: [{ name: "a.pdf" }] } }), false);
  assert.equal(q.canSteer({ parts: { notes: [{ kind: "block", text: "a block" }] } }), false);
  assert.equal(q.canSteer({ parts: { skills: [{ id: "a1", name: "referee", args: "" }] } }), false, "a skill runs in a turn of its own");
  // The transcript shows it as a sent message reads: the passages' start
  // quoted, every line of it.
  const shown = q.steeredMessage([item, { text: "and be brief", parts: {} }], "u1");
  assert.equal(shown.text, "focus on this\n\n> Line one\n> line two\n>\n> ---\n>\n> my note\n\nand be brief");
  assert.deepEqual(shown.images, [picture]);
  assert.equal(shown.steered, true);
});

test("a quote of the transcript goes ahead of the message, as it is sent, steered and shown", () => {
  const item = { id: "m2", text: "why? ", parts: { quotes: ["It is $x^2$.\n\n- a point"] } };
  assert.equal(q.messageText(item.text, item.parts), "> It is $x^2$.\n>\n> - a point\n\nwhy?");
  assert.equal(q.steerBody(item).text, "> It is $x^2$.\n>\n> - a point\n\nwhy?");
  assert.equal(q.steeredMessage([item], "u2").text, "> It is $x^2$.\n>\n> - a point\n\nwhy?");
  assert.equal(q.canSteer(item), true);
  assert.equal(q.messageText("plain", {}), "plain");
});

test("a queued message keeps the skills read off it as it was queued, until an edit says what it runs", () => {
  const skills = [{ id: "a1", name: "referee", args: "be harsh" }];
  q.enqueue("skills", { id: "s1", text: "/referee be harsh", parts: { quotes: ["a quote"], skills } });
  assert.equal(q.queueOf("skills").items[0].text, "/referee be harsh", "its row reads as typed, and that is what goes");
  q.edit("skills", "s1", "plain words");
  assert.deepEqual(q.queueOf("skills").items[0].parts, { quotes: ["a quote"] });
  q.edit("skills", "s1", "/referee", [{ ...skills[0], args: "" }]);
  assert.deepEqual(q.queueOf("skills").items[0].parts.skills, [{ id: "a1", name: "referee", args: "" }]);
  q.remove("skills", "s1");
});
