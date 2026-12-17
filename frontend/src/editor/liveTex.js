// LaTeX for the live renderer (liveRender.js): a .tex file's formulas drawn
// with KaTeX and its text commands drawn as the notes draw theirs
// (docs/dev/latex_editing.md "The LaTeX language"). Pure, no CodeMirror:
// node loads it.
//
// texLive is the language, {structure, prose, widgets}.
// - texStructure(text) is one pass of a TeX tokenizer over the whole text.
//   It tells comments, control words and control symbols apart (so \$, \%
//   and the \\ of \\[2pt] open nothing) and counts brace depth. Math is $…$,
//   $$…$$, \(…\), \[…\] and the math environments; a $ inside a group deeper
//   than its opener's (\text{if $x>0$}) neither opens nor closes, and the }
//   closing the group a formula opened in ends it (>{$}c<{$}). A blank
//   line ends any math still open, as TeX allows no \par in math, so an
//   opener being typed pairs nothing past its paragraph. Nothing is read in
//   the zones: the preamble (before \begin{document}, when there is one),
//   verbatim-like environments, \verb and \lstinline, the argument of \url
//   and the address of \href. It collects the macro definitions, the list
//   items and the labels the \documentclass gives an enumerate.
// - texProse(structure, from, to, claimed) reads the text commands of the
//   lines from…to outside the claims and the comments: \textbf, \textit,
//   \emph, \underline, \texttt and \sout as marks, the sectioning commands
//   as heading lines (\paragraph and \subparagraph, which run into their
//   text, as a bold mark), \item as a bullet or an enumerate's label, and
//   \href and \url as links.
//
// A math piece carries, beside liveRender's {inner, display, tex}: `env`,
// its environment or null; `texAt`, the file offset of tex's first
// character, so an offset k into the body of `tex` is texAt + k in the
// file (katexSource); and `macros`, the file's table ({table, key}) to draw
// `tex` with. A marker piece of widget "label" draws `label` in \item's
// place (1., (a), i., A. in the standard classes: ENUM_LABELS).
import katex from "katex";

// The math environments, each to what KaTeX draws it as: numbered ones
// starred (KaTeX numbers by a CSS counter across the page, which would count
// only the formulas drawn), the ones KaTeX lacks as their nearest kin
// (eqnarray as darray, the array whose cells are in display style, as
// eqnarray's are), and displaymath and math as their body ("").
const MATH_ENVS = {
  equation: "equation*", "equation*": "equation*", align: "align*", "align*": "align*",
  gather: "gather*", "gather*": "gather*", multline: "gather*", "multline*": "gather*",
  flalign: "align*", "flalign*": "align*", alignat: "alignat*", "alignat*": "alignat*",
  eqnarray: "darray", "eqnarray*": "darray", displaymath: "", math: "",
};
const VERBATIM = new Set(["verbatim", "verbatim*", "Verbatim", "Verbatim*", "lstlisting", "minted", "comment",
  "filecontents", "filecontents*"]);
const LISTS = new Set(["itemize", "enumerate", "description"]);
// Another environment whose \item it holds (paralist's compactitem,
// enumitem's enumerate*, \begin{list}): its items stay as written, and an
// enumerate around it does not count them.
const OTHER_LIST = /enum|item|desc|list/i;
const DEFINERS = new Set(["newcommand", "renewcommand", "providecommand", "DeclareMathOperator", "def", "gdef", "let",
  "newenvironment", "renewenvironment"]);

const isLetter = (c) => (c >= 97 && c <= 122) || (c >= 65 && c <= 90);
const isBlank = (c) => c === 32 || c === 9;
const lineEnd = (text, i) => {
  const nl = text.indexOf("\n", i);
  return nl < 0 ? text.length : nl;
};
// Whether the line after the line break at nl is blank (or the text ends).
function blankAfter(text, nl) {
  let j = nl + 1;
  while (isBlank(text.charCodeAt(j))) j++;
  return j >= text.length || text.charCodeAt(j) === 10;
}
const skipBlanks = (text, i) => {
  while (isBlank(text.charCodeAt(i))) i++;
  return i;
};
// Past the blanks at i and one line break no blank line follows, which
// TeX reads as a space too: what may stand between a command's arguments
// (a blank line is \par).
const skipSpace = (text, i) => {
  i = skipBlanks(text, i);
  return text.charCodeAt(i) === 10 && !blankAfter(text, i) ? skipBlanks(text, i + 1) : i;
};

// The index past the group opening at i ({…}), or -1: none there, or it
// does not close before a blank line. A comment's braces do not count,
// except in a `literal` group (a URL's % is a character).
function groupEnd(text, i, literal = false) {
  if (text.charCodeAt(i) !== 123) return -1;
  let depth = 0;
  for (let k = i; k < text.length; k++) {
    const c = text.charCodeAt(k);
    if (c === 92) { if (text.charCodeAt(k + 1) !== 10) k++; continue; }
    if (c === 37 && !literal) { k = lineEnd(text, k) - 1; continue; }
    if (c === 10) { if (blankAfter(text, k)) return -1; continue; }
    if (c === 123) depth++;
    else if (c === 125 && --depth === 0) return k + 1;
  }
  return -1;
}

// The environment named at i ({name}, blanks before it allowed): {name,
// end}, or null.
function envAt(text, i) {
  const at = skipBlanks(text, i);
  if (text.charCodeAt(at) !== 123) return null;
  const close = text.indexOf("}", at);
  const name = close < 0 ? "" : text.slice(at + 1, close);
  return /^[A-Za-z@*]{1,40}$/.test(name) ? { name, end: close + 1 } : null;
}

// The end of \verb's or \lstinline's text (`i` past the command), or -1:
// its delimiter is missing on the line, where TeX reports an error.
function inlineCodeEnd(text, i, lst) {
  let k = i;
  if (text[k] === "*" && !lst) k++;
  if (lst && text[k] === "[") {
    const close = text.indexOf("]", k);
    if (close < 0 || close > lineEnd(text, k)) return -1;
    k = close + 1;
  }
  const d = text[k];
  if (!d || /[\sA-Za-z*]/.test(d)) return -1;
  const end = text.indexOf(d === "{" && lst ? "}" : d, k + 1);
  return end > 0 && end < lineEnd(text, k) ? end + 1 : -1;
}

// A macro definition at i (`name` the command, `j` past it): {end, def},
// def null for one the table skips (an optional argument, delimited
// parameters, an environment) but whose extent is still claimed; or null
// when it is none. def is {kind, name, n, body, star} or, for \let,
// {kind, name, target}. Its parts may stand apart as TeX reads them: past
// blanks and one line break (skipSpace), as after the name of a \def
// (`\def\RR {…}`), but for a \def's parameters and its body, where a
// space is a delimiter.
function definitionAt(text, name, i, j) {
  const csAt = (k) => {
    if (text.charCodeAt(k) !== 92) return null;
    let m = k + 1;
    while (isLetter(text.charCodeAt(m))) m++;
    if (m === k + 1 && m < text.length && text.charCodeAt(m) !== 10) m++; // a control symbol
    return m > k + 1 ? { cs: text.slice(k, m), end: m } : null;
  };
  if (name === "let") {
    const a = csAt(skipSpace(text, j));
    if (!a) return null;
    let k = skipSpace(text, a.end);
    if (text[k] === "=") k = skipSpace(text, k + 1);
    const b = csAt(k);
    return b ? { end: b.end, def: { kind: "let", name: a.cs, target: b.cs } } : null;
  }
  if (name === "def" || name === "gdef") {
    const a = csAt(skipSpace(text, j));
    if (!a || !/^\\[A-Za-z]+$/.test(a.cs)) return null;
    let k = skipSpace(text, a.end), n = 0;
    while (text[k] === "#" && text[k + 1] === String(n + 1)) { n++; k += 2; }
    if (text[k] === "{") {
      const end = groupEnd(text, k);
      return end < 0 ? null : { end, def: { kind: "def", name: a.cs, n, body: text.slice(k + 1, end - 1) } };
    }
    // delimited parameters (\def\a#1.{…}): claimed, not drawn
    const open = text.indexOf("{", k);
    const end = open < 0 || open > lineEnd(text, k) ? -1 : groupEnd(text, open);
    return end < 0 ? null : { end, def: null };
  }
  let k = skipSpace(text, j);
  const star = text[k] === "*";
  if (star) k = skipSpace(text, k + 1);
  let cs;
  if (text[k] === "{") {
    const end = groupEnd(text, k);
    if (end < 0) return null;
    cs = text.slice(k + 1, end - 1).trim();
    k = end;
  } else {
    const a = csAt(k);
    if (!a) return null;
    cs = a.cs;
    k = a.end;
  }
  const environment = name.endsWith("environment");
  if (environment ? !/^[A-Za-z@*]+$/.test(cs) : !/^\\[A-Za-z@]+$/.test(cs)) return null;
  k = skipSpace(text, k);
  let n = 0, optional = false;
  if (name !== "DeclareMathOperator") {
    const count = /^\[\s*(\d)\s*\]/.exec(text.slice(k, k + 8));
    if (count) { n = Number(count[1]); k = skipSpace(text, k + count[0].length); }
    if (text[k] === "[") {
      optional = true;
      let depth = 0;
      for (; k < text.length; k++) {
        if (text[k] === "{") depth++;
        else if (text[k] === "}") depth--;
        else if (text[k] === "]" && depth === 0) break;
        else if (text[k] === "\n" && blankAfter(text, k)) return null;
      }
      k = skipSpace(text, k + 1);
    }
  }
  let end = groupEnd(text, k);
  if (end < 0) return null;
  const body = text.slice(k + 1, end - 1);
  if (environment) {
    end = groupEnd(text, skipSpace(text, end));
    return end < 0 ? null : { end, def: null };
  }
  return { end, def: optional ? null : { kind: name, name: cs, n, body, star } };
}

// Whether the file sets its own enumerate labels or counters (enumi to
// enumiv, enumitem's \setlist[enumerate]): its \item labels cannot be told.
const OWN_ENUM_LABELS = /enum(?:i{1,3}|iv)(?![A-Za-z])|\\setlist\s*\[[^\]]*enumerate/;

export function texStructure(text) {
  const n = text.length;
  const pieces = [], claimed = [], opens = [], items = [], defs = [];
  const lists = []; // open list environments: {name, kind, count, own}
  let o = null; // the open math: {from, kind, env, body, depth}
  let depth = 0, documentSeen = false, documentClass = null;

  const display = (m) => m.kind === "$$" || m.kind === "\\[" || (m.kind === "env" && m.env !== "math");
  const close = (to, innerTo) => {
    claimed.push([o.from, to]);
    // an empty formula would draw as nothing in its source's place
    if (/\S/.test(text.slice(o.body, innerTo))) {
      pieces.push({ type: "math", from: o.from, to, reveal: "math", inner: [o.body, innerTo], display: display(o), env: o.env || null });
    }
    o = null;
  };
  const endOpen = (at) => {
    claimed.push([o.from, at]);
    opens.push({ from: o.from, to: at, inner: [o.body, at], display: display(o), env: o.env || null });
    o = null;
  };
  // \begin{document}: what came before is the preamble, a zone; only its
  // macro definitions are kept.
  const documentStarts = (end) => {
    documentSeen = true;
    pieces.length = claimed.length = opens.length = items.length = lists.length = 0;
    o = null;
    claimed.push([0, end]);
    return end;
  };

  // A control word `name` at i (j past it), outside math or in it: where to
  // read on.
  const command = (name, i, j) => {
    if (name === "verb" || name === "lstinline") {
      const end = inlineCodeEnd(text, j, name === "lstinline");
      if (end < 0) return j;
      if (!o) claimed.push([i, end]);
      return end;
    }
    if (name === "begin" || name === "end") {
      const env = envAt(text, j);
      if (!env) return j;
      if (name === "begin" && env.name === "document" && !documentSeen) return documentStarts(env.end);
      if (o) {
        if (name === "end" && o.kind === "env" && o.env === env.name) close(env.end, i);
        return env.end;
      }
      if (name === "begin" && VERBATIM.has(env.name)) {
        const tag = `\\end{${env.name}}`;
        const at = text.indexOf(tag, env.end);
        const to = at < 0 ? n : at + tag.length;
        claimed.push([i, to]);
        return to;
      }
      if (name === "begin" && Object.hasOwn(MATH_ENVS, env.name)) {
        o = { from: i, kind: "env", env: env.name, body: env.end, depth };
        return env.end;
      }
      const kind = LISTS.has(env.name) ? env.name : OTHER_LIST.test(env.name) ? "other" : null;
      if (kind) {
        if (name === "begin") {
          const own = kind === "enumerate" && /^[ \t]*\n?[ \t]*\[/.test(text.slice(env.end, env.end + 80));
          lists.push({ name: env.name, kind, count: 0, own });
        } else {
          const at = lists.findLastIndex((l) => l.name === env.name);
          if (at >= 0) lists.length = at;
        }
      }
      return env.end;
    }
    if (o) return j;
    if (name === "url" || name === "href") {
      const end = groupEnd(text, j, true);
      if (end < 0) return j;
      claimed.push([j, end]);
      return end;
    }
    if (DEFINERS.has(name)) {
      const found = definitionAt(text, name, i, j);
      if (!found) return j;
      claimed.push([i, found.end]);
      if (found.def) defs.push(found.def);
      return found.end;
    }
    if (name === "documentclass" && documentClass == null) {
      let k = skipSpace(text, j);
      if (text[k] === "[") k = skipSpace(text, text.indexOf("]", k) + 1 || k);
      const end = groupEnd(text, k);
      if (end > 0) documentClass = text.slice(k + 1, end - 1).trim();
      return j;
    }
    if (name === "item") {
      // \item[label] stays as written (its [ may be on the next line), and
      // an enumerate does not count it
      if (text[skipSpace(text, j)] === "[") return j;
      const top = lists[lists.length - 1];
      const enumerate = top?.kind === "enumerate";
      if (enumerate) top.count++;
      items.push({
        from: i, to: j, kind: top?.kind || null, n: enumerate ? top.count : 0,
        depth: lists.filter((l) => l.kind === "enumerate").length, own: enumerate && top.own,
      });
    }
    return j;
  };

  for (let i = 0; i < n;) {
    const c = text.charCodeAt(i);
    if (c === 37) { i = lineEnd(text, i); continue; }
    if (c === 10) {
      if (o && blankAfter(text, i)) endOpen(i);
      i++;
      continue;
    }
    if (c === 123) { depth++; i++; continue; }
    if (c === 125) {
      // a group closing that the formula opened in ends it, as TeX
      // ("Extra }, or forgotten $"): array's >{$}c<{$} pairs no $ across
      // its braces
      depth--;
      if (o && depth < o.depth) endOpen(i);
      i++;
      continue;
    }
    if (c === 36) {
      const len = text.charCodeAt(i + 1) === 36 ? 2 : 1;
      if (!o) {
        o = { from: i, kind: len === 2 ? "$$" : "$", body: i + len, depth };
        i += len;
      } else if (depth === o.depth && o.kind === "$") {
        close(i + 1, i);
        i += 1;
      } else if (depth === o.depth && o.kind === "$$" && len === 2) {
        close(i + 2, i);
        i += 2;
      } else i += len;
      continue;
    }
    if (c !== 92) { i++; continue; }
    const next = text.charCodeAt(i + 1);
    if (!isLetter(next)) {
      // a backslash ending its line leaves the line break to count
      if (next === 10 || i + 1 >= n) { i++; continue; }
      const ch = text[i + 1];
      if (!o && (ch === "(" || ch === "[")) o = { from: i, kind: `\\${ch}`, body: i + 2, depth };
      else if (o && depth === o.depth && ((ch === ")" && o.kind === "\\(") || (ch === "]" && o.kind === "\\["))) close(i + 2, i);
      i += 2;
      continue;
    }
    let j = i + 2;
    while (j < n && isLetter(text.charCodeAt(j))) j++;
    i = command(text.slice(i + 1, j), i, j);
  }
  if (o) endOpen(n);

  // the labels the class draws (none told: its items as written), or the file's own
  const enumLabels = documentClass == null ? ENUM_LABELS.standard : ENUM_LABELS[CLASS_LABELS[documentClass]] || null;
  if (!enumLabels || OWN_ENUM_LABELS.test(text)) for (const item of items) if (item.kind === "enumerate") item.own = true;
  const macros = macroTable(defs);
  for (const p of pieces) Object.assign(p, katexSource(text, p), { macros });
  for (const p of opens) Object.assign(p, katexSource(text, p), { macros });
  const open = (pos) => opens.find((p) => p.from < pos && pos <= p.to) || null;
  return { text, pieces, claimed, open, items, macros, enumLabels };
}

// The source KaTeX draws a math piece from: its body, wrapped in what its
// environment is drawn as (MATH_ENVS). {tex, texAt}: texAt is the file
// offset of tex's first character, so an offset into tex's body (a lint
// error's) is texAt plus it in the file.
export function katexSource(text, piece) {
  const body = text.slice(piece.inner[0], piece.inner[1]);
  const env = piece.env ? MATH_ENVS[piece.env] : "";
  if (!env) return { tex: body, texAt: piece.inner[0] };
  const begin = env === "darray" ? "\\begin{darray}{rcl}" : `\\begin{${env}}`;
  return { tex: `${begin}${body}\\end{${env}}`, texAt: piece.inner[0] - begin.length };
}

// What every .tex file's formulas are drawn with, before its own macros:
// the commands papers use inside math, or in the macros they use there,
// that KaTeX lacks (\label, \qedhere, \intertext, \mbox, \displaybreak,
// \ensuremath, \xspace), and \eqref and \ref as LaTeX prints a reference
// it cannot resolve, (??) and ??: a key in text would fail on its _ or ^.
const BASE = [
  { kind: "newcommand", name: "\\label", n: 1, body: "" },
  { kind: "newcommand", name: "\\eqref", n: 1, body: "(\\text{??})" },
  { kind: "newcommand", name: "\\ref", n: 1, body: "\\text{??}" },
  { kind: "newcommand", name: "\\qedhere", n: 0, body: "" },
  { kind: "newcommand", name: "\\intertext", n: 1, body: "\\text{#1}" },
  { kind: "newcommand", name: "\\mbox", n: 1, body: "\\text{#1}" },
  { kind: "newcommand", name: "\\displaybreak", n: 0, body: "" },
  { kind: "newcommand", name: "\\ensuremath", n: 1, body: "#1" },
  { kind: "newcommand", name: "\\xspace", n: 0, body: "" },
];

// A 53-bit hash of a string, in base 36 (cyrb53).
function hash(s) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

// The tables made lately, by key: a file's are made again only when its
// definitions change.
const tables = new Map();
const TABLES_KEPT = 32;

// The KaTeX macro table of `defs` (texStructure's) after BASE: {table, key},
// the same object for the same definitions. KaTeX itself reads each one as
// a \gdef with its parameters spelled out, one per call, so the declared
// argument count holds (\newcommand{\ignore}[1]{} takes its argument), a
// built-in can be redefined (\R) and a definition KaTeX cannot read leaves
// the rest. \providecommand keeps a name already defined. The table's
// tokens lose their place in the definition's source, so an error inside
// an expansion has no position (latexLint.js underlines nothing rather
// than the formula's character at the definition's offset).
export function macroTable(defs) {
  const all = [...BASE, ...defs];
  const key = `tex:${hash(JSON.stringify(all))}`;
  let macros = tables.get(key);
  if (macros) {
    tables.delete(key);
    tables.set(key, macros);
    return macros;
  }
  const table = {};
  for (const d of all) {
    let source;
    if (d.kind === "let") source = `\\global\\let${d.name}${d.target}`;
    else if (d.kind === "DeclareMathOperator") source = `\\gdef${d.name}{\\operatorname${d.star ? "*" : ""}{${d.body}}}`;
    else if (d.kind === "providecommand" && Object.hasOwn(table, d.name)) continue;
    else source = `\\gdef${d.name}${Array.from({ length: d.n }, (_, k) => `#${k + 1}`).join("")}{${d.body}}`;
    try {
      katex.renderToString(source, { macros: table, throwOnError: false, strict: "ignore" });
    } catch {
      // an internal KaTeX error: this definition is left out
    }
  }
  for (const value of Object.values(table)) for (const token of value?.tokens || []) token.loc = undefined;
  macros = { table, key };
  tables.set(key, macros);
  if (tables.size > TABLES_KEPT) tables.delete(tables.keys().next().value);
  return macros;
}

const MARKS = {
  textbf: "cmStrong", textit: "cmEm", emph: "cmEm", underline: "cmUnderline", texttt: "cmInlineCode", sout: "cmStrike",
};
const HEADINGS = { part: 1, chapter: 1, section: 1, subsection: 2, subsubsection: 3, paragraph: 0, subparagraph: 0 };

// The labels an enumerate draws by depth, `#` its counter (1, a, i, A):
// the standard classes' (article, report, book, and a file with no
// \documentclass, such as an \input chapter, read as one of theirs), the
// AMS classes' and IEEEtran's (amsart.cls, IEEEtran.cls). Any other class
// may draw its own, so its items stay as written.
const ENUM_LABELS = {
  standard: ["#.", "(#)", "#.", "#."],
  ams: ["(#)", "(#)", "(#)", "(#)"],
  ieee: ["#)", "#)", "#)", "#)"],
};
const CLASS_LABELS = { article: "standard", report: "standard", book: "standard", amsart: "ams", amsbook: "ams", amsproc: "ams", IEEEtran: "ieee" };

// The label of the nth item at `depth` in `labels` (ENUM_LABELS'), or null
// past what LaTeX draws.
const ROMAN = [["m", 1000], ["cm", 900], ["d", 500], ["cd", 400], ["c", 100], ["xc", 90], ["l", 50], ["xl", 40], ["x", 10], ["ix", 9], ["v", 5], ["iv", 4], ["i", 1]];
function enumLabel(labels, depth, n) {
  const letter = n >= 1 && n <= 26 ? String.fromCharCode(96 + n) : null;
  let counter = null;
  if (depth === 1) counter = String(n);
  else if (depth === 2) counter = letter;
  else if (depth === 3) {
    let rest = n;
    counter = "";
    for (const [s, v] of ROMAN) for (; rest >= v; rest -= v) counter += s;
  } else if (depth === 4) counter = letter && letter.toUpperCase();
  return counter ? labels[depth - 1].replace("#", counter) : null;
}

// The index of the first of `sorted` (by `from`, or by end for claims)
// at or after pos.
function firstFrom(sorted, pos, at = (x) => x.from) {
  let lo = 0, hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (at(sorted[mid]) < pos) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function texProse(st, from, to, claimed) {
  const text = st.text.slice(from, to), o = from, n = text.length;
  const pieces = [];
  // The claim holding p, or null, read forward from the claim index `at`.
  const claimAt = (p, at) => {
    while (at.i < claimed.length && claimed[at.i][1] <= p) at.i++;
    return at.i < claimed.length && claimed[at.i][0] <= p ? claimed[at.i] : null;
  };
  // The index past the group opening at k, stepping over claims (a formula
  // in it) and comments, or -1: it does not close before a blank line.
  const groupClose = (k) => {
    if (text.charCodeAt(k) !== 123) return -1;
    const at = { i: firstFrom(claimed, k + 1, (c) => c[1]) };
    let depth = 0;
    for (let p = k; p < n; p++) {
      const claim = claimAt(p, at);
      if (claim) { p = claim[1] - 1; continue; }
      const c = text.charCodeAt(p);
      if (c === 92) { if (text.charCodeAt(p + 1) !== 10) p++; continue; }
      if (c === 37) { p = lineEnd(text, p) - 1; continue; }
      if (c === 10) { if (blankAfter(text, p)) return -1; continue; }
      if (c === 123) depth++;
      else if (c === 125 && --depth === 0) return p + 1;
    }
    return -1;
  };
  const mark = (from, to, open, cls) => {
    if (to - 1 > from + open) pieces.push({ type: "mark", from: o + from, to: o + to, open, close: 1, cls, reveal: "touch" });
  };

  const scan = { i: 0 };
  for (let i = 0; i < n;) {
    const claim = claimAt(i, scan);
    if (claim) { i = claim[1]; continue; }
    const c = text.charCodeAt(i);
    if (c === 37) { i = lineEnd(text, i); continue; }
    if (c !== 92) { i++; continue; }
    let j = i + 1;
    while (j < n && isLetter(text.charCodeAt(j))) j++;
    if (j === i + 1) { i += text.charCodeAt(i + 1) === 10 ? 1 : 2; continue; }
    const name = text.slice(i + 1, j);
    if (Object.hasOwn(MARKS, name)) {
      const k = skipBlanks(text, j), end = groupClose(k);
      if (end < 0) { i = j; continue; }
      mark(i, end, k + 1 - i, MARKS[name]);
      i = k + 1;
      continue;
    }
    if (Object.hasOwn(HEADINGS, name)) {
      // a sectioning command starting its line, its group closed on it
      const lineFrom = text.lastIndexOf("\n", i - 1) + 1;
      let k = j;
      if (text[k] === "*") k++;
      k = skipBlanks(text, k);
      if (text[k] === "[") {
        const close = text.indexOf("]", k);
        k = close < 0 ? -1 : skipBlanks(text, close + 1);
      }
      const end = k < 0 ? -1 : groupClose(k);
      if (end < 0 || /\S/.test(text.slice(lineFrom, i)) || text.slice(i, end).includes("\n")) { i = j; continue; }
      const level = HEADINGS[name];
      if (!level) mark(i, end, k + 1 - i, "cmStrong");
      else if (end - 1 > k + 1) {
        pieces.push({
          type: "line", from: o + lineFrom, to: o + lineEnd(text, i), cls: `cmHeadLine cmH${level}`,
          hide: [[o + i, o + k + 1], [o + end - 1, o + end]], reveal: "line",
        });
      }
      i = k + 1;
      continue;
    }
    if (name === "href" || name === "url") {
      // the address is the structure's claim, starting right after the command
      const address = claimAt(j, scan);
      if (!address || address[0] !== j || text.slice(i, address[1]).includes("\n")) { i = j; continue; }
      if (name === "url") {
        mark(i, address[1], j + 1 - i, "cmLinkText");
        i = address[1];
        continue;
      }
      const end = groupClose(address[1]);
      if (end > address[1] + 2) {
        pieces.push({ type: "link", from: o + i, to: o + end, words: [o + address[1] + 1, o + end - 1], reveal: "touch" });
      }
      i = address[1];
      continue;
    }
    i = j;
  }

  const { items } = st;
  for (let k = firstFrom(items, from); k < items.length && items[k].to <= to; k++) {
    const item = items[k];
    const label = item.kind === "enumerate" && !item.own ? enumLabel(st.enumLabels, item.depth, item.n) : null;
    if (item.kind !== "enumerate" && item.kind !== "other") pieces.push({ type: "marker", widget: "bullet", from: item.from, to: item.to, reveal: "inside" });
    else if (label) pieces.push({ type: "marker", widget: "label", label, from: item.from, to: item.to, reveal: "inside" });
    else pieces.push({ type: "mark", from: item.from, to: item.to, open: 0, close: 0, cls: "cmListNum", reveal: null });
  }
  return pieces;
}

export const texLive = { structure: texStructure, prose: texProse, widgets: {} };
