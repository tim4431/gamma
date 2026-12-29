// Command arguments only. Typing prose, formula commands or comments
// doesn't open a project menu. A citation after a comma replaces just
// that key. Existing delimiters are never duplicated.
const CITE = /^(?:(?:auto|paren|text|foot|smart|super|full|no|page|block)?cite(?:p|t|alp|alt|author|year|yearpar|num|title|url)?)$/;
const REF = /^(?:auto|page|eq|name|c|v|labelc)?ref$/;
const FILES = {
  input: /\.tex$/i, include: /\.tex$/i, subfile: /\.tex$/i,
  includegraphics: /\.(?:png|jpe?g|pdf|eps)$/i,
  bibliography: /\.bib$/i, addbibresource: /\.bib$/i,
};

export function argument(before) {
  const match = /\\([a-zA-Z]+)\*?(?:[ \t]*\[[^\]\n]*\]){0,2}[ \t]*\{([^{}\\%]*)$/.exec(before);
  if (!match) return null;
  for (let i = 0; i < match.index; i++) {
    if (before[i] === "%") return null;
    if (before[i] === "\\" && ++i === match.index) return null;
  }
  const command = match[1].toLowerCase();
  const kind = CITE.test(command) ? "cite" : REF.test(command) ? "ref" : Object.hasOwn(FILES, command) ? command : "";
  if (!kind) return null;
  const keys = match[2].split(",");
  const token = keys.pop().trimStart();
  return { kind, token, used: keys.map((part) => part.trim()) };
}

export function candidates(arg, files, current, references, after) {
  const { kind, used } = arg;
  const end = /^\s*[,}]/.test(after) ? "" : "}";
  if (kind === "ref" || kind === "cite") {
    return references[kind].filter(({ key }) => !used.includes(key)).map(({ key, path, title }) => ({
      label: title ? key + "  " + title : key, detail: path, apply: key + end,
    }));
  }
  const bare = kind === "bibliography" || kind === "include";
  return files.filter((file) => file.page !== current && FILES[kind].test(file.path) && !/[{}%#]/.test(file.path))
    .map(({ path }) => bare ? path.replace(FILES[kind], "") : path)
    .filter((label) => !used.includes(label)).map((label) => ({ label, apply: label + end }));
}
