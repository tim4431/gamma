import { normalizeChars } from "../shared/lib/textnorm.js";

// A search match in pageStr maps directly back to pdf.js runs and offsets.
// Like RegExp indices, offsets here count UTF-16 code units. A PDF line
// break or a space added between touching runs has no source run (-1).
export function pageSearchText(items) {
  const starts = [];
  let raw = "";
  items.forEach((item, i) => {
    starts.push(raw.length);
    const text = item.str || "";
    raw += text;
    if (item.hasEOL) raw += "\n";
    else if (text && !/\s$/.test(text) && items[i + 1]?.str && !/^\s/.test(items[i + 1].str)) raw += " ";
  });
  const { norm: pageStr, src } = normalizeChars(raw);
  // A whole book stays in memory. Keep just the two coordinates, using
  // signed 16-bit indices on pages where both fit (including the -1).
  const Index = Math.max(items.length, raw.length) <= 32768 ? Int16Array : Int32Array;
  const it = new Index(src.length), off = new Index(src.length);
  // Source positions never go backwards, even across a folded ligature.
  let run = 0;
  for (let i = 0; i < src.length; i++) {
    while (run + 1 < starts.length && starts[run + 1] <= src[i]) run++;
    const offset = src[i] - starts[run];
    if (offset < (items[run].str || "").length) {
      it[i] = run;
      off[i] = offset;
    } else it[i] = -1;
  }
  return { pageStr, it, off };
}
