import assert from "node:assert/strict";
import { test } from "node:test";
import { voiceExcerpt, voiceFind, voiceZoom } from "../src/pdf/voiceReader.js";

test("voice reads keep the PDF spelling and line breaks and stop at a character boundary", () => {
  assert.deepEqual(voiceExcerpt([{ str: "第 1 页", hasEOL: true }, { str: "ﬁrst" }, { str: "line" }]),
    { text: "第 1 页\nﬁrst line", truncated: false });
  const text = "a".repeat(3999);
  assert.deepEqual(voiceExcerpt([{ str: text + "𠀀b" }]), { text, truncated: true });
  assert.deepEqual(voiceExcerpt([{ str: " ", hasEOL: true }]), { error: "noText" });
});

test("voice zoom steps from the effective scale, clamps and fits either page direction", () => {
  const view = { scale: 0.87, across: false, width: 500, height: 1000,
    viewer: { clientWidth: 750, clientHeight: 600 }, fit: () => 1.5 };
  const zoom = (mode, percent) => voiceZoom({ mode, percent }, view);
  assert.equal(zoom("in").value, 1);
  assert.equal(zoom("out").value, 0.8);
  assert.equal(zoom("percent", 125).value, 1.25);
  assert.equal(zoom("percent", 0), null);
  assert.equal(zoom("percent"), null);
  assert.equal(zoom("percent", 5000).value, 8);
  assert.deepEqual(zoom("fit_width"), { value: "page-width", scale: 1.5 });
  assert.equal(zoom("fit_page").value, 0.6);
  view.across = true;
  view.fit = () => 0.6;
  assert.deepEqual(zoom("fit_page"), { value: "page-width", scale: 0.6 });
  assert.equal(zoom("fit_width").value, 1.5);
});

test("voice find uses literal PDF search and wraps one-based matches on the same page", async () => {
  const cursor = {}, shown = [];
  const hits = [{ page: 4, snippet: "A test (one)" }, { page: 4, snippet: "Next (one)" }, { page: 9, snippet: "(one)" }];
  const search = async (re) => hits.filter((m) => m.snippet.search(re) >= 0);
  const find = (query, direction) => voiceFind({ query, direction }, cursor, search, (hit) => shown.push(hit), () => true);
  assert.deepEqual(await find("(one)"), { page: 4, index: 1, matches: 3, snippet: "A test (one)" });
  assert.equal((await find("(ONE)", "next")).index, 2);
  assert.equal((await find(undefined, "previous")).index, 1);
  assert.equal((await find("(one)", "previous")).page, 9);
  assert.equal((await find("next", "next")).matches, 1);
  assert.deepEqual(await find(".*"), { error: "notFound" });
  assert.deepEqual(await find(" "), { error: "invalid" });
  assert.deepEqual(shown, [hits[0], hits[1], hits[0], hits[2], hits[1]]);
});

test("a cancelled search cannot scroll another PDF or return the previous document's text", async () => {
  const cursor = {};
  let live = true;
  const result = await voiceFind({ query: "proof" }, cursor, async () => {
    live = false;
    return [{ page: 3, snippet: "proof" }];
  }, () => assert.fail("stale jump"), () => live);
  assert.deepEqual(result, { error: "unavailable" });
  assert.deepEqual(cursor, {});
});
