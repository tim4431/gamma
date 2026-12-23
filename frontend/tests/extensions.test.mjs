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

test("marketplace merges local copies without endorsing forks or repeating installed rows", async () => {
  const { matches, packages } = await import("../src/extensions/market.js");
  const current = { version: "0.10.0", apiVersion: 2, commit: "b".repeat(40) };
  const older = { ...current, version: "0.9.0", commit: "a".repeat(40) };
  const listing = { id: "example", name: "Toolkit", ...current, repository: "Maker/Toolkit", releases: [current, older] };
  const local = { id: listing.id, name: listing.name, ...older, enabled: true, commands: [{ title: "Count words" }] };
  const source = { kind: "github", repository: "maker/toolkit", commit: older.commit };
  const [item, duplicate] = packages([{ ...local, source }], [listing]);
  assert.equal(duplicate, undefined);
  assert(item.official && matches(item, "@enabled @id:example count Maker") && matches(item, "@updates"));
  assert(matches({ ...item, name: "Résumé" }, "@enabled resume words"));
  assert(!matches(item, "@disabled words"));
  assert.equal(item.update.commit, current.commit);
  for (const fork of [{ ...source, repository: "other/toolkit" }, { ...source, commit: "c".repeat(40) }, { kind: "folder" }]) {
    const [unverified] = packages([{ ...local, source: fork }], [listing]);
    assert.equal(unverified.official, false);
  }
  const [missing] = packages([{ id: listing.id, missing: true, revision: "saved" }], [listing]);
  assert.equal(missing.revision, "saved");
  assert.equal(missing.name, "Toolkit");
  assert(!matches(missing, "@installed") && matches(missing, "@official"));
});

test("repository field accepts a public project or explicit GitHub tree URL", async () => {
  const { githubInput } = await import("../src/extensions/market.js");
  assert.deepEqual(githubInput("user/repo"), { repository: "user/repo", ref: "" });
  assert.deepEqual(githubInput("https://github.com/user/repo.git/"), { repository: "user/repo", ref: "" });
  assert.deepEqual(githubInput("https://github.com/user/repo/tree/fix%2Fthing"), { repository: "user/repo", ref: "fix/thing" });
  assert.equal(githubInput("https://elsewhere.com/user/project"), null);
  assert.equal(githubInput("https://github.com/user/repo/tree/%zz"), null);
});
