// What only a note's editor draws (BlockCmEditor.jsx): [[page link]] and
// ![[embed]] chips, @ mentions, pictures and tables as the rendered view
// draws them, and web link chips (editorLinks.jsx linkChip). noteMarkdown(ctx)
// is the notes' language for the live renderer (liveRender.js): Markdown's
// (liveMarkdown.js markdownLive) with these drawn. Kept apart from
// liveMarkdown.js, which node loads without the browser's modules these reach.
// `ctx` is the editor's context, read as each widget is made: `labels` so
// freshly resolved ref labels show up on the next rebuild, `objectDrag` the
// row's drag hook for the object widgets, `tableCell` its hook for a cell
// click, `mountTable` / `unmountTable` the table portals, `linkCtx` the link
// cards' context and `pressLink` a link chip's press.
import { WidgetType } from "@codemirror/view";
import { assetUrl } from "../shared/lib/utils";
import { menuPress } from "../shared/ui/press.js";
import { linkChip } from "./editorLinks.jsx";
import { markdownLive } from "./liveMarkdown.js";
import { placeCaretInside } from "./liveWidgets.js";
import { mentionChipClass } from "./mentions.js";
import { refTargetTitle } from "./refLabels.js";

class RefChipWidget extends WidgetType {
  constructor(label, embed, trashed, title) {
    super();
    this.label = label;
    this.embed = embed; // ![[id]] transclusion — chip in the editor, card when rendered
    this.trashed = trashed; // its page is in Recently deleted: the label is that page's title
    this.title = title; // a [[id|words]]'s: what the words name
  }
  eq(other) {
    return other.label === this.label && other.embed === this.embed && other.trashed === this.trashed
      && other.title === this.title;
  }
  toDOM(view) {
    const span = document.createElement("span");
    span.className = "blockRefChip cmRefChip" + (this.embed ? " cmEmbedChip" : "") + (this.trashed ? " trashedRef" : "");
    if (this.title) span.title = this.title;
    span.textContent = (this.embed ? "⧉ " : "") + this.label;
    span.addEventListener("mousedown", (e) => {
      e.preventDefault();
      placeCaretInside(view, span, this.embed ? 3 : 2);
    });
    return span;
  }
}

// An @ mention (MentionMenu.jsx mentionChip: the rendered view's chip); a
// press drops the caret just after the "@", which shows the source.
class MentionChipWidget extends WidgetType {
  constructor(chip) {
    super();
    this.chip = chip;
  }
  eq(other) { return mentionChipClass(other.chip) === mentionChipClass(this.chip) && other.chip.text === this.chip.text; }
  toDOM(view) {
    const span = document.createElement("span");
    span.className = `${mentionChipClass(this.chip)} cmMentionChip`;
    span.title = this.chip.title;
    span.textContent = this.chip.text;
    span.addEventListener("mousedown", (e) => {
      e.preventDefault();
      placeCaretInside(view, span, 1);
    });
    return span;
  }
}

// The drag data type an object drag carries (set by BlockRow's dragStart
// action), so an editor can tell it from a text drag.
export const OBJECT_DRAG_TYPE = "application/x-gamma-object";

// The object behaviour the image and table widgets share (the editor's
// counterpart of the rendered view's MdObject frame): a click puts the caret
// after the object, a right-click or a held finger (press.js) drops it
// inside so the source expands ("Edit markdown source"), and the widget is a
// drag source — ctx.objectDrag (BlockRow's object action) publishes it for
// App's block drop handlers, so a picture or table can be dragged to another
// block while its own block is being edited. The mousedown is left to the
// browser: preventing it would cancel the native drag. A click on a table's
// cell, where the editor's owner edits cells (ctx.tableCell, a note row's),
// is a click away from the editor onto that cell: the owner is told which,
// and where in it (`at`, from the cell's corner), and the editor blurs, so
// the rendered table opens the cell's field with the caret there, where a
// drag selects the table's text. (Here a drag moves the table: the editor
// keeps no selection inside a widget, it draws its own.)
function objectWidget(view, el, { kind, idx, length, ctx }) {
  el.dataset.kind = kind;
  el.dataset.idx = idx;
  el.draggable = idx >= 0;
  el.addEventListener("click", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const cell = kind === "table" && ctx.tableCell ? e.target.closest?.("td, th") : null;
    if (cell) {
      const r = cell.getBoundingClientRect();
      ctx.tableCell(idx, { row: cell.closest("tr").rowIndex, col: cell.cellIndex, at: { dx: e.clientX - r.left, dy: e.clientY - r.top } });
      view.contentDOM.blur();
      return;
    }
    const pos = view.posAtDOM(el);
    view.dispatch({ selection: { anchor: pos + length } });
    view.focus();
  });
  const press = menuPress((e) => { e.preventDefault(); placeCaretInside(view, el, 1); });
  el.dataset.press = press["data-press"];
  el.addEventListener("contextmenu", press.onContextMenu);
  el.addEventListener("pointerdown", press.onPointerDown);
  el.addEventListener("dragstart", (e) => {
    e.stopPropagation();
    if (idx < 0 || !ctx.objectDrag) { e.preventDefault(); return; }
    ctx.objectDrag(kind, idx, "start", e);
  });
  el.addEventListener("dragend", (e) => ctx.objectDrag?.(kind, idx, "end", e));
  return el;
}

// An `![alt](url)` shows the picture (sized like the rendered view, alt as
// its caption) unless a selection reaches inside the span; a right-click or
// a held finger drops the caret into the alt text so the source expands.
// The upload URL gets the workspace / share token like the rendered view's
// <img> — the browser fetches it without the API header.
class ImageWidget extends WidgetType {
  constructor(url, alt, width, idx, length, ctx) {
    super();
    this.url = url;
    this.alt = alt;
    this.width = width;
    this.idx = idx;
    this.length = length;
    this.ctx = ctx;
  }
  eq(other) {
    return other.url === this.url && other.alt === this.alt && other.width === this.width
      && other.idx === this.idx && other.length === this.length;
  }
  toDOM(view) {
    const span = document.createElement("span");
    span.className = "cmImgWidget";
    const img = document.createElement("img");
    img.className = "mdImg";
    img.src = assetUrl(this.url);
    img.alt = this.alt;
    if (this.width) img.width = this.width;
    img.draggable = false;
    // The line grows when the picture arrives: re-measure so the caret and
    // the row's layout follow.
    img.addEventListener("load", () => view.requestMeasure());
    span.appendChild(img);
    if (this.alt) {
      const cap = document.createElement("span");
      cap.className = "mdImgCaption";
      cap.textContent = this.alt;
      span.appendChild(cap);
    }
    return objectWidget(view, span, { kind: "image", idx: this.idx, length: this.length, ctx: this.ctx });
  }
}

// A GFM table as the rendered view draws it — its links chips, its pictures
// and math drawn — so opening the editor changes neither its width nor its
// height: the editor mounts the owner's `renderTable` into the box as a
// portal (BlockCmEditor's tables), which reads the app's contexts as the
// rendered view does. The same object rules as the picture: it stays a
// table while the caret steps past it, a right-click or a held finger shows
// the source, and it can be dragged to another block.
// Cells are edited in the rendered view, never as raw text (MdTools'
// TableCellField, an editor like this one over the cell): in a note row a
// click on one closes the editor onto it (objectWidget).
const tableResizes = new WeakMap(); // box → its ResizeObserver
class TableWidget extends WidgetType {
  constructor(source, idx, ctx) {
    super();
    this.source = source;
    this.idx = idx;
    this.ctx = ctx;
  }
  eq(other) { return other.source === this.source && other.idx === this.idx; }
  toDOM(view) {
    const box = document.createElement("div");
    box.className = "cmTableWidget";
    this.ctx.mountTable(box, this.source);
    // The line grows as the portal draws the table and its pictures arrive.
    const resize = new ResizeObserver(() => view.requestMeasure());
    resize.observe(box);
    tableResizes.set(box, resize);
    return objectWidget(view, box, { kind: "table", idx: this.idx, length: this.source.length, ctx: this.ctx });
  }
  destroy(box) {
    tableResizes.get(box)?.disconnect();
    this.ctx.unmountTable(box);
  }
  ignoreEvent() { return true; }
}

export function noteMarkdown(ctx) {
  return {
    ...markdownLive({ note: ctx }),
    widgets: {
      ref(p) {
        const ref = ctx.labels?.[p.id];
        const label = p.words || ref?.content || ref?.trashed?.title || p.id;
        return new RefChipWidget(label, p.embed, !!ref?.trashed, p.words && ref ? refTargetTitle(ref) : undefined);
      },
      mention: (p) => new MentionChipWidget(p.chip),
      image: (p) => new ImageWidget(p.url, p.alt, p.width, p.idx, p.length, ctx),
      table: (p) => new TableWidget(p.source, p.idx, ctx),
      weblink: (p) => linkChip(p.span, ctx),
    },
  };
}
