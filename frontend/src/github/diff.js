import { wordDiff } from "../shared/lib/wordDiff.js";

// Pair a contiguous replacement line by line. Keep the actual unified
// patch intact, including signs, context, hunk headers and EOF markers.
export function diffLines(patch) {
  const lines = patch.split("\n").slice(2);
  if (lines.at(-1) === "") lines.pop();
  const rows = lines.map((line) => ({ sign: line[0], text: line.slice(1) }));
  let budget = 40000;
  for (let i = 0; i < rows.length && budget > 0; i++) {
    if (rows[i].sign !== "-") continue;
    let first = i, next = i;
    while (rows[next]?.sign === "-") next++;
    i = next - 1;
    while (first <= i && rows[next]?.sign === "+" && budget > 0) {
      const a = rows[first++], b = rows[next++];
      const size = a.text.length + b.text.length;
      if (size > 4096) continue;
      budget -= size;
      const words = wordDiff(a.text, b.text);
      if (words.some((w) => w.tag === "same" && w.text.trim())) {
        a.words = words.filter((w) => w.tag !== "add");
        b.words = words.filter((w) => w.tag !== "del");
      }
    }
  }
  let part = 0;
  for (const row of rows) {
    if (row.sign === "@") row.part = part++;
  }
  return rows;
}
