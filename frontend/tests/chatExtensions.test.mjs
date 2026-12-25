// The extensions of a chat's "@" list and what a saved question brings back
// (src/chat/chatExtensions.js).
import test from "node:test";
import assert from "node:assert/strict";
import { MAX_CHAT_EXTENSIONS, attachmentOf, canUse, rankExtensions, savedExtensions, withPicked } from "../src/chat/chatExtensions.js";

const extension = (name, ...changes) => ({ id: `example.${name}`, name, icon: "book",
  actions: changes.map((change, i) => ({ id: `a${i}`, title: `Action ${i}`, changes: change })) });

test("an extension is offered while a permission one of its actions needs isn't off", () => {
  const both = extension("Reading digest", false, true), reads = extension("Lookup", false), acts = extension("Timer", true);
  assert.deepEqual([both, reads, acts].map((x) => canUse(x, {})), [true, true, true], "the defaults: read allowed, act asks");
  assert.deepEqual([both, reads, acts].map((x) => canUse(x, { extension_act: "off" })), [true, true, false]);
  assert.deepEqual([both, reads, acts].map((x) => canUse(x, { extension_read: "off" })), [true, false, true]);
  assert.equal(canUse(both, { extension_read: "off", extension_act: "off" }), false);
});

test("the list keeps the names a word of which begins with what was typed, whole names first", () => {
  const all = ["Weekly reading", "Reading digest", "Spreading", "文献摘要"].map((name) => extension(name, false));
  const names = (query) => rankExtensions(all, query).map((x) => x.name);
  assert.deepEqual(names(""), all.map((x) => x.name), "nothing typed: all, in their order");
  assert.deepEqual(names("read"), ["Reading digest", "Weekly reading"]);
  assert.deepEqual(names(" READING d"), ["Reading digest"]);
  assert.deepEqual(names("摘要"), ["文献摘要"], "no spaces to begin a word at");
  assert.deepEqual(names("cavity"), []);
});

test("a saved question brings its extensions back only where it is known to be the reader's own", () => {
  const own = attachmentOf(extension("Reading digest", true));
  assert.deepEqual(own, { id: "example.Reading digest", title: "Reading digest", icon: "book" });
  const message = { role: "user", contextExtensions: [own, { id: "example.other", title: "Other", icon: "grid" }] };
  assert.deepEqual(savedExtensions(message, { personal: true }), message.contextExtensions);
  assert.deepEqual(savedExtensions(message, { personal: false }), [], "a shared chat's may be another member's");
  assert.deepEqual(savedExtensions(message, { personal: false, attached: [own] }), [own], "what is attached already stays");
  for (const none of [undefined, {}]) assert.deepEqual(savedExtensions(none, { personal: true }), []);
  const many = { contextExtensions: Array.from({ length: 5 }, (_, i) => ({ id: `x${i}` })) };
  assert.equal(savedExtensions(many, { personal: true }).length, MAX_CHAT_EXTENSIONS);
});

test("what was picked for the draft stays beside a conversation's own, within the limit", () => {
  const [a, b, c, d] = ["a", "b", "c", "d"].map((id) => ({ id }));
  assert.deepEqual(withPicked([a, b], []), [a, b]);
  assert.deepEqual(withPicked([a, b], [b, c]), [a, b, c]);
  assert.deepEqual(withPicked([a, b, c], [d]), [a, b, d]);
});
