// LaTeX for the live renderer (src/editor/liveTex.js): which source is math
// and how KaTeX draws it, what is never read, the list items, the file's
// macros, and the text commands read over a window of lines.
import assert from "node:assert/strict";
import { test } from "node:test";
import { latexErrors } from "../src/editor/latexLint.js";
import { windowClaims } from "../src/editor/liveRender.js";
import { katexSource, texProse, texStructure } from "../src/editor/liveTex.js";
import { formulaHtml } from "../src/shared/lib/mathRender.js";

const tex = String.raw;
// The math pieces as [source, display].
const math = (text) => texStructure(text).pieces.map((p) => [text.slice(p.from, p.to), p.display]);
const sources = (text) => math(text).map(([s]) => s);

test("each delimiter and math environment is one formula, inline or displayed", () => {
  assert.deepEqual(math(tex`a $x$ b $$y$$ c \(z\) d \[w\] e`), [["$x$", false], ["$$y$$", true], ["\\(z\\)", false], ["\\[w\\]", true]]);
  const envs = ["equation", "align", "gather", "multline", "flalign", "eqnarray"].flatMap((e) => [e, `${e}*`])
    .concat(["alignat", "alignat*", "displaymath"]);
  for (const env of envs) {
    const text = `x \\begin{${env}}\n a &= b \\\\\n c\n\\end{${env}} y`;
    assert.deepEqual(math(text), [[text.slice(2, -2), true]], env);
  }
  assert.deepEqual(math(tex`a \begin{math}x\end{math} b`), [["\\begin{math}x\\end{math}", false]]);
  // a formula's inner range is its TeX, and an empty one is no formula
  const [p] = texStructure(tex`\begin{equation}E\end{equation}`).pieces;
  assert.deepEqual(p.inner, [16, 17]);
  assert.deepEqual(sources(tex`$ $ and \[\] and $a$`), ["$a$"]);
});

test("escapes open nothing: \\$, \\%, and the \\\\ of a line break before its [2pt]", () => {
  assert.deepEqual(sources(tex`costs \$5 and \$6, 50\% of $x$`), ["$x$"]);
  assert.deepEqual(sources(tex`row one \\[2pt] row two $y$`), ["$y$"]);
  assert.deepEqual(sources(tex`$a \$ b$ and $\{c\}$`), ["$a \\$ b$", "$\\{c\\}$"]);
});

test("a comment opens and closes nothing, inside a formula too", () => {
  assert.deepEqual(sources("a % $not$ math\n$x$"), ["$x$"]);
  assert.deepEqual(sources("$a % a $ in a comment\n b$ c"), ["$a % a $ in a comment\n b$"]);
  assert.deepEqual(sources("\\begin{align}\n a % \\end{align}\n\\end{align}"), ["\\begin{align}\n a % \\end{align}\n\\end{align}"]);
});

test("a $ in a group deeper than its formula's opener neither opens nor closes, and the group a formula opened in ends it", () => {
  assert.deepEqual(sources(tex`$a \text{ if $b$ } c$ then $d$`), ["$a \\text{ if $b$ } c$", "$d$"]);
  assert.deepEqual(sources(tex`\[ x \mbox{for $y$} \] $z$`), ["\\[ x \\mbox{for $y$} \\]", "$z$"]);
  // array's math columns: each $ is cut off by its group's }, as TeX ends
  // a formula there, so no two pair across the braces
  for (const spec of [tex`\begin{tabular}{>{$}c<{$} r}`, tex`\newcolumntype{C}{>{$}c<{$}}`, tex`\begin{array}{>{$}l<{$}|>{$}r<{$}}`]) {
    assert.deepEqual(sources(`${spec} a & b \\end{tabular} $x$`), ["$x$"], spec);
  }
});

test("a blank line ends a formula still open, which is reported open, and the next paragraph pairs as written", () => {
  for (const opener of ["$", "\\[", "\\begin{equation}", "$$", "\\("]) {
    const text = `start ${opener} x + y\n  \nthen $z$ ends`;
    const st = texStructure(text);
    assert.deepEqual(sources(text), ["$z$"], opener);
    const open = st.open(text.indexOf("x + y") + 2);
    assert.equal(text.slice(open.from, open.to), `${opener} x + y`, opener);
    assert.equal(open.display, opener !== "$" && opener !== "\\(");
    assert.equal(st.open(text.indexOf("$z$") + 1), null);
    assert.equal(st.open(open.from), null, "the caret before the opener is outside");
  }
  // an unmatched \end and a mismatched one close nothing
  assert.deepEqual(sources("\\end{align} $a$\n\\begin{equation} x \\end{align}\n\n$b$"), ["$a$", "$b$"]);
  // a backslash ending its line still leaves the blank line under it
  assert.deepEqual(sources("$x \\\n\n$y$"), ["$y$"]);
});

test("nothing is read in a verbatim-like environment, \\verb, \\lstinline, a URL or the preamble", () => {
  for (const env of ["verbatim", "verbatim*", "Verbatim", "lstlisting", "minted", "comment", "filecontents", "filecontents*"]) {
    const text = `a \\begin{${env}}\n$x$\n\n\\[ y $\n\\end{${env}} $z$`;
    const st = texStructure(text);
    assert.deepEqual(sources(text), ["$z$"], env);
    assert.deepEqual(st.claimed[0], [2, text.indexOf(" $z$")], env);
  }
  assert.deepEqual(sources("\\begin{verbatim}\n$x$ never closed"), [], "an unclosed one runs to the end");
  assert.deepEqual(sources(tex`\verb|$a$| \verb*+$b$+ \lstinline!$c$! \lstinline[style=x]|$d$| \lstinline{$e$} $f$`), ["$f$"]);
  assert.deepEqual(sources("\\verb|$a on no line\nb$"), ["$a on no line\nb$"], "a \\verb with no delimiter on its line is no zone");
  assert.deepEqual(sources(tex`\url{http://a.org/$x%20} \href{http://b.org/$y}{words $w$}`), ["$w$"]);
  const paper = tex`\documentclass{article}
\title{On $\alpha$}
\begin{document}
\section{Intro} $x$
\end{document}`;
  const st = texStructure(paper);
  assert.deepEqual(sources(paper), ["$x$"]);
  assert.deepEqual(st.claimed[0], [0, paper.indexOf("\n\\section")]);
  assert.deepEqual(sources("% \\begin{document}\n$a$ \\begin{verbatim}\\begin{document}\\end{verbatim} $b$"), ["$a$", "$b$"],
    "a \\begin{document} in a comment or a zone starts nothing");
  assert.deepEqual(sources("chapter text $c$, no preamble"), ["$c$"]);
});

test("items carry their list's kind, their enumerate ordinal and the enumerate depth", () => {
  const text = tex`\item loose
\begin{enumerate}
  \item one
  \item[x] labelled
  \begin{itemize}
    \item dot
    \begin{enumerate} \item a \item b \end{enumerate}
  \end{itemize}
  \item two
\end{enumerate}
\begin{description}\item[T] term \item plain\end{description}`;
  const items = texStructure(text).items.map(({ kind, n, depth }) => [kind, n, depth]);
  assert.deepEqual(items, [
    [null, 0, 0], ["enumerate", 1, 1], ["itemize", 0, 1], ["enumerate", 1, 2], ["enumerate", 2, 2], ["enumerate", 2, 1], ["description", 0, 0],
  ]);
});

// What a formula draws as with the file's table, against what `plain`
// draws as with none (KaTeX's markup without its copy of the source).
const markup = (html) => html.replace(/<annotation[\s\S]*?<\/annotation>/, "");
const drawsAs = (macros, formula, plain) => assert.equal(markup(formulaHtml(formula, true, macros)), markup(formulaHtml(plain, true)), formula);

test("the file's macro definitions draw its formulas, each read by KaTeX with its arguments", () => {
  const { macros } = texStructure(tex`\newcommand{\R}{\mathbf{R}}
\newcommand*\ignore[1]{}
\newcommand{\pick}[2]{#2}
\renewcommand{\vec}[1]{\mathbf{#1}}
\providecommand{\R}{\mathrm{R}}
\providecommand{\Q}{\mathbb{Q}}
\def\sum#1#2{#1+#2}
\let\implies\Rightarrow
\let\to=\mapsto
\DeclareMathOperator*{\argmax}{arg\,max}
\DeclareMathOperator{\tr}{tr}
\newcommand{\opt}[2][x]{#1#2}
\def\upto#1.{#1}`);
  drawsAs(macros, "\\R^n", "\\mathbf{R}^n"); // over KaTeX's own \R, and kept by \providecommand
  drawsAs(macros, "a\\ignore{b}c", "ac");
  drawsAs(macros, "\\pick{x}{y}", "y");
  drawsAs(macros, "\\vec{v}", "\\mathbf{v}");
  drawsAs(macros, "\\Q", "\\mathbb{Q}");
  drawsAs(macros, "\\sum{a}{b}", "a+b");
  drawsAs(macros, "\\implies \\to", "\\Rightarrow \\mapsto");
  drawsAs(macros, "\\argmax_x f", "\\operatorname*{arg\\,max}_x f");
  drawsAs(macros, "\\tr A", "\\operatorname{tr} A");
  // an optional argument and delimited parameters are left to KaTeX's error
  assert.equal(latexErrors("\\opt{a}", false, macros)[0].message, "Undefined control sequence: \\opt");
  assert.equal(latexErrors("\\upto a.", false, macros)[0].message, "Undefined control sequence: \\upto");
  // the base table: what papers write in math, or in its macros, that KaTeX lacks
  drawsAs(macros, "x \\label{eq:a} \\qedhere", "x");
  drawsAs(texStructure(tex`\newcommand{\N}{\ensuremath{\mathbb{N}}\xspace}`).macros, "\\N^2", "\\mathbb{N}^2");
  // a reference as LaTeX prints one it cannot resolve, whatever its key
  drawsAs(macros, "\\eqref{eq:a} \\ref{b}", "(\\text{??}) \\text{??}");
  assert.deepEqual(latexErrors("a \\overset{\\eqref{eq:energy_cons}}{=} b, \\text{by }\\ref{thm:main_result} \\ref{x^2}", true, macros), []);
  assert.deepEqual(latexErrors("\\mbox{if } x \\displaybreak \\intertext{so}", true, macros), []);
});

test("a definition's parts may stand apart as TeX reads them: a space after a \\def's name, one line break between parts", () => {
  const { macros, claimed } = texStructure(tex`\def\RR {\mathbb{R}}
\def\sq #1{#1^2}
\newcommand{\norm}[1]
  {\lVert #1 \rVert}
\newcommand{\ip}
  [2]{\langle #1, #2 \rangle}
\DeclareMathOperator{\Tr}
  {Tr}
\def\cc
{\mathbb{C}}
\let\to
  \mapsto
\newcommand{\gone}

{x}`);
  drawsAs(macros, "\\RR \\sq{y}", "\\mathbb{R} y^2");
  drawsAs(macros, "\\norm{x} \\ip{a}{b}", "\\lVert x \\rVert \\langle a, b \\rangle");
  drawsAs(macros, "\\Tr A \\cc \\to", "\\operatorname{Tr} A \\mathbb{C} \\mapsto");
  // a blank line is \par: nothing past it is the definition's
  assert.equal(latexErrors("\\gone", false, macros)[0].message, "Undefined control sequence: \\gone");
  assert.equal(claimed.length, 7, "each definition's whole extent is claimed, its body included");
});

test("the macro table is the same object while the definitions are, and a formula's own \\gdef does not reach it", () => {
  const defs = tex`\newcommand{\R}{\mathcal{R}}`;
  const a = texStructure(`${defs}\n$x$`).macros;
  assert.equal(texStructure(`${defs}\nother text, $y$ and $z$`).macros, a);
  assert.notEqual(texStructure(defs.replace("mathcal", "mathbf")).macros.key, a.key);
  assert.equal(texStructure("$x$").macros.key, texStructure("no math").macros.key, "the base table alone");
  // the formula is drawn from a copy, and the cache tells the tables apart
  formulaHtml("\\gdef\\leaked{1}\\leaked", false, a);
  assert.ok(!Object.hasOwn(a.table, "\\leaked"));
  assert.notEqual(formulaHtml("\\R", false, a), formulaHtml("\\R", false));
  assert.notEqual(formulaHtml("\\R", false, a), formulaHtml("\\R", false, texStructure(defs.replace("mathcal", "mathbf")).macros));
  // an error inside an expansion has no place in the formula
  const { macros } = texStructure(tex`\newcommand{\one}{\mathbbm{1}}`);
  assert.deepEqual(latexErrors("x + \\one", false, macros), []);
  assert.match(formulaHtml("x + \\one", false, macros), /katex-error|#cc0000/);
});

test("KaTeX draws an environment starred or as its nearest kin, and a lint error maps back onto the file", () => {
  const source = (text) => katexSource(text, texStructure(text).pieces[0]).tex;
  assert.equal(source("\\begin{equation}a\\end{equation}"), "\\begin{equation*}a\\end{equation*}");
  assert.equal(source("\\begin{align}a&=b\\end{align}"), "\\begin{align*}a&=b\\end{align*}");
  assert.equal(source("\\begin{multline}a\\\\b\\end{multline}"), "\\begin{gather*}a\\\\b\\end{gather*}");
  assert.equal(source("\\begin{flalign*}a&b\\end{flalign*}"), "\\begin{align*}a&b\\end{align*}");
  assert.equal(source("\\begin{eqnarray}a&=&b\\end{eqnarray}"), "\\begin{darray}{rcl}a&=&b\\end{darray}");
  assert.equal(source("\\begin{displaymath}x\\end{displaymath}"), "x");
  assert.equal(source("\\[ y \\]"), " y ");
  const text = "Text.\n\\begin{equation}\n  a = \\undefined + b \\label{eq:x}\n\\end{equation}";
  const [p] = texStructure(text).pieces;
  assert.equal(p.tex, katexSource(text, p).tex);
  const [error] = latexErrors(p.tex, p.display, p.macros);
  assert.equal(text.slice(p.texAt + error.from, p.texAt + error.to), "\\undefined");
});

// The prose pieces of the whole text as "type class|widget label: source".
function prose(text) {
  const st = texStructure(text);
  return texProse(st, 0, text.length, windowClaims(st.claimed, 0, text.length)).map((p) => {
    const kind = [p.type, p.cls || p.widget, p.label].filter(Boolean).join(" ");
    const hidden = p.hide ? ` hiding ${p.hide.map(([a, b]) => text.slice(a, b)).join(" ")}` : "";
    const words = p.words ? ` words ${text.slice(...p.words)}` : "";
    return `${kind}: ${text.slice(p.from, p.to)}${hidden}${words}`;
  });
}

test("text commands are marks around what they hold, formulas included, and nest", () => {
  assert.deepEqual(prose(tex`\textbf{the set $S$} and \textit{a \emph{b} c}, \underline{u} \texttt{t} \sout{s}`), [
    "mark cmStrong: \\textbf{the set $S$}", "mark cmEm: \\textit{a \\emph{b} c}", "mark cmEm: \\emph{b}",
    "mark cmUnderline: \\underline{u}", "mark cmInlineCode: \\texttt{t}", "mark cmStrike: \\sout{s}",
  ]);
  const [bold] = texProse(texStructure("\\textbf{x}"), 0, 10, []);
  assert.deepEqual([bold.open, bold.close], [8, 1]);
  assert.deepEqual(prose("\\emph{over\ntwo lines} and \\textbf{a\n\nb} \\textbf{} \\textbf{\\verb|}| x}"),
    ["mark cmEm: \\emph{over\ntwo lines}", "mark cmStrong: \\textbf{\\verb|}| x}"], "a group stops at a blank line, steps over a claim, and an empty one is nothing");
});

test("a sectioning command starting its line, its group closed there, is a heading line; \\paragraph runs in bold", () => {
  assert.deepEqual(prose("\\section{Energy}\n  \\subsection*{Two}\n\\subsubsection[Short]{Long $x$} \\label{x}"), [
    "line cmHeadLine cmH1: \\section{Energy} hiding \\section{ }",
    "line cmHeadLine cmH2:   \\subsection*{Two} hiding \\subsection*{ }",
    "line cmHeadLine cmH3: \\subsubsection[Short]{Long $x$} \\label{x} hiding \\subsubsection[Short]{ }",
  ]);
  assert.deepEqual(prose("\\chapter{Spread\nover lines}\ntext \\section{Inline}"), [], "a group closing on another line, a command after text");
  assert.deepEqual(prose("\\paragraph{Setup.} The rest. \\part{P}"), ["mark cmStrong: \\paragraph{Setup.}"]);
});

test("an \\item is a bullet, an enumerate's label by depth, or as written where the file sets its own labels", () => {
  const list = tex`\begin{itemize}\item a\end{itemize}
\begin{enumerate}
\item one \item[x] two
\begin{enumerate}\item a \item b
\begin{enumerate}\item i \item ii \item iii \item iv
\begin{enumerate}\item A\end{enumerate}\end{enumerate}\end{enumerate}
\end{enumerate}`;
  assert.deepEqual(prose(list).map((p) => p.split(":")[0]), [
    "marker bullet", "marker label 1.", "marker label (a)", "marker label (b)",
    "marker label i.", "marker label ii.", "marker label iii.", "marker label iv.", "marker label A.",
  ]);
  assert.deepEqual(prose("\\begin{enumerate}[(i)]\\item a\\end{enumerate}\n\\begin{enumerate}\\item b\\end{enumerate}"),
    ["mark cmListNum: \\item", "marker label 1.: \\item"], "an option sets that enumerate's own labels");
  assert.deepEqual(prose("\\renewcommand{\\labelenumi}{(\\arabic{enumi})}\n\\begin{enumerate}\\item a\\end{enumerate}"),
    ["mark cmListNum: \\item"]);
  // a list the scanner does not know keeps its items as written, and its
  // enumerate counts on past them; an \item[label] counts no number, its
  // [ on the next line too, as LaTeX looks past one line break for it
  assert.deepEqual(prose(tex`\begin{enumerate}
\item first
\begin{compactitem}\item x \item y\end{compactitem}
\begin{itemize*}\item w\end{itemize*}
\item second
\item
[z] labelled
\item third
\end{enumerate}`).map((p) => p.split(":")[0]),
  ["marker label 1.", "mark cmListNum", "mark cmListNum", "mark cmListNum", "marker label 2.", "marker label 3."]);
});

test("an enumerate's labels are its class's: the standard classes', the AMS classes', IEEEtran's, and as written for another class", () => {
  const labels = (head) => prose(`${head}\n\\begin{document}\\begin{enumerate}\\item a \\begin{enumerate}\\item b \\item c `
    + "\\begin{enumerate}\\item d \\item e \\begin{enumerate}\\item f\\end{enumerate}\\end{enumerate}\\end{enumerate}\\end{enumerate}\\end{document}")
    .map((p) => p.split(":")[0].replace(/^marker label |^mark /, ""));
  assert.deepEqual(labels("\\documentclass[12pt]{article}"), ["1.", "(a)", "(b)", "i.", "ii.", "A."]);
  assert.deepEqual(labels("% \\documentclass{amsart}\n\\documentclass{amsart}"), ["(1)", "(a)", "(b)", "(i)", "(ii)", "(A)"]);
  assert.deepEqual(labels("\\documentclass[conference]{IEEEtran}"), ["1)", "a)", "b)", "i)", "ii)", "A)"]);
  assert.deepEqual(labels("\\documentclass{memoir}"), Array(6).fill("cmListNum"));
  assert.deepEqual(labels("\\section{An \\input chapter, no class}"), ["1.", "(a)", "(b)", "i.", "ii.", "A."]);
});

test("\\href shows its words and \\url its address, link-styled", () => {
  assert.deepEqual(prose(tex`see \href{http://a.org/%20}{the \emph{site}} or \url{http://b.org/$}.`), [
    "link: \\href{http://a.org/%20}{the \\emph{site}} words the \\emph{site}", "mark cmEm: \\emph{site}", "mark cmLinkText: \\url{http://b.org/$}",
  ]);
  assert.deepEqual(prose("\\href{u}\n{w} \\href{u}{} \\url{}"), [], "a hidden part holding a line break, or no words");
});

test("nothing is read inside a claim, a comment or a macro definition", () => {
  const text = tex`\documentclass{article}
\newcommand{\hl}[1]{\textbf{#1}}
\begin{document}
$\textbf{x}$ \verb|\emph{v}| % \textbf{gone}
\newcommand{\eg}{\emph{e.g.}}
\begin{verbatim}
\section{Not}
\end{verbatim}
\textbf{kept}`;
  assert.deepEqual(prose(text), ["mark cmStrong: \\textbf{kept}"]);
  const st = texStructure(text);
  const def = text.indexOf("\\newcommand{\\eg}");
  assert.ok(st.claimed.some(([a, b]) => a === def && b === text.indexOf("\n\\begin{verbatim}")), "the definition is claimed");
});

test("prose read over a window is the whole text's prose in it", () => {
  const paragraph = (n) => `\\section{Part ${n}}\nSome \\textbf{bold ${n}} with $x_${n}$ and \\href{u}{w}.\n\\begin{itemize}\\item ${n}\\end{itemize}`;
  const text = [1, 2, 3].map(paragraph).join("\n\n");
  const st = texStructure(text);
  const read = (from, to) => texProse(st, from, to, windowClaims(st.claimed, from, to));
  const whole = read(0, text.length);
  let from = 0;
  for (const part of text.split("\n\n")) {
    const to = from + part.length;
    const inWindow = whole.filter((p) => p.from >= from && p.to <= to);
    assert.equal(inWindow.length, 4, "a heading, a mark, a link and an item");
    assert.deepEqual(read(from, to), inWindow, `the window ${from}-${to}`);
    from = to + 2;
  }
});

// A seeded generator of numbers in [0, 1).
const rng = (seed) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;

test("an edit inside one paragraph leaves every formula outside it as it was", () => {
  const paper = tex`\documentclass{article}
\newcommand{\R}{\mathbb{R}}
\begin{document}
\section{Setup}
Let $x \in \R$ and \(y\) be given, with \[ z = \frac{x}{y} \] for all $t$.
We write \textbf{the set $S$} and 50\% of $\{a\}$.

\begin{align}
  a &= b \\
  c &= \text{if $d$}
\end{align}
Then $$e^{i\pi}$$ holds % with a $comment$
and \begin{equation} f \label{eq:f} \end{equation} too.

\begin{itemize}
  \item $g$ first \item second \verb|$h$|
\end{itemize}
More $k$ and \url{http://a.org/$} and $m$.

\begin{verbatim}
$v$

$w$
\end{verbatim}
Last $n$ and \(p\).
\end{document}`;
  // the paragraphs edited: those holding no zone or the preamble
  const paragraphs = [];
  for (let at = paper.indexOf("\\section"); at < paper.length;) {
    const end = paper.indexOf("\n\n", at);
    const to = end < 0 ? paper.length : end;
    if (!/verbatim|document/.test(paper.slice(at, to))) paragraphs.push([at, to]);
    at = to + 2;
  }
  assert.equal(paragraphs.length, 3);
  const snippets = ["$", "$$", "\\(", "\\)", "\\[", "\\]", "{", "}", "%", "\\", "\\\\", "\\$", "\\begin{equation}", "\\end{align}",
    "\\text{", "x", " ", "\n", "\n\n", "\\verb|", "\\url{", "\\newcommand{\\a}{", "\\item", "\\begin{enumerate}"];
  const rnd = rng(5);
  const shape = (p, shift = 0) => JSON.stringify([p.from + shift, p.to + shift, p.inner[0] + shift, p.inner[1] + shift, p.display, p.tex]);
  const before = texStructure(paper).pieces;
  for (let run = 0; run < 400; run++) {
    const [pFrom, pTo] = paragraphs[Math.floor(rnd() * paragraphs.length)];
    const from = pFrom + Math.floor(rnd() * (pTo - pFrom));
    const to = rnd() < 0.5 ? from : Math.min(pTo, from + Math.floor(rnd() * 12));
    const insert = Array.from({ length: Math.floor(rnd() * 3) }, () => snippets[Math.floor(rnd() * snippets.length)]).join("");
    const edited = paper.slice(0, from) + insert + paper.slice(to);
    const shift = insert.length - (to - from);
    const after = texStructure(edited).pieces;
    const expected = before.filter((p) => p.to <= pFrom).map((p) => shape(p))
      .concat(before.filter((p) => p.from >= pTo).map((p) => shape(p, shift)));
    const outside = after.filter((p) => p.to <= pFrom || p.from >= pTo + shift).map((p) => shape(p));
    assert.deepEqual(outside, expected, `edit ${run}: ${JSON.stringify(insert)} over ${from}-${to}`);
  }
});
