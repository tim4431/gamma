// Rendered Markdown back to its source, for a copy of what a person selected
// in a note, a comment, a text box, the backlinks or a chat reply. A copy of
// rendered text would hold the plain characters: **bold**, *italics*,
// `code`, links and list markers all gone, and every symbol of a formula
// twice (KaTeX draws it and keeps a hidden MathML copy). The selection is
// serialized back to Markdown for text/plain, so a paste into a note or any
// editor keeps the formatting, and the formatted fragment stays as
// text/html for rich targets such as Word. A formula becomes its LaTeX
// source (KaTeX keeps it in an <annotation encoding="application/x-tex">),
// whole even when the selection starts or ends inside it.
import { diagramFence } from "./diagramMarkdown.js";

export function fragmentToMarkdown(node, ctx = {}) {
  if (node.nodeType === Node.TEXT_NODE) {
    return ctx.pre ? node.textContent : node.textContent.replace(/\s+/g, " ");
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const el = node;
  if (el.hasAttribute("data-markdown-copy-ignore")) return "";
  if (el.hasAttribute("data-diagram-source")) return `\n\n${diagramFence(el.dataset.diagramKind, el.dataset.diagramSource)}\n\n`;
  // An @ mention chip copies as its text ("@2026-10-09"), not its label ("@Today").
  if (el.hasAttribute("data-mention")) return el.getAttribute("data-mention");
  if (el.classList.contains("katex-display")) {
    const tex = el.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
    return tex != null ? `\n\n$$\n${tex.trim()}\n$$\n\n` : el.textContent;
  }
  if (el.classList.contains("katex")) {
    const tex = el.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
    return tex != null ? `$${tex.trim()}$` : el.textContent;
  }
  const kids = (c = ctx) => Array.from(el.childNodes).map((n) => fragmentToMarkdown(n, c)).join("");
  // Inline markers hug the text: whitespace at the edges of <strong>bold </strong>
  // must stay outside the ** or the markdown doesn't parse back.
  const wrap = (marker, close = marker) => {
    const raw = kids();
    const inner = raw.trim();
    return inner ? `${raw.match(/^\s*/)[0]}${marker}${inner}${close}${raw.match(/\s*$/)[0]}` : raw;
  };
  switch (el.tagName) {
    case "STRONG": case "B": return wrap("**");
    case "EM": case "I": return wrap("*");
    case "DEL": case "S": return wrap("~~");
    // A note's underline is the tag itself (editor/mdMarks.js).
    case "U": return wrap("<u>", "</u>");
    case "CODE": return ctx.pre ? el.textContent : `\`${el.textContent}\``;
    case "PRE": return `\n\n\`\`\`\n${el.textContent.replace(/\n$/, "")}\n\`\`\`\n\n`;
    case "A": {
      const href = el.getAttribute("href") || "";
      if (href.startsWith("blockref:")) return `[[${href.slice(9)}]]`; // note ref chips round-trip
      const inner = kids().trim();
      return href ? `[${inner || href}](${href})` : inner;
    }
    case "IMG": return `![${el.getAttribute("alt") || ""}](${el.getAttribute("src") || ""})`;
    case "BR": return "\n";
    case "HR": return "\n\n---\n\n";
    // A heading or a list item the selection only touches (a triple click
    // ends it at the start of the next block) copies as nothing, not as a
    // bare "## " or "- ".
    case "H1": case "H2": case "H3": case "H4": case "H5": case "H6": {
      const inner = kids().trim();
      return inner ? `\n\n${"#".repeat(Number(el.tagName[1]))} ${inner}\n\n` : "";
    }
    case "UL": case "OL": {
      const indent = "  ".repeat(ctx.listDepth || 0);
      const items = Array.from(el.children).filter((c) => c.tagName === "LI").map((li, i) => {
        const marker = el.tagName === "OL" ? `${(Number(el.getAttribute("start")) || 1) + i}. ` : "- ";
        const inner = Array.from(li.childNodes)
          .map((n) => fragmentToMarkdown(n, { ...ctx, listDepth: (ctx.listDepth || 0) + 1 }))
          .join("").replace(/^\n+|\n+$/g, "");
        return inner.trim() ? `${indent}${marker}${inner.replace(/\n+/g, "\n").replace(/\n/g, `\n${indent}  `)}` : "";
      }).filter(Boolean);
      return items.length ? `\n\n${items.join("\n")}\n\n` : "";
    }
    case "BLOCKQUOTE":
      return `\n\n${kids().trim().split("\n").map((l) => `> ${l}`).join("\n")}\n\n`;
    case "TABLE": {
      const rows = Array.from(el.querySelectorAll("tr")).map((tr) =>
        `| ${Array.from(tr.children).map((td) => kidsOf(td).trim().replace(/\|/g, "\\|") || " ").join(" | ")} |`);
      function kidsOf(td) { return Array.from(td.childNodes).map((n) => fragmentToMarkdown(n, ctx)).join(""); }
      if (!rows.length) return "";
      const cols = el.querySelector("tr")?.children.length || 1;
      rows.splice(1, 0, `| ${Array(cols).fill("---").join(" | ")} |`);
      return `\n\n${rows.join("\n")}\n\n`;
    }
    case "P": case "DIV": case "LI": return `\n\n${kids().trim()}\n\n`;
    default: return kids();
  }
}

// Rendered nodes as the Markdown a copy puts on the clipboard: blocks a
// blank line apart, never a line of spaces between them (the whitespace
// between two block elements), no blank lines at the ends.
export function nodesToMarkdown(nodes) {
  return Array.from(nodes).map((n) => fragmentToMarkdown(n)).join("")
    .replace(/\n[ \t]+(?=\n)/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

// A formula is copied whole or not at all: an end of the range inside one
// moves to its edge (KaTeX's copy-tex rule), on a copy of the range, so the
// person's selection stays as it is. The TeX is in the formula's hidden
// MathML, ahead of what is drawn, so a range that starts in the drawing
// would clone none of it and copy the drawn glyphs ("q)：与当前" for
// "$f^{(eq)}$：与当前"). An end in that hidden MathML has nothing of the
// formula drawn before it (a drag that stops at the formula's left edge),
// so it moves out ahead of the formula instead.
function wholeFormulas(range) {
  const elementOf = (node) => (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement);
  const formulaAt = (node) => {
    const math = elementOf(node)?.closest(".katex");
    return math ? math.closest(".katex-display") || math : null;
  };
  const start = formulaAt(range.startContainer), end = formulaAt(range.endContainer);
  if (!start && !end) return range;
  const whole = range.cloneRange();
  if (start) whole.setStartBefore(start);
  if (end && elementOf(range.endContainer).closest(".katex-mathml")) whole.setEndBefore(end);
  else if (end) whole.setEndAfter(end);
  return whole;
}

// A selection of rendered Markdown (`from`: a Selection, the document's by
// default, or one Range) as a copy puts it on the clipboard: `md` its
// Markdown source (text/plain), `html` the fragment without what is marked
// data-markdown-copy-ignore (text/html). Both "" for an empty selection.
export function selectionMarkdown(from = window.getSelection()) {
  const ranges = !from ? [] : typeof from.cloneContents === "function" ? [from]
    : from.isCollapsed ? [] : Array.from({ length: from.rangeCount }, (_, i) => from.getRangeAt(i));
  if (!ranges.length || ranges.every((r) => r.collapsed)) return { md: "", html: "" };
  const holder = document.createElement("div");
  for (const range of ranges) holder.appendChild(wholeFormulas(range).cloneContents());
  const md = nodesToMarkdown(holder.childNodes);
  holder.querySelectorAll("[data-markdown-copy-ignore]").forEach((el) => el.remove());
  return { md, html: holder.innerHTML };
}

// A copy event's handler for rendered Markdown: what selectionMarkdown makes.
// Put on the element that holds the rendered text.
export function handleMarkdownCopy(e) {
  // A copy something inside already made stays: a synced block's editor puts
  // its source on the clipboard (and remembers it, editor/sourceCopy.js).
  if (e.defaultPrevented || !e.clipboardData) return;
  const { md, html } = selectionMarkdown();
  if (!md) return;
  e.preventDefault();
  e.clipboardData.setData("text/plain", md);
  e.clipboardData.setData("text/html", html);
}
