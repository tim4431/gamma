import test from "node:test";
import assert from "node:assert/strict";
import { applyPreset, isExtensionTab, pageTabs, viewsOf, withLocalTabs } from "../src/extensions/model.js";
import { groupsOf, normalizeLayout, removeTab, singleLayout, splitGroup, tabOrder } from "../src/workspace/tabLayout.js";
import { normalizeTabs } from "../src/workspace/stripGroups.js";

test("local extension tab survives page sync, split and reload without entering page APIs", () => {
  const [view] = viewsOf({ id: "sample", name: "Tools", views: [{ id: "local", location: "tab" }] });
  const local = { id: view.key, title: "Tools", pinned: true };
  const page = { id: "page", title: "Paper" };
  const foreign = { id: "ext:other:main", title: "Other" };
  const merged = normalizeTabs(withLocalTabs([foreign, page], [local, { id: "deleted" }]));
  assert.deepEqual(merged, [local, page]);
  assert.deepEqual(pageTabs(merged), [page]);
  assert.ok(isExtensionTab(local.id));
  const ids = merged.map((entry) => entry.id);
  const one = singleLayout(ids, page.id);
  const split = splitGroup(one, one.active, "right", local.id);
  const restored = normalizeLayout(JSON.parse(JSON.stringify(split)), ids);
  assert.equal(groupsOf(restored).length, 2);
  assert.deepEqual(tabOrder(removeTab(restored, view.key)), [page.id]);
});

test("local views keep their order without splitting a page group synced by another device", () => {
  const group = { id: "g1", title: "Work", color: "blue" };
  const pages = ["one", "two", "three"].map((id) => ({ id, group }));
  const first = { id: "ext:sample:one" }, second = { id: "ext:sample:two" };
  const local = [{ id: "one" }, first, second];
  const merged = normalizeTabs(withLocalTabs(pages, local));
  assert.deepEqual(merged, [...pages, first, second]);
  assert.deepEqual(pageTabs(merged), pages);
  const renamed = { ...first, group: { ...group, title: "Previous name" } };
  const moved = normalizeTabs(withLocalTabs([{ id: "other" }, ...pages], [renamed]));
  assert.equal(moved[1].id, first.id);
  assert.deepEqual(moved[1].group, group);
  assert.deepEqual(pageTabs(moved), [{ id: "other" }, ...pages]);
});

test("an activation hook alone has no empty launcher, while actions have default controls", () => {
  const listener = { id: "sample", name: "Listener", activate: true, views: [], actions: [], layouts: [], commands: [] };
  assert.deepEqual(viewsOf(listener), []);
  const [view] = viewsOf({ ...listener, actions: [{ id: "read" }] });
  assert.equal(view.location, "dialog");
  assert.equal(view.title, "Listener");
});

test("layout presets move requested windows once, leaving all other windows on their sides", () => {
  const current = { left: ["files"], right: ["comments", "notes"], bottom: ["chat", "ext:tools:other"] };
  const preset = { left: ["notes"], right: ["chat"], bottom: [] };
  const next = applyPreset(current, preset);
  assert.deepEqual(next, { left: ["notes", "files"], right: ["chat", "comments"], bottom: ["ext:tools:other"] });
  assert.deepEqual(applyPreset(next, preset), next);
  assert.deepEqual(current.right, ["comments", "notes"]);
});
