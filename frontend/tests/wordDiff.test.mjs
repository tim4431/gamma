// The word diff's own helpers (src/shared/lib/wordDiff.js): where a mark
// may start and end so that it holds whole characters as a reader counts
// them, and which words of a text another keeps (a conflict card's
// attribution, collaboration/MergeResolver.jsx).
import assert from "node:assert/strict";
import { test } from "node:test";
import { characterEnd, characterStart, matched, tokens } from "../src/shared/lib/wordDiff.js";

test("a mark moved to a character's edge never starts or ends inside an emoji, a flag or a letter with its marks", () => {
  // Each text with the offsets between its characters.
  const cases = [
    ["a😀😁b", [0, 1, 3, 5, 6], "two emoji sharing a high surrogate"],
    ["x👨‍👩‍👧y", [0, 1, 9, 10], "a family joined by ZWJ"],
    ["a🇫🇷b", [0, 1, 5, 6], "a flag"],
    ["👍🏽!", [0, 4, 5], "an emoji with its skin tone"],
    ["cafés", [0, 1, 2, 3, 5, 6], "a combining accent"],
    ["각a", [0, 3, 4], "Hangul written as separate jamo"],
    ["क्षि ", [0, 4, 5], "a Devanagari conjunct with its vowel sign"],
  ];
  for (const [text, breaks, what] of cases) {
    for (let x = -1; x <= text.length + 1; x++) {
      const back = Math.max(0, ...breaks.filter((b) => b <= x));
      const on = Math.min(text.length, ...breaks.filter((b) => b >= x));
      assert.equal(characterStart(text, x), back, `${what}: offset ${x} moved back`);
      assert.equal(characterEnd(text, x), on, `${what}: offset ${x} moved on`);
    }
  }
});

test("a conflict card's attribution keeps the words the other text has, and a long block costs its changes, not a table of every pair", () => {
  // The words of `text` that `other` lacks, as the card colours them.
  const unkept = (text, other) => {
    const words = tokens(text);
    return matched(words, tokens(other)).flatMap((kept, i) => (kept ? [] : [words[i]]));
  };
  assert.deepEqual(unkept("the cat sat", "the dog sat"), ["cat"]);
  assert.deepEqual(unkept("the big cat sat down", "the cat sat"), ["big", " ", " ", "down"]);
  assert.deepEqual(unkept("one two", ""), ["one", " ", "two"]);
  assert.deepEqual(matched([], tokens("a")), []);
  const words = Array.from({ length: 15000 }, (_, i) => `w${i % 97}`);
  const other = words.slice();
  other[0] = "first";
  other[14999] = "last";
  const started = performance.now();
  assert.deepEqual(unkept(words.join(" "), other.join(" ")), [words[0], words[14999]]);
  assert.ok(performance.now() - started < 1000, "well under a second");
});
