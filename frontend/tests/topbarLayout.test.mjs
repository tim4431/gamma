// The top bar with the account's extension buttons on it (app/topbarLayout.js):
// one layout to arrange, two preferences behind it.
import test from "node:test";
import assert from "node:assert/strict";
import { TOPBAR } from "../src/app/topbarItems.js";
import { crowdOut, extensionItemId, extensionRoom, joinTopbar, splitTopbar } from "../src/app/topbarLayout.js";
import { extensionLaunchers, readExtensionButtons } from "../src/extensions/launchers.js";

const extension = (id) => ({ id, name: id, views: [{ id: "main", location: "tab" }], actions: [], commands: [], layouts: [] });
const BUILT_IN = TOPBAR.DEFAULT.order;
// The bar with buttons nobody placed: before the Extensions button.
const unplaced = (...ids) => BUILT_IN.toSpliced(BUILT_IN.indexOf("extensions"), 0, ...ids);
const [AA, BB] = ["aa", "bb"].map(extensionItemId);

// An account: its two preferences, and an edit of the whole bar as
// app/useToolbars.js makes it. `wrote` names the preferences it changed.
function account({ topbar, buttons = [], enabled = ["aa", "bb"] } = {}) {
  const state = { topbar, buttons: readExtensionButtons(buttons), enabled, wrote: [] };
  const launchers = () => extensionLaunchers(state.enabled.map(extension), state.buttons);
  const join = () => joinTopbar(state.topbar, launchers());
  return {
    state,
    bar: () => join().bar,
    value: () => join().value,
    order: () => join().value.order,
    shown: (id) => join().value.modes[id] !== "hidden",
    edit(change) {
      const { bar, value } = join();
      const parts = splitTopbar(launchers(), value, change(bar, value));
      if (parts.topbar) state.topbar = parts.topbar;
      if (parts.buttons) state.buttons = parts.buttons(state.buttons);
      state.wrote = [parts.topbar && "topbar", parts.buttons && "extensionButtons"].filter(Boolean);
    },
  };
}

test("no extensions: the top bar itself", () => {
  const { bar, value } = joinTopbar(undefined, []);
  assert.equal(bar, TOPBAR);
  assert.equal(value, TOPBAR.DEFAULT);
});

test("buttons not placed yet keep their order beside the Extensions button, those not asked for hidden", () => {
  const me = account({ buttons: [{ id: "bb", show: true }, { id: "aa", show: true, iconOnly: true }], enabled: ["aa", "bb", "cc"] });
  assert.deepEqual(me.order(), unplaced(BB, AA, extensionItemId("cc")));
  assert.ok(me.shown(AA) && me.shown(BB) && !me.shown(extensionItemId("cc")));
});

test("a button dropped between the built-in ones stays there, and writes only its own preference", () => {
  const me = account({ buttons: [{ id: "aa", show: true, iconOnly: true, view: "main" }] });
  me.edit((bar, value) => bar.drop(value, AA, "bar", 1));
  assert.deepEqual(me.state.wrote, ["extensionButtons"]);
  assert.deepEqual(me.order().slice(0, 3), [BUILT_IN[0], AA, BUILT_IN[1]]);
  assert.deepEqual(me.state.buttons[0], { id: "aa", show: true, iconOnly: true, view: "main", closeOnRepeat: false, after: BUILT_IN[0] }, "its other choices stay");
  me.edit((bar, value) => bar.drop(value, AA, "bar", 0));
  assert.equal(me.order()[0], AA, "before every built-in button");
  me.edit((bar, value) => bar.setMode(value, "search", "hidden"));
  assert.deepEqual(me.state.wrote, ["topbar"], "hiding a built-in button leaves the extensions' rows alone");
  assert.ok(!JSON.stringify(me.state.topbar).includes("aa"), "and the released apps' preference never names an extension");
});

test("a built-in button moved past an extension's: both keep the order drawn", () => {
  const me = account({ buttons: [{ id: "aa", show: true, after: "add" }, { id: "bb", show: true, after: "add" }] });
  assert.deepEqual(me.order().slice(0, 4), ["add", AA, BB, "tasks"]);
  me.edit((bar, value) => bar.move(value, "tasks", 1));
  assert.deepEqual(me.order().slice(0, 4), ["add", "tasks", AA, BB]);
  me.edit((bar, value) => bar.move(value, BB, 2));
  assert.deepEqual(me.order().slice(0, 4), ["add", "tasks", BB, AA], "two at one spot swap");
});

test("a built-in button moved past one not placed yet: the order drawn is the order kept", () => {
  const me = account({ buttons: [{ id: "aa", show: true }] });
  const drawn = [...BUILT_IN.filter((id) => id !== "extensions"), AA, BB];
  me.edit((bar, value) => bar.move(value, "extensions", 0));
  assert.deepEqual(me.order(), ["extensions", ...drawn], "the buttons stay where they were seen");
  me.edit((bar, value) => bar.move(value, AA, 0));
  assert.deepEqual(me.order().slice(0, 2), [AA, "extensions"]);
});

test("a late Undo: the layout from before is taken whichever extensions came or went meanwhile", () => {
  const me = account({ buttons: [{ id: "aa", show: true, after: "add" }], enabled: ["aa"] });
  const { bar } = me;
  const [old, before] = [bar(), me.value()];
  me.edit((now, value) => now.setShown(now.setShown(value, "add", false), AA, false));
  me.state.enabled = ["bb"];
  me.state.buttons = [...me.state.buttons, ...readExtensionButtons([{ id: "bb", show: true, after: "search" }])];
  me.edit(() => old.setMode(before, "add", "always"));
  assert.ok(me.shown("add"));
  assert.ok(me.shown(BB), "the one turned on since keeps its button");
  assert.equal(me.order()[me.order().indexOf("search") + 1], BB, "and its place");
  me.state.enabled = ["aa", "bb"];
  assert.ok(me.shown(AA), "the one turned off has its own back when it returns");
  assert.deepEqual(me.order().slice(0, 2), ["add", AA]);
});

test("a package that is away keeps its row and comes back where it stood", () => {
  const buttons = [{ id: "aa", show: true, after: "add" }, { id: "gone", show: true, after: "add" }, { id: "bb", show: true, after: "add" }];
  const away = account({ buttons });
  away.edit((bar, value) => bar.move(value, BB, 1));
  assert.deepEqual(away.state.buttons.map((row) => row.id), ["bb", "gone", "aa"]);
  const back = account({ buttons: away.state.buttons, enabled: ["aa", "bb", "gone"] });
  assert.deepEqual(back.order().slice(0, 5), ["add", BB, extensionItemId("gone"), AA, "tasks"]);
});

test("a button beside an item this version lacks is one not placed yet", () => {
  const me = account({ buttons: [{ id: "aa", show: true, after: "somethingNew" }] });
  assert.deepEqual(me.order(), unplaced(AA, BB));
});

test("Reset puts the bar in order and keeps the buttons asked for", () => {
  const me = account({ buttons: [{ id: "aa", show: true, after: "first" }], topbar: { modes: { add: "hidden" } } });
  me.edit((bar, value) => bar.reset(value));
  assert.deepEqual(me.order(), unplaced(AA, BB));
  assert.ok(me.shown("add") && me.shown(AA) && !me.shown(BB));
});

test("the bar's room: the first few extension buttons, the others rows of the menu, the built-in ones untouched", () => {
  const me = account({ buttons: [{ id: "aa", show: true, after: "add" }, { id: "bb", show: true }] });
  const { bar, value } = joinTopbar(me.state.topbar, extensionLaunchers(["aa", "bb"].map(extension), me.state.buttons));
  const at = (room) => Object.fromEntries(crowdOut(bar.place(value), room).map((x) => [x.id, x.at]));
  assert.deepEqual([at(1)[AA], at(1)[BB], at(1).add], ["bar", "menu", "bar"]);
  assert.deepEqual([at(0)[AA], at(2)[BB]], ["menu", "bar"]);
  assert.equal(extensionRoom(600), 0, "a narrow window keeps its room for the tabs");
  assert.ok(extensionRoom(1400) > extensionRoom(900));
  assert.ok(extensionRoom(1400, 1.5) < extensionRoom(1400), "larger buttons, fewer of them");
  assert.equal(extensionRoom(Infinity), Infinity, "not measured yet");
});
