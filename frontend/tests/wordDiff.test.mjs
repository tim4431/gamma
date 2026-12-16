// The word diff's own helpers (src/shared/lib/wordDiff.js): where a mark
// may start and end so that it holds whole characters as a reader counts
// them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { characterEnd, characterStart } from "../src/shared/lib/wordDiff.js";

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
