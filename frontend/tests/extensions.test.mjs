import test from "node:test";
import assert from "node:assert/strict";
import { applyPreset, isExtensionTab, pageTabs, viewsOf, withLocalTabs } from "../src/extensions/model.js";
import { changeButton, extensionLaunchers, launchView, placeButtons, readExtensionButtons } from "../src/extensions/launchers.js";
import { added, answerable, chatOffers, unanswered } from "../src/extensions/permissions.js";
import { SORTS, channelIn, compareUrl, exampleId, githubInput, heldBack, inTab, isPublishTag, matches, olderVersion, packages, publishTag, publishUrl, readmeUrl, withChannel } from "../src/extensions/market.js";
import { readProfile } from "../src/app/prefDefs.js";
import { groupsOf, normalizeLayout, removeTab, singleLayout, splitGroup, tabOrder } from "../src/workspace/tabLayout.js";
import { normalizeTabs } from "../src/workspace/stripGroups.js";

test("launcher preferences are opt-in, survive disabled packages and ignore invalid profile data", () => {
  const example = (id) => ({ id, name: id, views: [{ id: "main", location: "tab" }], actions: [], commands: [], layouts: [] });
  const entries = [example("aa"), example("bb"), { ...example("events"), views: [] }];
  const shown = (prefs) => extensionLaunchers(entries, prefs).filter((l) => l.show).map((l) => l.item.id);
  assert.deepEqual(shown([]), []);
  const { extensionButtons: prefs } = readProfile({ extensionButtons: [
    null, { id: "../xx" }, { id: "aa", show: true }, { id: "aa" }, { id: "events", show: true },
    { id: "other.server", show: true }, { id: "bb", show: "yes", iconOnly: 1, view: "no/slash" },
  ] });
  assert.deepEqual(shown(prefs), ["aa"]);
  assert.deepEqual(prefs.at(-1), { id: "bb", show: false, iconOnly: false, view: "", closeOnRepeat: false });
  const both = changeButton(prefs, "bb", { show: true, iconOnly: true });
  const moved = placeButtons(both, [{ id: "bb", show: true, after: "add" }, { id: "aa", show: true, after: "add" }]);
  assert.deepEqual(shown(both), ["aa", "bb"]);
  assert.deepEqual(shown(moved), ["bb", "aa"]);
  assert.deepEqual(moved.map((row) => row.id), ["bb", "events", "other.server", "aa"], "packages that are away keep their spots");
  assert.equal(extensionLaunchers([entries[0]], moved)[0].item.id, "aa");
  assert.deepEqual(shown(changeButton(moved, "bb", { show: false })), ["aa"]);
  assert.equal(extensionLaunchers(entries, moved)[0].iconOnly, true);
  assert.deepEqual(readExtensionButtons(moved), moved);
});

test("the default view only applies to plain launches, preserving explicit destinations and Inbox targets", () => {
  const item = { id: "viewer", name: "Viewer", views: [{ id: "first", location: "tab" }, { id: "second", location: "dialog" }] };
  const prefs = changeButton([], item.id, { view: "second", closeOnRepeat: true });
  const [launcher] = extensionLaunchers([item], prefs);
  assert.equal(launchView(launcher).id, "second");
  assert.equal(launcher.show, false);
  assert.equal(launcher.closeOnRepeat, false);
  assert.equal(launchView(launcher, "first").id, "first");
  assert.equal(launchView(launcher, undefined, { ref: 3 }).id, "first");
  assert.equal(launchView(launcher, "second", { ref: 3 }).id, "second");
  const [updated] = extensionLaunchers([{ ...item, views: item.views.slice(0, 1) }], prefs);
  assert.equal(launchView(updated).id, "first");
  assert.equal(updated.closeOnRepeat, true);
});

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

const current = { version: "0.10.0", apiVersion: 2, commit: "b".repeat(40) };
const older = { ...current, version: "0.9.0", commit: "a".repeat(40) };
const listing = { id: "example", name: "Toolkit", channel: "official", stars: 3, updated: "2026-01-02T00:00:00Z", ...current,
  repository: "Maker/Toolkit", releases: [current, older] };
const local = { id: listing.id, name: listing.name, ...older, enabled: true, commands: [{ title: "Count words" }] };
const source = { kind: "github", repository: "maker/toolkit", ref: "v0.9.0", commit: older.commit };

test("marketplace merges local copies without endorsing forks or repeating installed rows", () => {
  const update = { id: listing.id, repository: listing.repository, ref: current.commit, ...current, compatible: true };
  const [item, duplicate] = packages([{ ...local, source }], { listings: [listing], updates: [update] });
  assert.equal(duplicate, undefined);
  assert.equal(item.channel, "official");
  assert(matches(item, "@enabled @official @id:example count Maker") && matches(item, "@updates"));
  assert(matches({ ...item, name: "Résumé" }, "@enabled resume words"));
  assert(!matches(item, "@disabled words"));
  assert.equal(item.update.commit, current.commit);
  for (const fork of [{ ...source, repository: "other/toolkit" }, { ...source, commit: "c".repeat(40) }, { kind: "folder" }]) {
    const [unverified] = packages([{ ...local, source: fork }], { listings: [listing] });
    assert.equal(unverified.channel, "");
    if (fork.repository !== source.repository) assert.equal(unverified.stars, 0, "a fork shows no stars of the original");
  }
  const [missing] = packages([{ id: listing.id, missing: true, revision: "saved" }], { listings: [listing] });
  assert.equal(missing.revision, "saved");
  assert.equal(missing.name, "Toolkit");
  assert(!matches(missing, "@installed") && matches(missing, "@official"));
});

test("a release that needs a newer Gamma is mentioned, never offered", () => {
  const update = { id: listing.id, ...current, apiVersion: 9, compatible: false };
  const [item] = packages([{ ...local, source }], { listings: [listing], updates: [update] });
  assert.equal(item.update, null);
  assert.equal(item.newer.version, current.version);
  assert(!inTab(item, "updates"));
});

test("an update confirmed with others is held back when it starts to run code or its installation changed", () => {
  const item = { ...local, source, actions: [] };
  const preview = { state: "update", previous: source, item: { actions: [] } };
  const code = { ...preview, item: { actions: [{ id: "read" }] } };
  assert.equal(heldBack(item, preview), "");
  assert.equal(heldBack(item, code), "code");
  assert.equal(heldBack({ ...item, actions: [{ id: "read" }] }, code), "", "it ran code before");
  assert.equal(heldBack(item, { ...preview, previous: { ...source, commit: current.commit } }), "changed");
  assert.equal(heldBack(item, { state: "withdrawn", previous: source, item: {} }), "changed");
  assert.equal(heldBack(item, { state: "install", previous: null, item: {} }), "changed");
  // Three dots would hide what the installed version had removed.
  assert.equal(compareUrl("maker/toolkit", "a", "b"), "https://github.com/maker/toolkit/compare/a..b");
});

test("a release that asks for a new permission is held back from an update of several", () => {
  const item = { ...local, source, actions: [{ id: "read" }], permissions: {} };
  const asking = { state: "update", previous: source, item: { actions: [{ id: "read" }], permissions: { ai: "Sums up." } } };
  assert.equal(heldBack(item, asking), "permission");
  assert.equal(heldBack({ ...item, permissions: { ai: "Reads along." } }, asking), "", "it asked for that before");
  assert.equal(heldBack({ ...item, actions: [] }, asking), "code", "running code comes first");
  assert.deepEqual(added(asking.item, item), ["ai"]);
  assert.deepEqual(added(item, asking.item), []);
});

test("a permission without an answer is asked for, and a no is an answer", () => {
  const item = { ...local, permissions: { ai: "Sums up." }, grants: {}, revision: "" };
  assert.deepEqual(unanswered(item), ["ai"]);
  assert.deepEqual(unanswered({ ...item, grants: { ai: false } }), []);
  assert.deepEqual(unanswered(local), []);
  assert(!answerable(item), "never turned on, so the first turn-on asks");
  assert(answerable({ ...item, revision: "saved" }));
  assert(!answerable({ ...item, revision: "saved", missing: true }));
  assert(!answerable({ ...local, revision: "saved" }));
});

test("the chat is offered the enabled packages with an action for it", () => {
  const action = (id, chat) => ({ id, title: id.toUpperCase(), background: false, schedule: false, chat });
  const digest = { ...local, icon: "book", actions: [action("write", null),
    action("list", { description: "Lists.", changes: false, arguments: {} }), action("count", { description: "Counts.", changes: true, arguments: {} })] };
  assert.deepEqual(chatOffers([{ ...digest, id: "plain", actions: [action("write", null)] }, digest]), [{ id: digest.id, name: digest.name, icon: "book",
    actions: [{ id: "list", title: "LIST", changes: false }, { id: "count", title: "COUNT", changes: true }] }]);
});

test("the channel menu and the search box are one filter", () => {
  assert.equal(channelIn("word @Community more"), "community");
  assert.equal(channelIn("@officially word"), "");
  assert.equal(withChannel("@official count  words", "community"), "@community count  words");
  assert.equal(withChannel("count @official", ""), "count");
});

test("each extension has a tab, withdrawn ones only while something of them is here", () => {
  const community = { ...listing, id: "north.notes", name: "Notes", channel: "community", repository: "north/notes" };
  const gone = { ...community, id: "north.old", repository: "north/old", withdrawn: "Taken over." };
  const rows = packages([{ ...local, source }, { id: gone.id, missing: true, revision: "saved" }], { listings: [listing], community: [community, gone] });
  const shown = (tab, query) => rows.filter((item) => inTab(item, tab, query)).map((item) => item.id);
  assert.deepEqual(shown("discover"), ["example", "north.notes"]);
  assert.deepEqual(shown("installed"), ["example", "north.old"], "saved data stays within reach");
  assert.deepEqual(rows.filter((item) => matches(item, "@community")).map((item) => item.id), ["north.old", "north.notes"]);
  assert.deepEqual([...rows].sort(SORTS.name).map((item) => item.name), ["Notes", "Notes", "Toolkit"]);
});

test("versions compare by number, not by text", () => {
  assert(olderVersion("0.9.0", "0.10.0") && !olderVersion("0.10.0", "0.9.0") && !olderVersion("1.0.0", "1.0.0"));
});

test("a README keeps its links at the commit it came from and loads pictures of the package only", () => {
  const at = { repository: "maker/toolkit", commit: older.commit };
  assert.equal(readmeUrl("docs/setup.md", at).href, `https://github.com/maker/toolkit/blob/${older.commit}/docs/setup.md`);
  assert.equal(readmeUrl("javascript:alert(1)", at), null);
  assert.deepEqual(readmeUrl("./docs/a%20b.png?raw=true", at, true), { path: "docs/a b.png" });
  assert.deepEqual(readmeUrl("https://github.com/Maker/Toolkit/raw/main/docs/a.png", at, true), { path: "docs/a.png" });
  assert.deepEqual(readmeUrl("https://img.shields.io/badge.svg", at, true), { href: "https://img.shields.io/badge.svg" });
});

test("publishing preserves the installed tag and accepts only stable numeric versions", () => {
  for (const tag of ["1.0.0", "v1.0.0", "0.0.0", "v0.10.300"]) {
    assert.ok(isPublishTag(tag), tag);
    assert.equal(publishTag(tag.replace(/^v/, ""), tag), tag);
  }
  for (const tag of ["", "main", "v1", "1.0", "v01.2.3", "1.02.3", "1.2.00", "v1.2.3-beta", "V1.2.3"]) {
    assert.equal(isPublishTag(tag), false, tag);
  }
  for (const ref of ["main", "", "1.2.2", "v1.2.2"]) {
    assert.equal(publishTag("1.2.3", ref), "v1.2.3");
  }
});

test("publishing opens the issue form with both fields filled", () => {
  assert.equal(exampleId("Maker"), "maker.tool");
  assert.equal(exampleId("3d-Lab"), "github.3d-lab.tool", "an id starts with a letter");
  const url = new URL(publishUrl({ repository: "maker/tool&kit", ref: "v1.0.0" }));
  assert.equal(url.origin, "https://github.com");
  assert.deepEqual(Object.fromEntries(url.searchParams), { template: "extension_submission.yml", title: "[Extension] maker/tool&kit",
    repository: "https://github.com/maker/tool&kit", ref: "v1.0.0" });
});

test("repository field accepts a public project or explicit GitHub tree URL", () => {
  assert.deepEqual(githubInput("user/repo"), { repository: "user/repo", ref: "" });
  assert.deepEqual(githubInput("https://github.com/user/repo.git/"), { repository: "user/repo", ref: "" });
  assert.deepEqual(githubInput("https://github.com/user/repo/tree/fix%2Fthing"), { repository: "user/repo", ref: "fix/thing" });
  assert.deepEqual(githubInput("https://github.com/user/repo/releases/tag/v1.2.0"), { repository: "user/repo", ref: "v1.2.0" });
  assert.equal(githubInput("https://elsewhere.com/user/project"), null);
  assert.equal(githubInput("https://github.com/user/repo/tree/%zz"), null);
});
