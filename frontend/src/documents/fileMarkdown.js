// Live Markdown in a file. A README can mix HTML with Markdown and point
// to pictures beside it. Only widgets on screen parse HTML or ask for a
// path. CodeMirror continues to own the source, including line breaks.
import { WidgetType } from "@codemirror/view";
import { escapedAt } from "../editor/latexInput.js";
import { MD_LINK_RE } from "../editor/linkEdit.js";
import { markdownLive } from "../editor/liveMarkdown.js";
import { placeCaretInside } from "../editor/liveWidgets.js";
import { isRelativeHref } from "../explorer/workPaths.js";
import { documentFileUrl, pageDocument } from "./pageDocument.js";

// This scan only finds the edges to fold. The notes' HTML parser and
// sanitizer read the actual markup in MarkdownPreview. Leave incomplete pairs open
// for editing, even when they contain a complete image or another pair.
const TAG = /<!--|<(\/?)([a-z][a-z0-9]*)(?=[\s>]|\/>)(?:[^<>"']|"[^"]*"|'[^']*')*>/gi;
const BLOCK = /^(?:p|div|h[1-6]|ul|ol|li|blockquote|pre|table|hr)$/;
const INLINE = /^(?:b|strong|i|em|a|s|del|ins|sub|sup|kbd|code|mark|img|br)$/;
const VOID = /^(?:img|br|hr)$/;

function htmlRanges(text) {
  const ranges = [], stack = [];
  const tokens = new RegExp(TAG);
  let tag;
  while ((tag = tokens.exec(text))) {
    const from = tag.index;
    if (escapedAt(text, from)) continue;
    if (!tag[2]) {
      const end = text.indexOf("-->", tokens.lastIndex);
      if (end < 0) break;
      tokens.lastIndex = end + 3;
      ranges.push({ from, to: tokens.lastIndex, comment: true });
      continue;
    }
    const name = tag[2].toLowerCase(), to = tokens.lastIndex;
    if (VOID.test(name)) {
      if (!tag[1]) ranges.push({ from, to, block: BLOCK.test(name) });
    } else if (BLOCK.test(name) || INLINE.test(name)) {
      if (!tag[1]) stack.push({ name, from, index: ranges.length });
      else if (stack.at(-1)?.name === name) {
        const start = stack.pop();
        ranges.length = start.index;
        ranges.push({ from: start.from, to, block: BLOCK.test(name) });
      }
    }
  }
  return ranges;
}

// Scan only the gaps between code and math. A literal <img> in a code
// example must never fetch anything. In a closed HTML element its HTML
// owns the entire range, including any Markdown-looking attribute.
function* objects(text, hidden) {
  if (!text.includes("<") && !text.includes("![")) return;
  let at = 0;
  for (const span of [...hidden, { from: text.length }]) {
    const part = text.slice(at, span.from);
    const ranges = part.includes("<") ? htmlRanges(part) : [];
    if (part.includes("![")) {
      let i = 0;
      for (const m of part.matchAll(MD_LINK_RE)) {
        if (!m[1] || escapedAt(part, m.index)) continue;
        while (i < ranges.length && ranges[i].to <= m.index) i++;
        const end = m.index + m[0].length;
        if (i < ranges.length && ranges[i].from < end) continue;
        yield { type: "object", kind: "fileHtml", reveal: "inside", from: at + m.index, to: at + end, source: m[0] };
      }
    }
    for (const range of ranges) {
      yield { ...range, type: "object", kind: "fileHtml", reveal: "inside",
        from: at + range.from, to: at + range.to, source: part.slice(range.from, range.to) };
    }
    at = span.to;
  }
}

// Never give an untrusted src to the browser. Resolve it through the
// current work folder and its share scope, just as a note's PathLink
// does. Coalesce concurrent requests for the same picture in this file.
export function filePictures(resolve, asset) {
  const pending = new Map();
  return (path) => {
    if (!resolve || !isRelativeHref(path)) return Promise.resolve("");
    if (!pending.has(path)) {
      pending.set(path, resolve(path).then((rows) => {
        const doc = rows.length === 1 && pageDocument(rows[0]);
        return doc?.format === "image" ? documentFileUrl(doc, { asset }) : "";
      }).catch(() => "").finally(() => pending.delete(path)));
    }
    return pending.get(path);
  };
}

// As for tables in BlockCmEditor, the host mounts React only for visible
// widgets. A file click always edits the original Markdown at this spot.
const cleanups = new WeakMap();
class FileMarkdownWidget extends WidgetType {
  constructor(piece, mount) {
    super();
    this.piece = piece;
    this.mount = mount;
  }
  eq(other) { return this.piece.source === other.piece.source && this.mount === other.mount; }
  toDOM(view) {
    const box = document.createElement("span");
    const { source, block, kind, comment } = this.piece;
    box.className = kind === "table" ? "cmFileTable cmFileBlock blockRendered" : "cmFileHtml" + (block ? " cmFileBlock" : "");
    box.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      placeCaretInside(view, box, 1);
    });
    if (comment) {
      box.textContent = "…";
      box.title = source;
    } else {
      const unmount = this.mount(box, this.piece);
      const resize = new ResizeObserver(() => view.requestMeasure());
      resize.observe(box);
      cleanups.set(box, () => { resize.disconnect(); unmount(); });
    }
    return box;
  }
  destroy(box) { cleanups.get(box)?.(); }
}

export function fileMarkdown(mount) {
  const widget = (piece) => new FileMarkdownWidget(piece, mount);
  return { ...markdownLive({ objects, tables: true }), widgets: { fileHtml: widget, table: widget } };
}
