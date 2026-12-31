# LaTeX editing

These aids apply inside `$...$` and `$$...$$` in notes, editable embedded
notes and a comment's field ([comments.md](comments.md) "The composer"),
which share `editor/useMathUi.js`. Ordinary prose and fenced code retain
their usual typing behavior. The [code view](#live-rendering-in-the-code-view)
shares the live preview, error underlines and [selection
rules](#selecting-and-copying-formulas) for formulas in LaTeX and Markdown.
Pairing and command completion belong to the note and comment editors.

`BlockCmEditor.jsx` auto-pairs `$`: the first press inserts `$|$` (the bar is
the caret), and a second press inside that freshly created pair makes `$$|$$`.
A per-view marker distinguishes that upgrade from typing over an existing
display-math closer. A selection is wrapped; an existing closer is stepped
over. Backspace reduces an empty `$$|$$` to `$|$`, then removes the pair.
Escaped `\$` and dollars inside code fences stay literal.

Notes write math only with dollars, so math pasted as `\( … \)` and
`\[ … \]` (ChatGPT, LaTeX) is converted as it comes in, never on screen.
`editor/pasteMath.js` (`dollarMath`) swaps the delimiters in place, so a
display formula keeps its lines and their quote marks and indent.

In Markdown `\[` is also an escaped bracket. Gamma keeps the two apart in
three ways:

- It writes a literal bracket with only its opener escaped: `[x]` becomes
  `\[x]` (`text_box.escape_markdown`, `zotero_notes.escape`), because only
  `[` opens a link, an image, a footnote, a task box or a `[[ref]]`. That
  leaves no closer to pair. An older note may still hold `\[x\]`.
- A paste of the note source Gamma itself last copied (a copy or cut in an
  editor, a synced block's included, an object or block copied as Markdown)
  is never converted (`editor/sourceCopy.js`). That is this tab's memory; a
  copy made in another tab converts like any other text. The rendered view's
  copy (`handleMarkdownCopy`) leaves alone a copy an editor inside it made.
- A `\[ … \]` converts only when it is shaped the way a formula is written,
  and an escaped phrase such as an older note's `\[n = 30\]` is not:
  - alone on lines of its own: `\[` alone on its line (after any quote
    marks, indent or list marker) and `\]` starting one;
  - or holding a `\command` (an escaped backslash is none);
  - or padded with spaces as ChatGPT writes it (`\[ E = mc^2 \]`), around
    one of `^ _ = { }` (escaped punctuation set aside) and no link, address,
    bold, `==mark==` or tag. Other apps' "Copy as Markdown" (turndown)
    escapes every bracket, so their `\[ Reply \]` and `\[ ... \]` stay
    brackets.

It never holds a blank line or is a link's label (`\[x\](y)`). An inline
`\( … \)` keeps to one line, with its padding trimmed. A trailing `\ ` keeps
its space, and so does one ending a padded one-line display formula, which
remark-math strips. Neither kind converts in these places:

- after an escaped backslash (`\\[2pt]`);
- in code: fences of every shape and code spans (`mdCode.js`, below);
- inside a dollar formula the text already holds (`\text{for \(x\)}` in a
  `$$ … $$`);
- inside an address. An address runs from `://` or `www.` to the next
  space, a link's target from `](` to its balanced `)` (Chinese prose has no
  space to end it), and an autolink from `<scheme:` to `>`. A converted
  formula ends an address.

Two formulas that would touch get a space between them, since `$a$$b$`
reads as `$$`.

Dollars follow two rules:

- A `$` inside a converted formula would end it in remark-math, escaped or
  not. Inside a display formula a pair of them (math in its `\text{…}`, as in
  `\text{if $x \ge 0$}`) becomes `\( … \)`, and any other becomes
  `\text{\textdollar}`. An inline `\( … \)` that holds a pair stays as
  written.
- A text that writes its math with backslashes writes `$` as a dollar
  (`$5`, `($)`, `US$`, `12$`). So once something converts, every lone `$`
  is escaped (`\$`). A dollar formula of its own stays (`$2x$`), as do `$$`
  and a `$` in an address. A formula of its own follows Pandoc's rule made
  strict:
  - the opener comes before a non-space that is no closing mark (`)]},.;:!?`)
    and after no letter or digit;
  - the closer comes after a non-space and before no letter or digit;
  - Han, kana and Hangul count as no letters, since those scripts set a
    formula against the text (`设$x$为`);
  - it may wrap onto the next line, as LaTeX source does, but not into a
    blank line, a list item, a heading or a table row.

A display span in a quote keeps the quote's marks on its lines. The
rendered view's reshape (`mdPreprocessProse`) puts its block form back in
the quote, and both the reshape and the editor's math widget take the TeX
without the marks (`mdScan.mathTex`).

A paste into a code fence, inline code or math (`pasteMath`, where dollars
in code count as no math) stays as copied. A note row's paste offers **As
copied** in its chooser (`BlockTree.jsx` `handleEditorPaste`;
`mdLines.pastePlacements` takes the clipboard's own text for that row).
Other editors (a text box, a comment, an embed) convert in
`BlockCmEditor.jsx`'s paste handler. The AI's `create_block` and
`edit_block` content goes through the same rules in
`backend/gamma/paste_math.py` ([AI tools](ai_tools.md)), and the streamed
previews show it so (`joinBlockText`, `AiGhostRow`). `dollarMath`'s `keep`
is the text the AI read. The pairs and dollar spans that text holds in its
prose stay as written. `tests/shared/pastemath.json` holds the cases both
suites check: `dollar` the conversion, `paste` the caret positions where a
paste stays as copied.

Where code is, the keys, a paste, the editor's marks and formulas and the chat
read one way: `shared/lib/mdCode.js` (`codeFences`, `codeSpans`, `codeRanges`,
`codeTest`, `mapProse`), with `paste_math._fences`, `_code_spans`, `_code_test` and
`map_prose` its backend twins. `tests/shared/codefences.json` holds the cases both suites
check, and `tests/mdCode.test.mjs` holds the reading to the renderer's own
parser, on those cases and on random notes.

`codeFences` keeps a stack of the quotes, list items and footnotes open at each
line, as the parser does, so a fence ends with its container and a `> ``` ` in
a plain fence is code. It does not read HTML blocks, `$$` blocks or indented
code: a ``` line in a formula opens a fence, as it always has, and text the
note's preprocessing would close a formula with stays out of it. A list starts
wherever a marker stands, also under a paragraph, where the parser takes a
number past 1 as text, and an empty item stays open across a blank line. Each
fence carries `cont`, what a new line of its code starts with: a quote's marks,
a list item's indent ([hotkeys.md](hotkeys.md)).

A dollar in code is no math to `findMathAtCursor`, `scanMathSpans` and
`_in_math`. Beside formulas `codeSpans(text, true)` reads code as the parser
does, whichever starts first holding the other, so `` `$5` `` is code and
`$\text{``a''}$` a formula (`codeTest`). A fence that opens inside a `$$` is
none to them, so a TeX line starting with `~~~` loses nothing. A lone `$` ends
with its paragraph: past a blank line the next dollar opens afresh, and a `$`
on the next line can still close it.

A paste of lines into marked code or display math goes through
`fences.codePaste`, for a note's rows and for a comment's field alike: each line
behind the marks, once, as `sourceCopy.js` records the marks a copy came with.

A code span is CommonMark's, kept to one
line: a run of backticks opens it and the next run of the same length
closes it, so ``` ``a`b`` ``` is one span. A backslash escapes an opener's
first backtick (`` \`x` `` is no code), never a closer's, since a backslash
inside code is literal. The editor reads the same spans: `mdScan.protectedSpans`
(where mentions, links and pictures are not read) and the inline-code mark
of `mdMarks.scanMarks`, which hides a span's backtick runs whatever their
length and whose Ctrl+E unwraps them whole.

A chat reply's math follows a rule of its own, declared as the other half
of a pair with `dollarMath`: `diagramMarkdown.normalizeChatMarkdown`
([diagrams.md](diagrams.md) "The fence layer") turns every `\[ … \]` into a
`$$` block and every `\( … \)` into `$ … $`. A model writes `\[ x \]` only
as display math, while in a note `\[x\]` may be an escaped bracket, so a
reply must not follow the note rule, and a note must not follow the
reply's. The two share only where code is (`mdCode.mapProse`), so a reply's
code spans, one backtick or two, and its fences stay as written.
`tests/mdCode.test.mjs` checks the pair.

Left open: a pasted formula can still pair with a lone `$` the note
already had elsewhere (`Budget: $500` on the line above). The paste
converts only the text it brings, and a paste on the same line as an
unclosed `$` counts as inside math and stays as copied. Typing `$x$` there
by hand behaves the same.

Inside math, `(`, `[`, and `{` also pair, wrap selections, skip existing
closers, and delete empty pairs with Backspace; `\{` pairs with `\}`. Prose
and fenced-code brackets stay plain. `mathTabJump` in `latexCompletion.js`
moves among argument groups, skips `\begin{...}` / `\end{...}` names, and
leaves the math span; block indentation handles Tab only when math navigation
has nowhere to go. An on-screen keyboard has no Tab: the touch editing bar's
**Next math argument** (`block.nextSlot`, [hotkeys.md](hotkeys.md)) makes the
same forward hop, and shows only while there is somewhere to go
([ipad.md](ipad.md#the-editing-bar)). The system's typing aids
(autocorrect, capitals, spelling) stay off inside math and fenced code,
where a corrected word is a broken command. The scalable delimiters and
snippets below build on this.

| Type | Result / action |
| --- | --- |
| `\left(` | Inserts `\right)` and leaves the caret between them |
| `\left[` or `\left\{` | Inserts `\right]` or `\right\}` |
| `\left|` or `\left\lVert` | Pairs absolute-value or norm delimiters |
| `\left\langle`, `\left\lfloor`, `\left\lceil` | Pairs angle, floor, or ceiling delimiters |
| `\frac` + Tab | `\frac{}{}`; Tab moves from numerator to denominator |
| `\sum`, `\prod`, `\int`, `\oint` + Tab | Adds lower/upper limit slots: `_{...}^{...}` |
| `\lim` + Tab | Adds a subscript slot |
| `\abs` or `\norm` + Tab | Inserts scalable absolute-value or norm delimiters |
| `\sqrt`, `\ket`, `\bra`, `\braket` + Tab | Inserts the command and its argument slot |
| `\begin{` + an environment prefix + Tab | Inserts matching begin/end; display math uses multiple lines |
| `\sqrt[n]`, `\underbrace`, `\overbrace`, `\textcolor`, `\argmax` + Tab | Snippets with several slots: index then radicand, brace then label, color then text |
| `\big(` … `\Bigg\{`, `\middle|`, `\left.` + Tab | Fixed-size delimiter pairs, a growing divider, an invisible left delimiter |
| `\mbb`, `\lra`, `\Ra`, `\ooo`, `\xx`, `\del` + Tab | Fuzzy and abbreviation matches: `\mathbb{}`, `\leftrightarrow`, `\Rightarrow`, `\infty`, `\times`, `\partial` |
| `\rm`, `\bf`, `\tilde`, `\matrix`, `\eq` + Tab | The base a command is built on: `\mathrm{}` and `\textrm{}`, `\mathbf{}` and `\textbf{}`, `\widetilde{}`, every matrix, `\leq` / `\geq` / `\subseteq` |
| Tab / Shift+Tab | Moves forward / backward between argument slots; Tab also skips a `\right` delimiter or leaves the math span |
| Backspace inside an empty `\left...\right` pair | Removes the whole pair |
| A `\command` KaTeX doesn't know, a mismatched `\end`, a stray closer | A wavy underline under it; hovering shows KaTeX's message |

Only Tab accepts a completion: the popup opens unasked while typing, so
Enter closes it and keeps its own job (a line break in `$$`, else the
outliner's Enter). The list ranks an exact name first,
then names the typed letters prefix (a bare `\left` puts `\left(` before
`\leftarrow`), then the abbreviation table (`\Ra` is `\Rightarrow`, not
`\rangle`), then case-insensitive prefixes and the `begin`/`big`/`left`
aliases. Then come the typed letters as one run inside a name
(`infixMatch`). Most commands are a base with a modifier in front of it
(math|rm, wide|tilde, left|arrow, p|matrix, d|frac, subset|eq), so typing
the base lists the family: `\rm` offers `\mathrm` and `\textrm`, `\frac`
also `\dfrac`, `\cases` (after `\begin{`) also `rcases` and `dcases`. A
run that ends the name ranks before one in its middle (`\rm` lists
`\mathnormal` after them), and it takes two letters. Last is a VS
Code-style fuzzy tail (`fuzzyMatch`): every typed letter must appear in
order in the name, starting with its first letter, ranked by the gaps the
match needed and then by name length (`\mcal` → `\mathcal`, `\bsym` →
`\boldsymbol`, `\sbeq` → `\subseteq`). Ties keep catalog order, with one
exception: a command the typed letters begin moves up to just before the
first match that extends it, so `\tex` offers `\text` before `\textstyle`
and `\i` offers `\in` before `\int` (`headsFirst`). Environments never
move (`aligned` stays before `align`, which needs display math). Each row
marks the letters the typed ones matched (the "/" menu's `Matched`
marks), so a row reached through a run or the fuzzy tail shows why it
is there. Typed text is never rewritten on its
own — a snippet only lands through an accepted completion. Every catalog entry
renders in KaTeX (`tests/latexCompletion.test.mjs` pins the ranking and the
snippet shapes). Typing a closing `)`, `]`, `}`, or `|`
immediately before the corresponding `\right` skips the existing closer.
Use Tab to exit named delimiters such as `\right\rangle`. Nested pairs get
separate closers. Pasting text does not trigger character-by-character pairing.

The live preview and completion list render in the document body to escape
panel clipping. The completion list hangs off the caret. The preview is a
strip docked to the editor column — it starts at the block editor's left edge
and is never wider than the editor (or 720 px), so it cannot cover the row
handles or spill across the PDF beside a narrow notes column. It sits above
the math span's first line, so it holds still while the caret moves through a
multi-line `$$` block; when there is no room above it goes below the span's
last line, and when both edges are off screen it hugs the caret's own line.
A thin accent bar in the rendered formula marks the caret position, in math
and inside `\text{…}` alike (skipped inside a `\command` name, an environment
name or an `[...]` argument, and whenever KaTeX would reject the marked
source). Positions are clamped to the
visible viewport and refreshed after scrolling, resizing, or font/layout
changes. Long and tall equations scroll within the preview; clicking it
retains editor focus; its height is capped at 45% of the window.

Error underlines: KaTeX parses the raw span under the caret on every change
(`katex.__parse` with the preview's options, memoized), and the error is
underlined where its position points: an undefined `\command` at the
command, `\begin{aligned}…\end{align}` at the `\end`, a stray `}` at the
brace. An unfinished formula reports a zero-length error at the end of the
input, which lands on the last character. The range the caret touches is
not underlined, so a half-typed `\fo` or the open tail of `\frac{a}{` waits
until the caret moves on. The message is the mark's hover title. Only raw
spans are checked: a span the caret has left renders as a widget, which
shows KaTeX's own red error text. Unmatched brackets keep their own mark
from the bracket-pair pass, which skips a `%` comment to its line's end as
KaTeX does (`\%` is a character).

Implementation: `editor/latexInput.js` contains delimiter edits and the shared
`escapedAt` check. `editor/latexLint.js` (pure) turns KaTeX's parse error
into the underline range and applies the caret rule; `latexErrors(tex,
display, macros)` parses with a macro table when given one.
`editor/BlockCmEditor.jsx` applies delimiter edits as atomic CodeMirror
transactions, and the live renderer (`editor/liveRender.js`) draws the
underlines in its structure field, on the source KaTeX draws: a `.tex`
file's environment is parsed under the name it is drawn as (`tex`), its
offsets mapped onto the file by `texAt`, an error on the name landing on
the formula's own edge. `editor/latexCompletion.js` (pure, node-testable) holds the command
catalog, the matching tiers, snippet insertion, the math span under the
caret and Tab navigation;
`editor/LatexEditor.jsx` re-exports it and holds the preview and popup
components with their placement (`useCaretAnchored`, also used by the "/"
menu). Its `mathPreviewRect` positions the preview from the editor's box,
the span's first and last lines and the caret line.

KaTeX's fonts (`katex.min.css`, imported by `shared/styles/app.css`) use
`font-display: block`: a glyph stays invisible until its face has loaded,
and the browser fetches each face only when a formula first needs it, so the
first formula in a view (a comment's thread, the preview) would appear piece
by piece as its faces arrive: its box, fraction rules and radicals (CSS and
SVG) at once, its glyphs over the next frames, about 100 ms even from the
browser's cache. `shared/lib/katexFonts.js` takes two measures, both
installed by `main.jsx` as soon as the styles are in. `warmKatexFonts` asks
for the faces most formulas use (Main in three styles, Math italic, Size1 to
Size4, AMS) once, at startup, so they load beside the app's own code and a
formula shown the moment its page has drawn still draws whole.
`holdMathForFonts` makes that so whatever the timing. A `MutationObserver`
catches every `.katex` added to the page, or given a new source, before
its frame paints and forces a layout there, which makes the browser start
the loads the formula needs and turns those faces' status to `loading`.
While any KaTeX face loads, the new formulas are marked
`data-fonts="loading"`, which `app.css` hides whole. Each frame checks
again: the marks come off once no face is loading, and each formula's at
the latest 3 s after it was marked, the block period after which the
browser draws a fallback anyway. A face still loading after 3 s (a stalled
fetch) holds nothing more. The comments browser scenario checks the hold
and the release on a thread with `\mathcal` and `\mathfrak`, faces outside
the warmed set. A display formula the browser skipped while it was away
from the view (below) asks for its faces only as it comes near, with
nothing added to the page, so the same check also runs on its
`contentvisibilityautostatechange`.

## The LaTeX language

`editor/liveTex.js` is LaTeX source as the live renderer's language
(`texLive`: `{structure, prose, widgets}`, the contract in `liveRender.js`'s
header). It is pure and imports no CodeMirror.

`texStructure(text)` is one pass of a TeX tokenizer over the whole text,
about 1 ms for a 5,000-line paper. It tells comments, control words and
control symbols apart, so `\$`, `\%` and the `\\` of `\\[2pt]` open nothing,
and `%` starts a comment inside a formula too (KaTeX reads it the same
way). It counts brace depth: a `$` in a group deeper than its formula's
opener, as in `\text{if $x>0$}`, neither opens nor closes, and the `}`
that closes the group a formula opened in ends that formula, as TeX does
("Extra }, or forgotten $"), so the array package's `>{$}c<{$}` pairs no
`$` across its braces. Math is `$…$`,
`$$…$$`, `\(…\)`, `\[…\]` and the environments `equation`, `align`,
`gather`, `multline`, `flalign`, `alignat` and `eqnarray` (each also
starred), `displaymath` and `math`. A blank line ends any formula still
open, since TeX allows no `\par` in math. So an opener being typed is
reported open (`open(pos)`) up to its paragraph's end, and nothing past the
next blank line pairs anew. An `\end` that matches no open environment
closes nothing.

Nothing is read in a zone: the preamble (everything up to the first
`\begin{document}` outside a comment or zone; a file with none, such as an
`\input` chapter, has no preamble), the `verbatim`, `Verbatim`,
`lstlisting`, `minted`, `comment` and `filecontents` environments (an
unclosed one runs to the end, as LaTeX reads it), `\verb` and `\lstinline`
(with no closing delimiter on their line they are no zone, as TeX reports
an error there), the argument of `\url` and the address of `\href`. The
zones, the formulas, an unclosed formula's paragraph and every macro
definition's extent are the structure's claims.

KaTeX draws a numbered environment starred: it numbers by a CSS counter
across the page, which would count only the formulas on screen.
`multline` is drawn as `gather*`, `flalign` as `align*` and `eqnarray` as
`darray{rcl}`, which KaTeX has in their place (`darray` sets its cells in
display style, as `eqnarray` does); `displaymath` and `math` are their
body (`katexSource`). The body is not changed, so an offset into it
maps onto the file (`texAt`), and a lint error lands on the file's text.

The file's own macro definitions are collected from anywhere in it, the
preamble included, and apply to every formula: `\newcommand`,
`\renewcommand` and `\providecommand` (and starred), `\def` and `\gdef`
with plain `#1`…`#9` parameters, `\let` and `\DeclareMathOperator` (and
starred, as `\operatorname*`). A definition's parts may stand apart as TeX
reads them: blanks and one line break between them (`\newcommand{\norm}[1]`
with its body on the next line), and a space after a `\def`'s name
(`\def\RR {…}`, `\def\sq #1{…}`); a blank line, `\par`, ends it. KaTeX
builds the table (`macroTable`): each
definition is a `\gdef` with its parameters spelled out, read in a call of
its own. The declared argument count holds (`\newcommand{\ignore}[1]{}`
takes its argument and draws nothing), a KaTeX built-in such as `\R` can
be redefined, and a definition KaTeX cannot read leaves the others. A definition with an optional argument, a `\def` with
delimited parameters and a definition in another file are not read: their
uses draw as KaTeX's red error. A base table comes first, for what papers
write inside math, or inside the macros they use there, that KaTeX lacks:
`\label` (nothing), `\eqref` and `\ref` (`(??)` and `??`, as LaTeX prints
a reference it cannot resolve: a key such as `eq:energy_cons` fails as
text on its `_`), `\qedhere` and
`\displaybreak` (nothing), `\intertext` and `\mbox` (text), `\ensuremath`
(its argument) and `\xspace` (nothing). The table is one object per set of
definitions, memoized by its key, so an edit outside the definitions keeps
it. Its tokens lose their place in the definition's source: an error
inside an expansion has no position, so the lint underlines nothing rather
than a character of the formula at the definition's offset.

`texProse(structure, from, to, claimed)` reads the lines from…to outside
the claims and the comments. Its groups step over the claims (a formula
inside `\textbf{…}`) and stop at a blank line.

- `\textbf`, `\textit`, `\emph`, `\underline`, `\texttt` and `\sout` are
  marks with the command and its braces hidden. They nest, and one may
  span lines of its paragraph.
- `\part`, `\chapter` and `\section` are the notes' H1 line, `\subsection`
  H2 and `\subsubsection` H3, when the command starts its line and its
  group closes on it. `\paragraph` and `\subparagraph` run into their text,
  so their group is a bold mark.
- `\item` is a bullet in `itemize`, `description` or no list. In
  `enumerate` it is the label the class draws by depth: `1.`, `(a)`, `i.`,
  `A.` in article, report and book (and in a file with no
  `\documentclass`, such as an `\input` chapter), `(1)`, `(a)`, `(i)`,
  `(A)` in amsart, amsbook and amsproc, and `1)`, `a)`, `i)`, `A)` in
  IEEEtran. Any other class, an enumerate with an option, or a file that
  sets `enumi`…`enumiv` (or enumitem's `\setlist[enumerate]`) keeps
  `\item` as written in tabular figures. So does an `\item` in a list
  environment the scanner does not know (paralist's `compactitem`,
  enumitem's `enumerate*`, `\begin{list}`), and the enumerate around it
  counts on past it. `\item[label]` stays as written and counts no number,
  its `[` on the next line too.
- `\href{url}{words}` shows its words link-styled, `\url{…}` its address.

## Live rendering in the code view

In a [GitHub folder](github_folders.md#editing-support), CodeMirror can also
complete project references and file paths inside a LaTeX command argument.
Tab accepts a suggestion. Enter keeps its usual editing behavior.

The code view (`documents/viewers/TextViewer.jsx`) installs the live renderer
through `useFileLanguage.jsx`. The `render` field in `documents/editorProfiles.js`
selects `texLive` for `.tex` and `.ltx` and the `fileMarkdown` factory for Markdown.
The field is null for other languages and for `.sty` or `.cls` macro code.
Files share the notes' reveal rule, press, drag, double-click, delete guard
and raw-math aids. `app.css` styles both under `cmLive`. The code view's own
adjustments are in `viewers.css`, written with child combinators so a
comment's field portaled into the view keeps the notes' looks. Raw math,
`\texttt` and a raw fence keep the code's size. With Wrap off a display
formula starts at its line's indentation and scrolls with the code: the
notes' centred rule would centre it across the file's longest line, out
of view.

A `.tex` file draws what [The LaTeX language](#the-latex-language) reads:
the formulas, the text commands, the headings, the list items and the
links. The preamble, the verbatim-like zones, comments, `\cite`, `\ref`,
`\footnote`, figures, tables, accents, `~` and `--` stay as written. A
display formula is one widget, its source's lines one visual line, and
the gutter shows its first line's number. KaTeX draws no equation numbers:
the environments are drawn starred, since KaTeX numbers by a CSS counter
across the page, which would count only the formulas CodeMirror has drawn.
The file's own macros go to KaTeX; the notes have none. A macro defined in
another file draws as KaTeX's red source.

A Markdown file shares the notes' live headings, quotes, callouts, task
boxes, lists, rules, inline marks, math and highlighted code cards. The
file scanner also recognizes single-line Setext headings, closing hashes,
underscore emphasis and spaced rules. It leaves YAML front matter in source.
Page links, embeds and mentions stay in source. `markdownShortcuts.js`
uses the notes' formatting commands and account bindings in both live and
source views. Link insertion leaves the URL for the writer to fill in.

`documents/fileMarkdown.js` gives `markdownLive` the file's widgets.
The structure field claims tables before math, then closed HTML elements
and inline Markdown images outside code, math and tables. A press reveals
the source. `MarkdownPreview.jsx` mounts a portal for each visible widget
and reuses the same Markdown parser for the full document. The live
fragments are static. The preview adds links, diagrams and copyable code.
`documents/markdownPreview.js` uses the notes' GFM and math plugins,
`rehypeRaw` and `rehypeNoteSanitize`. It restricts URL attributes to
the link and picture components. Fragment targets stay local to the
article, including generated heading slugs and footnote references.

**Preview Markdown** reads CodeMirror's current document via
`useFileSnapshot` while the editor stays mounted and inert. It follows
unsaved changes without opening a second session or converting the file
to note blocks. Escape returns to the selection. A double-click uses the
rendered block's source line. Find, comparison and incoming line or
annotation jumps return to the editor. Preview requires the complete
file within the same size limit as live rendering.

In a work folder, both image syntaxes use `PathLinkContext` to look up
relative paths from the file's directory under the same
[path and sharing rules](work_folders.md#paths) as notes. Only one
accessible image can supply the `documentFileUrl` for an `img`, including
for SVGs. Unavailable and external images show alternative text or their
path. No preview request goes to GitHub or a third-party image host.

Rendering is on each time a file's view opens. The bar's **Render math and
formatting** button (`TextFileBar.jsx`) turns it off for that view, as
Wrap is kept: local state, nothing stored. Off is the plain source. The
button shows only for a file the renderer has a language for, and only
for a file of at most 2 MiB (`LIVE_MAX`): its size where the view knows
it, else the text read, a head read alone being of a longer file (the
head is 2 MiB). A larger file opens as plain source, its head and all of
it after **Show all**, which reaches 16 MiB. The renderer itself draws no
text past 2,097,152 characters, since each caret move builds every
formula's decoration again. A read-only file (a viewer,
a file set to Reading, a share, a preview) is drawn too. A press reveals
the source, so the TeX can be read and copied. A `.md` task box is
disabled there: CodeMirror's `readOnly` does not stop a dispatch, so the
widget checks it.

A file opens with no caret placed. CodeMirror's default selection at the
text's start reveals nothing until a press, a key, Find or focus places a
caret (`liveRender.js` `caretPlaced`), so a chapter whose first line is a
`\section`, or a `.md` file's first `#` heading, opens drawn. A note's
editor places its caret as it opens, at the press.

A blank line ends any formula still open, as TeX allows no `\par` in math.
A `$` or a `\begin{align}` being typed draws its paragraph as raw math and
pairs nothing past it.

The code view adds its own reasons to show source (`revealSource`
providers, asked before the selection's rule):

- A hunk, saved or typed in Reviewing (`pendingDiff.js` `hunkReveal`):
  every construct that its lines, its head, its struck rows or its marks
  touch, read from `diffField`'s extents and decorations and the typing's
  set. The typing's set has no extents, so what it draws on a construct's
  lines counts: the line typed on shows its source from the first key,
  not from the save that turns the typing into a saved hunk. A replaced
  range hides every other decoration inside it, and what went is TeX. So
  what came is marked in the source and what went stands struck where it
  went. A hunk kept from another version still reveals; an
  unplaced one draws nowhere and reveals nothing.
- A range (`textMarks.js` `highlightReveal`): a construct that a range's
  mark meets with an end inside it or at its edge, where CodeMirror cannot
  draw the mark around a widget, and one holding a lost range's tag. A
  range that covers a formula past both its edges washes around the drawn
  formula, as a selection does. `useFileEditor.js` puts the renderer before
  the ranges, so their marks wrap its widgets. A line cue
  reveals nothing.
- A line link's mark (`useLineMark.js` `lineMarkReveal`): a construct
  holding a marked line's start, so a marked line is never folded into a
  display formula.

Find adds none. Its typing and its steps select the current match, and the
selection rule shows the construct holding it. A line the range reader cut
at 10,000 characters adds none either: a construct cut there is unclosed,
so already raw, and the blank-line rule keeps the damage to its paragraph.

The copy, the chat's selection and a new range take the source text.
CodeMirror copies the state's text, and `TextTip` and `spanOf` read
offsets through `posAtDOM`, which maps a point inside a widget to the
widget's start: a touch selection that ends inside a drawn formula leaves
that formula out.

A display formula off screen stands at its source's line count times the
line height (`MathWidget.estimatedHeight`), so a jump far down a file (a
line link, a hunk, Find) lands near where the measure puts it once drawn.

While editing with rendering on, placing the caret inside a formula opens
the notes' live preview. It follows typing even before the closing delimiter
and disappears on selection, loss of focus or scrolling the caret out of view.
`documents/viewers/FileMathPreview.jsx` reads `mathPreview` from
`editor/liveRender.js`. The same pass that underlines errors identifies the
formula and maps the caret into its KaTeX source. A LaTeX preview uses the
file's macros and the same environment names as its in-place rendering.
A Markdown display formula stripped of quote marks omits the caret marker.

## How formulas are drawn

One renderer draws every formula: a note's rendered view, a chat reply, a
comment, a text box, the backlinks, the editor's in-place widget, the
composer's chips, the preview and the `\command` popup.
`shared/lib/mathRender.js` `formula(tex, display, macros)` is KaTeX's
`renderToString` with one set of options (`throwOnError: false`,
`strict: "ignore"`, HTML and MathML), kept in one cache of the formulas drawn
most recently (6 M characters of HTML, a formula read again moving to the
newest end). `macros` is optional: a `.tex` file's macro table
(`{table, key}`, [The LaTeX language](#the-latex-language)). KaTeX gets a
copy of the table, since a `\gdef` in a formula writes into the table it is
given, and the table's key prefixes the formula's cache key. The notes have
no macros. Anything KaTeX throws, a parse error or a `RangeError` from
nesting too deep, draws as KaTeX's error look: the source in red, the reason
in its tooltip. So the view drawn again when the editor closes, a page
switched back to and a block moved to another parent typeset nothing again.
The cache is by the source exactly as given, since whitespace at its ends
can be a token (a `\verb` delimiter, a macro's delimited argument): a `$$`
block on lines of its own, which the editor's widget holds with its line
breaks, is typeset once more (about 0.2 ms) the first time the editor
opens on it.

The rendered views read Markdown with react-markdown. `rehypeFormulas`
takes the place rehype-katex had in the note's, the diff's and the chat's
plugin lists (after the sanitizer and the diff marks): each formula
remark-math read (`$…$`, a `$$` block, a ` ```math ` fence) becomes one
`<gamma-formula>` holding its source and mode, which `components` map to
`shared/ui/Formula.js` `MarkdownFormula`. That draws KaTeX's own outer
element (`.katex`, `.katex-display` or `.katex-error`) with the rest of the
string as its inner HTML, memoized on the source and mode. rehype-katex parsed
each formula's string back into a syntax tree and react-markdown made a React
element of every node, about sixty fibers a formula, rebuilt on every parse;
now it is one, and the DOM is the same, so the copy, the press that opens the
editor on a formula and the font hold read it as before. `textOf` reads a
formula element as its source between dollars, for a link whose words are a
formula. The editor's `MathWidget` sets the same string as its widget's HTML;
a formula entering or leaving the selection keeps its DOM (`updateDOM`).

A display formula in a note or a chat reply is `.mathLazy`: the browser
skips its style, layout, paint and hit testing while it is away from the
view (`content-visibility: auto`), standing it at its height, worked out
from KaTeX's string with no layout (`displayHeight`: per line, the most any
top-level piece reaches above the baseline plus the most any reaches below,
from the struts KaTeX writes, at least the line's own strut, at `.katex`'s
1.21 em; within 1.2 px of the laid-out height on the #194 page in Chromium,
WebKit and Firefox). The height is in em, not remembered in pixels
(`contain-intrinsic-block-size` without `auto`), so it holds when the text
size changes. Display formulas are most of a formula-heavy page's elements
(59 % of the notes' on the #194 page, 78 % of its chat's). The page is
marked for it (`data-lazy-math`, `skipsFormulasAway`) only where the browser
anchors scrolling, so a formula above the view that comes out off its
estimate (a horizontal scrollbar under a formula wider than its column is
the 10 px it cannot know) moves nothing shown, and not in WebKit, which
looks for a skipped element only as it enters the view and would show it
blank for a frame while scrolling. A formula in view when it is added or
shown again is drawn in the first frame in every engine; a jump of more
than about a view and a half after a frame painted (the End key, a thumb
dragged fast) shows the formulas it lands on blank for one frame in
Chromium. The notes land where a page opens before the frame paints
(App's landing, a layout effect), and the chat, while it follows its end,
keeps it again as each formula there is first drawn
(`contentvisibilityautostatechange`, ChatDock), in case the formula stood
short of its scrollbar. Inline formulas are always drawn: their width
cannot be known without layout, and so are the formulas KaTeX numbers
itself (`equation`, `align`, `gather`): their numbers are a CSS counter
across the page, which the style containment of a skipped formula would
start again at (1) in each. A line break the estimate does not model (one
with a margin, `\\[2em]`, outside a fraction, radical, box or array, or a
top-level one with a size, a colour or a script style) also keeps its
formula drawn.

The formulas drawn still cost every pointer move, wheel step and key:
KaTeX makes about a dozen positioned boxes per formula, and Blink and
WebKit hit-test every positioned box on the page with no bounds check,
except under a transformed one, so a point over the PDF walked every
formula in the notes and the chat. Each rendered note, chat message and
display formula carries an identity transform (`.blockRendered`,
`.chatBubble`, `.katex-display > .katex`; not composited, no layer added),
so a point outside the pane that clips it skips it, and each note row
clips (`overflow: clip` with a 24 px `overflow-clip-margin`, enough for a
focus ring, a table's handles and a collaborator's caret label), so a
point in the notes tests its own row only. On the #194 page an
`elementFromPoint` costs half over the PDF and a quarter over the notes,
with the same pixels. A popup drawn inside one of these boxes is portaled
([ui-design.md](ui-design.md#menus-and-popups-open-in-place)).
[Research note](../research/formula-rendering.md).

Validation (from `frontend`):

```sh
node --test tests/latexInput.test.mjs tests/latexCompletion.test.mjs tests/latexLint.test.mjs tests/pasteMath.test.mjs tests/mdCode.test.mjs tests/liveTex.test.mjs tests/liveRender.test.mjs
npm run e2e:latex
npm run e2e:hunks
```

The browser regression (`tests/e2e/latexEditor.mjs`) bundles the real note
editor with esbuild over an in-memory fixture; it needs installed Playwright
Chromium, but no backend or AI provider, and is not part of `npm run e2e`.
`tests/e2e/hunkLayout.mjs` does the same for the code view's drawing of a
`.tex` file: a display environment's gutter, a hunk in it and with Wrap
off. The `viewers` group of `npm run e2e` drives it in the app.

The delimiter pairing follows Overleaf's scalable-delimiter matching, the
argument snippets and Tab-out navigation Obsidian's LaTeX Suite, the fuzzy
ranking VS Code's and the caret marker LaTeX Workshop's hover preview
([research notes](../research/latex-editing.md)); snippets are inserted only
through explicit command completion, never by rewriting typed variable names.

## Selecting and copying formulas

A formula the caret is in shows its source, and so does one the caret is
at the edge of when a key or typing put it there, so the arrow keys step
into it. A caret a press left at a formula's edge (`pointerCaret`: the
last selection was CodeMirror's `select.pointer`, or the press on the
rendered view the editor opened at) leaves it drawn: in prose with no
space around its formulas, most presses near one land there, and a drag
from there would start on a line re-laid under the pointer. A change made
elsewhere (a collaborator's) or the caret set again where it stands keeps
it so; typing or deleting there clears it. A delete that would cut into a
drawn formula (Backspace or Delete at such a caret, Ctrl+Backspace a space
after one, Delete line across the ends of two `$$` formulas) would take a
`$` that is not on screen and pair every later formula of the paragraph
anew: the key selects what it would delete instead, which shows the source
of each formula it cuts into (`guardDrawnFormulas`, reading the drawn
widgets from the state's decorations), and the next deletes the
selection; a delete that takes whole formulas goes through, and so does a
cut, whose text is already on the clipboard. A selection
shows the source only of a formula one of its ends lies strictly inside: a
formula it covers, or only touches at an edge, stays drawn, in the
selection's colour (`MathWidget`'s `selected`, `.cmMathSelected`). A drag
across formulas therefore never reflows the line under the pointer (the
source of `\mathrm{d}\boldsymbol{x}` is eight times the width of its
formula and wraps), and the selection snaps over whole formulas, since a
pointer over a widget maps to one of its edges. Ctrl+A keeps every formula
drawn and the note its height.

A press on a formula (`formulaPress` in `liveRender.js`) holds it drawn
(`mathHoldField`), the caret at its start. Released without moving
`DRAG_MIN`, it puts the caret just inside and shows the source, as a click
always did; a drag selects from the edge it leaves, forward from the start
and back from the end. Shift+press extends the selection to the formula's
far edge. A double-click selects the formula whole, `$` to `$`: the second
press selects the formula the first one pressed and let go of in place,
wherever it lands (a window listener, ahead of everything under it), since
the source the first one revealed may be laid out otherwise or, for a
one-line `$$…$$`, end above the point pressed. Every press drops that
record before its own handlers run, and a change to the note drops it too.
A press on a rendered formula that opens its note goes through the same
press, and the editor keeps the formula's top where it was drawn
(`clickPos.math`); one handed over from a view of the page, which opens
after the release, puts the caret inside at once. A drag from a formula
that the note changes under (a collaborator's edit) is left where it is.

The editor copies the selected source. A copy of rendered text
(`shared/lib/markdownCopy.js`: the notes, chat replies, comments, text
boxes, the "Linked from" panel) writes each formula as its `$…$` or
`$$…$$`, read from KaTeX's annotation. A selection that starts or ends
inside a formula takes the whole formula, KaTeX's copy-tex rule applied to
a copy of the range (the live selection is left as it is). KaTeX's own
`copy-tex` is not used: it is a global listener that ignores a handled
event and would overwrite the editor's and Gamma's own copies.
