import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { flashMovedBlocks, openDropGap } from "../src/editor/blockMove.js";
import { adjacentRows } from "../src/editor/noteLayout.js";

const { window } = new JSDOM("<body></body>", { pretendToBeVisual: true });
const { document, NodeFilter } = window;
Object.assign(globalThis, { document, NodeFilter, getComputedStyle: window.getComputedStyle, CSS: { escape: String } });

// The slot sits before the second child. The rich contents must not be
// traversed as rows, and a read-only row has no sortable wrapper.
function fixture() {
  const row = (id) => `<div class="blockRowWrap" data-block-id="${id}"><div class="blockRow">
    <div class="blockBody"><div class="blockRowWrap"></div></div></div></div>`;
  const list = document.createElement("div");
  list.style.setProperty("--dur-fast", "100ms");
  list.innerHTML = `<div class="listMotion">
    <div class="sortableBlockWrap">${row("parent")}</div>
    <div class="blockFold"><div class="collapseBody"><div class="blockChildren">
      <div class="sortableBlockWrap">${row("one")}</div>
      <div class="blockDropPreview"></div>
      <div class="sortableBlockWrap">${row("two")}</div>
    </div></div></div>
    ${row("next")}
  </div>`;
  document.body.append(list);
  const gap = list.querySelector(".blockDropPreview");
  const started = [];
  const box = (top, height) => () => ({ top, height, bottom: top + height });
  list.getBoundingClientRect = box(0, 300);
  list.querySelectorAll("[data-block-id], .blockDropPreview").forEach((el, i) => {
    el.getBoundingClientRect = box(i * 30, 30);
    el.animate = (frames, timing) => {
      const animation = { row: el.dataset.blockId, frames, timing, cancel() { this.cancelled = true; } };
      started.push(animation);
      return animation;
    };
    if (el.firstElementChild) el.firstElementChild.animate = el.animate;
  });
  return { list, gap, started };
}

test("the slot and the toolbar can look either way through a fold, skipping embedded content", () => {
  const { list, gap } = fixture();
  const ids = (from, forward) => Array.from(adjacentRows(list, from, forward), (el) => el.dataset.blockId);
  assert.deepEqual(ids(gap, false), ["one", "parent"]);
  assert.deepEqual(ids(gap, true), ["two", "next"]);
  assert.deepEqual(ids(list.querySelector('[data-block-id="next"] .blockRow'), false), ["two", "one", "parent"]);
});

test("only rows between the previous and current gap slide, and rapid moves skip motion", () => {
  const { list, gap, started } = fixture();
  const stop = openDropGap(list, gap, 90, -Infinity);
  assert.deepEqual(started.map((a) => a.row), ["two", undefined]);
  assert.equal(started[0].frames[0].translate, "0 -30px");
  stop();
  assert(started.every((a) => a.cancelled));
  started.length = 0;
  openDropGap(list, gap, 30, performance.now());
  openDropGap(list, gap, 60, -Infinity);
  assert.equal(started.length, 0);
  openDropGap(list, gap, 30, -Infinity);
  assert.deepEqual(started.map((a) => a.row), ["one", undefined]);
  assert.equal(started[0].frames[0].translate, "0 30px");
});

test("the landing stays lit until its group settles and a new move replaces it", () => {
  const { list, started } = fixture();
  const group = list.querySelector(".blockChildren");
  group.dataset.moving = "";
  group.getAnimations = () => [{ id: "list-move", currentTime: 40, effect: { getComputedTiming: () => ({ endTime: 240 }) } }];
  flashMovedBlocks(list, ["one", "two"]);
  assert.equal(started.length, 2);
  assert(started.every((a) => a.timing.delay === 200 && a.timing.fill === "backwards"));
  flashMovedBlocks(list, ["next"]);
  assert(started[0].cancelled && started[1].cancelled);
  assert.equal(started[2].timing.delay, 0);
});

test("reduced motion skips sliding and keeps a steady landing tint", () => {
  const { list, gap, started } = fixture();
  globalThis.matchMedia = () => ({ matches: true });
  try {
    openDropGap(list, gap, Infinity, -Infinity);
    flashMovedBlocks(list, ["one"]);
    assert.equal(started.length, 1);
    assert.equal(started[0].timing.easing, "steps(1, end)");
  } finally { delete globalThis.matchMedia; }
});
