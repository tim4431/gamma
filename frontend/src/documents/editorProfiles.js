// File languages extend the same editor. Use the registry's language,
// never CodeMirror's filename matching (.m and .cfg disagree). A renderer
// supplies the syntax for live formatting, math lint and caret preview.
import { markdownLive } from "../editor/liveMarkdown.js";
import { texLive } from "../editor/liveTex.js";
import { extensionOf, languageOf } from "./formats.js";

const code = (grammar, more = {}) => ({ grammar, ...more });
const PROSE = { prose: true };
export const PROFILES = {
  plaintext: PROSE, bibtex: PROSE, typst: PROSE, rst: PROSE,
  latex: code("LaTeX", { ...PROSE, render: texLive }), markdown: code("Markdown", { ...PROSE, render: markdownLive() }),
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

// The server's classification wins. For a file stored as .bin, try
// the name the reader sees. Packages keep the grammar without the renderer.
export function editorProfile(doc) {
  const ext = extensionOf(doc?.name);
  const language = doc?.language || languageOf(doc?.name, ext);
  if (!Object.hasOwn(PROFILES, language)) return PLAIN;
  const profile = { ...PLAIN, ...PROFILES[language] };
  if (MACRO_CODE.has(ext) || MACRO_CODE.has(doc?.ext)) profile.render = null;
  return profile;
}
