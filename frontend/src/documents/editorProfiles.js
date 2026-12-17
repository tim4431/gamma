// How the code view presents a document of each language of the formats
// registry (formats.js): the CodeMirror grammar it is coloured with,
// whether its lines wrap by default, its indentation, and the language its
// math and formatting are drawn in as it reads. Presentation
// only: the editor, its session, the text API, sync and review know a
// "text document" and nothing of its format, so a new language is a row
// here and a row in the registry. Pure: tests/viewers.test.mjs holds every
// grammar to @codemirror/language-data's names.
import { extensionOf, languageOf } from "./formats.js";

// A registry language → its profile. `grammar`: the description's name in
// @codemirror/language-data, never that package's own file-name matching,
// which disagrees with the registry (.m is Mathematica there, .cfg TTCN,
// text LaTeX); absent for a language shown plain. `prose`: writing rather
// than code, its lines wrapped by default. `indent`: the indent unit, "\t"
// where a language indents with tabs. `render`: the live renderer's
// language its formulas and formatting are drawn in ("latex", "markdown";
// TextViewer.jsx), null for none.
const code = (grammar, more = {}) => ({ grammar, ...more });
const PROSE = { prose: true };
export const PROFILES = {
  plaintext: PROSE, bibtex: PROSE, typst: PROSE, rst: PROSE,
  latex: code("LaTeX", { ...PROSE, render: "latex" }), markdown: code("Markdown", { ...PROSE, render: "markdown" }),
  csv: {}, tsv: {}, makefile: { indent: "\t" },
  python: code("Python", { indent: "    " }), go: code("Go", { indent: "\t" }),
  json: code("JSON"), yaml: code("YAML"), toml: code("TOML"), xml: code("XML"), ini: code("Properties files"),
  html: code("HTML"), javascript: code("JavaScript"), typescript: code("TypeScript"), jsx: code("JSX"), tsx: code("TSX"),
  css: code("CSS"), scss: code("SCSS"), c: code("C"), cpp: code("C++"), rust: code("Rust", { indent: "    " }),
  java: code("Java", { indent: "    " }), kotlin: code("Kotlin", { indent: "    " }), swift: code("Swift", { indent: "    " }),
  ruby: code("Ruby"), php: code("PHP", { indent: "    " }), shell: code("Shell"), r: code("R"), julia: code("Julia", { indent: "    " }),
  lua: code("Lua"), sql: code("SQL"), perl: code("Perl", { indent: "    " }), haskell: code("Haskell"), scala: code("Scala"),
  diff: code("diff"), matlab: code("Octave", { indent: "    " }), mathematica: code("Mathematica"),
  dockerfile: code("Dockerfile"), cmake: code("CMake"),
};

const PLAIN = Object.freeze({ grammar: null, prose: false, indent: "  ", render: null });
// A LaTeX package or class is macro code, not prose: never drawn.
const MACRO_CODE = new Set([".sty", ".cls"]);

// The profile of a document: its language's (the view's, from its stored
// extension and whole name), else the one its own name's extension says (a
// run-local.bat stored as .bin), else plain text's defaults; a .sty or .cls
// file's never drawn.
export function editorProfile(doc) {
  const ext = extensionOf(doc?.name);
  const language = doc?.language || languageOf(doc?.name, ext);
  const row = language && Object.hasOwn(PROFILES, language) ? PROFILES[language] : null;
  if (!row) return PLAIN;
  return row.render && MACRO_CODE.has(ext) ? { ...PLAIN, ...row, render: null } : { ...PLAIN, ...row };
}
