import test from "node:test";
import assert from "node:assert/strict";
import { canOpenLibraryPaper, chatPolicy, ruleDecision, withChatRules, withGrant, withoutPaperWait } from "../src/chat/chatPermissions.js";

const resolve = (store, base = {}, kind = "pdf", who = "ada", id = "chat") => chatPolicy(kind, base, store, who, id);
const change = (store, rule, base, kind) => withChatRules(store, "ada", "chat", resolve(store, base, kind).prepare(rule));

test("the three modes use explicit conversation rules, with a separate inherited state", () => {
  const base = { read: "ask", show: "off", save: "allow", block_edit: "allow", extension_act: "ask" };
  const original = withoutPaperWait(withGrant({}, "ada", "chat", "draw"), "ada", "chat");
  const typed = resolve(original, base);
  assert.deepEqual(typed.granted, ["draw"]);
  assert.equal(typed.rules.draw, undefined, "a card's grant does not authorize Live");
  assert.deepEqual(typed.voiceAllowed, [], "account Allow and typed-only grants aren't Live consent");
  assert.equal(typed.mode, "custom");
  let store = change(original, { preset: "ask" }, base);
  const ask = resolve(store, base);
  assert.equal(ask.mode, "ask");
  assert.equal(ask.state("save"), "ask");
  assert.equal(ask.state("read"), "ask");
  assert.equal(ask.state("show"), "off");
  assert.deepEqual(ask.granted, []);
  assert.equal(ask.body.chat_review.block_edit, "ask", "ask even in Reviewing");
  store = change(store, { preset: "auto" }, base);
  const review = resolve(store, base);
  assert.equal(review.mode, "auto");
  assert.deepEqual(review.voiceAllowed, []);
  assert.equal(review.body.permissions.block_edit, "ask", "the baseline remains Ask");
  assert.equal(review.body.chat_review.block_edit, "auto");
  assert.equal(review.body.chat_review.draw, "auto");
  assert.equal(review.body.chat_review.comment, "auto");
  assert.equal(review.body.chat_review.save, "ask");
  assert.equal(review.body.chat_review.extension_act, "ask");
  store = change(store, { preset: "full" }, base);
  const full = resolve(store, base);
  assert.equal(full.mode, "full");
  assert.equal(full.state("read"), "allow");
  assert.equal(full.state("draw"), "allow");
  assert.equal(full.state("show"), "off");
  assert.equal(full.state("extension_act"), "ask");
  assert.equal(full.rules.publisher_cookies, undefined);
  assert.equal(full.rules.delete, undefined, "no folder permissions in a PDF");
  assert.deepEqual(full.voiceAllowed, ["save", "block_edit", "comment", "draw"]);
  assert(!resolve(store, { ...base, draw: "off" }).voiceAllowed.includes("draw"));
  assert.deepEqual(resolve(store, base, "pdf", "ada", "other").voiceAllowed, []);
  assert.equal(full.body.chat_review, undefined);
  assert.equal(canOpenLibraryPaper(full.body.permissions), false, "Show pages stays off even in Full access");
  assert.equal(canOpenLibraryPaper(resolve(change({}, { preset: "full" })).body.permissions), true);
  assert.equal(canOpenLibraryPaper(resolve({}, { search: "ask" }).body.permissions), true);
  assert.equal(canOpenLibraryPaper(resolve(change({}, { keys: ["search"], mode: "off" })).body.permissions), false);
  assert.equal(resolve(store, { ...base, show: "ask" }).state("show"), "ask", "newly available tools were not authorized");
  assert.equal(resolve(store, { ...base, draw: "off" }).state("draw"), "off");
  assert.equal(resolve(store, base, "pdf", "bob").mode, "default");
  assert.equal(resolve(store, base, "pdf", "ada", "other").mode, "default");
  store = change(store, { mode: "reset" }, base);
  assert.equal(resolve(store, base).mode, "default");
  assert.deepEqual(resolve(store, base).body, { permissions: base, granted: [], paper_wait: false });
  assert.equal(base.read, "ask", "no change to account settings");
});

test("manual and spoken changes have the same validation and per-tool reset", () => {
  const base = { block_edit: "ask", comment: "off" };
  const rules = { changes: [{ keys: ["draw"], mode: "allow" }, { keys: ["block_edit"], mode: "auto" }] };
  const once = change({}, rules, base);
  const two = rules.changes.reduce((store, part) => change(store, part, base), {});
  assert.deepEqual(resolve(once, base).body, resolve(two, base).body);
  const custom = resolve(once, base);
  assert.equal(custom.mode, "custom");
  assert.deepEqual(custom.voiceAllowed, ["draw"]);
  for (const rule of [{ preset: "surprise" }, { keys: ["web_search"], mode: "auto" },
    { keys: ["delete"], mode: "allow" }, { keys: ["comment"], mode: "allow" },
    { changes: [...rules.changes, { keys: ["comment"], mode: "ask" }] }]) {
    assert.equal(custom.prepare(rule), null);
  }
  assert.equal(resolve({}, {}, "folder").prepare({ keys: ["delete"], mode: "allow" }).mode, "allow");
  const noAdditions = resolve({}, { block_edit: "off", draw: "off", comment: "off" });
  assert.equal(noAdditions.prepare({ preset: "auto" }), null);
  assert.ok(noAdditions.prepare({ preset: "ask" }));
  const resetOne = change(once, { keys: ["block_edit"], mode: "inherit" }, base);
  assert.deepEqual(resolve(resetOne, base).rules, { draw: "allow" });
  assert.equal(resolve(resetOne, base).body.chat_review, undefined);
  assert.equal(resolve(withGrant(once, "ada", "chat", "block_edit"), base).rules.block_edit, undefined);
});

test("auto review needs the server's explicit classification, never display text or tool arguments", () => {
  assert.equal(ruleDecision("auto", { args: { mode: "append" }, title: "addition" }), "");
  assert.equal(ruleDecision("auto", { addition: "true" }), "");
  assert.equal(ruleDecision("auto", { addition: true }), "once");
  assert.equal(ruleDecision("ask", { addition: true }), "");
  assert.equal(ruleDecision("off", { addition: true }), "deny");
  assert.equal(ruleDecision("allow", {}), "once");
});
