// The tool permissions as people read them (src/chat/toolCatalog.js): one
// entry per permission the chat knows, and the line that counts a kind's
// tools by state (Settings' kind columns, the chat popover's Each tool).
import test from "node:test";
import assert from "node:assert/strict";
import { PERMISSION_KEYS, permissionPreset, presetPermissions, presetsForKind, toolsForKind } from "../src/chat/chatSettings.js";
import { CHAT_KIND_TEXT, PERMISSION_GROUPS, PERMISSION_TEXT, countsLine, permissionCounts, permissionText }
  from "../src/chat/toolCatalog.js";
import { CHAT_KINDS } from "../src/app/prefDefs.js";

test("the words cover every permission once, in the catalog's order, and every chat kind", () => {
  assert.deepEqual(PERMISSION_TEXT.map((p) => p.key), PERMISSION_KEYS);
  for (const p of PERMISSION_TEXT) assert.ok(p.label && p.hint && p.keywords, `${p.key} has a label, a hint and synonyms`);
  assert.equal(new Set(PERMISSION_TEXT.map((p) => p.label)).size, PERMISSION_TEXT.length, "no two share a name");
  assert.deepEqual(CHAT_KIND_TEXT.map((k) => k.kind), CHAT_KINDS);
  assert.deepEqual(PERMISSION_GROUPS.map(([group]) => group), ["library", "web", "edit"]);
  assert.equal(permissionText("delete").label, "Delete pages");
  assert.equal(permissionText("nope"), null);
});

test("a kind's tools are counted by state, and the line leaves out a state none is in", () => {
  const folder = toolsForKind("folder").length;
  assert.deepEqual(permissionCounts("folder", presetPermissions("folder", "all")), { allow: folder, ask: 0, off: 0 });
  assert.equal(countsLine(permissionCounts("folder", presetPermissions("folder", "all"))), `${folder} allowed`);
  const ask = permissionCounts("pdf", presetPermissions("pdf", "ask"));
  assert.equal(ask.allow + ask.ask + ask.off, toolsForKind("pdf").length, "every tool of the kind, once");
  assert.ok(ask.ask > 0 && ask.off === 0);
  assert.equal(countsLine(ask), `${ask.allow} allowed · ${ask.ask} ask first`);
  // read library: the web and the changes are off
  const library = permissionCounts("notes", presetPermissions("notes", "library"));
  assert.equal(countsLine(library), `${library.allow} allowed · ${library.off} off`);
  // nothing stored: reading allowed, changes ask (chatSettings.js defaultPerm)
  const fresh = permissionCounts("folder", {});
  assert.ok(fresh.allow > 0 && fresh.ask > 0 && fresh.off === 0);
  assert.equal(countsLine({ allow: 1, ask: 1, off: 1 }), "1 allowed · 1 asks first · 1 off", "one tool: singular");
});

test("local presets cover only turn tools and custom permissions use the same counts", () => {
  assert.deepEqual(toolsForKind("local"), ["list", "read", "block_read", "view", "search", "comment"]);
  for (const preset of presetsForKind("local")) {
    const rules = presetPermissions("local", preset);
    assert.equal(permissionPreset("local", rules), preset);
    assert.deepEqual(Object.keys(rules), toolsForKind("local"));
  }
  const custom = { ...presetPermissions("local", "ask"), search: "off", read: "ask" };
  assert.equal(permissionPreset("local", custom), "custom");
  assert.deepEqual(permissionCounts("local", custom), { allow: 3, ask: 2, off: 1 });
});
