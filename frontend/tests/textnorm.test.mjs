// The search normalization mirror against the cases the backend runs too
// (tests/shared/textnorm.json at the repository root).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { pageSearchText } from "../src/pdf/pageChars.js";
import { buildSearchRegex, charEnd, normalizeChars, normalizeQuery } from "../src/shared/lib/textnorm.js";

const shared = JSON.parse(await readFile(new URL("../../tests/shared/textnorm.json", import.meta.url), "utf8"));

test("normalizeQuery matches normalize_text on every query-shaped case", () => {
  for (const c of shared.normalize) {
    if (c.hyphen_break) continue; // a query box has no line breaks
    assert.equal(normalizeQuery(c.input), c.output, c.note);
  }
});

test("normalizeChars matches normalize_text on every case and maps back to the source", () => {
  for (const c of shared.normalize) {
    const { norm, src } = normalizeChars(c.input);
    assert.equal(norm, c.output, c.note);
    assert.equal(src.length, norm.length, c.note);
    for (let i = 1; i < src.length; i++) assert.ok(src[i] >= src[i - 1], `${c.note}: source indices stay in order`);
  }
  // A folded ligature's letters all point at the one source character.
  const { norm, src } = normalizeChars("eﬃcient");
  assert.equal(norm, "efficient");
  assert.deepEqual(src.slice(1, 4), [1, 1, 1]);
});

test("PDF search maps folded words and numbers back to the characters to highlight", () => {
  const { pageStr, it, off } = pageSearchText([
    { str: "🔎 ﬁn-", hasEOL: true }, { str: "ish" }, { str: "3,000" },
  ]);
  assert.equal(pageStr, "🔎 finish 3000");
  const word = pageStr.indexOf("finish");
  assert.deepEqual([...it.slice(word, word + 6)], [0, 0, 0, 1, 1, 1]);
  assert.deepEqual([...off.slice(word, word + 6)], [3, 3, 4, 0, 1, 2]);
  assert.equal(it[word + 6], -1); // the inserted space paints no rectangle
  assert.deepEqual([...off.slice(-4)], [0, 2, 3, 4]);
});

test("a normalized non-BMP character keeps both UTF-16 positions on the same glyph", () => {
  const { pageStr, it, off } = pageSearchText([{ str: "\ufa6cx" }, { str: "y" }]);
  assert.equal(pageStr, "\u{242ee}x y");
  assert.deepEqual([...it], [0, 0, 0, -1, 1]);
  assert.deepEqual([...off], [0, 0, 1, 0, 0]);
});

test("PDF search folds a non-BMP digit without shifting the following highlights", () => {
  const str = "a𝟠x🔎";
  const { pageStr, it, off } = pageSearchText([{ str }, { str: "y" }]);
  assert.equal(pageStr, "a8x🔎 y");
  assert.deepEqual([...it], [0, 0, 0, 0, 0, -1, 1]);
  assert.deepEqual([...off], [0, 1, 3, 4, 4, 0, 0]);
  assert.equal(str.slice(off[1], charEnd(str, off[1])), "𝟠");
});

test("a long PDF line or many empty runs cannot wrap a match back to the start", () => {
  const line = pageSearchText([{ str: "x".repeat(40000) + "y" }]);
  assert.equal(line.off[line.pageStr.indexOf("y")], 40000);
  const page = pageSearchText([...Array(40000).fill({ str: "" }), { str: "y" }]);
  assert.equal(page.it[0], 40000);
});

test("buildSearchRegex matches fuzzy_pattern on every case", () => {
  for (const c of shared.fuzzy) {
    const re = buildSearchRegex(c.query, { caseSensitive: !!c.case, wholeWord: !!c.whole });
    if ("pattern" in c && c.pattern === null) { assert.equal(re, null, c.note); continue; }
    assert.ok(re, c.note);
    assert.equal(re.test(c.text), c.match, `${c.note}: ${re}`);
  }
});

test("a regex query is used as written", () => {
  assert.equal(buildSearchRegex("a.b", { regex: true }).test("axb"), true);
  assert.equal(buildSearchRegex("(", { regex: true }), null);
});
