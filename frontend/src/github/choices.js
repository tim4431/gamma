// What a person decided about the conflicts of a pull (Changes.jsx). A
// decision is about one saved version of the file: a later save ends it, so
// a pull never overwrites text nobody chose about. The server cannot tell,
// since a pull sends the hashes the page shows now.
export const fileHash = ({ files }, path) => files.find((f) => f.path === path)?.hash || "";

// `chosen` is a Map, path → {hash, side}; a side is "local", "remote" or one per passage.
export const choose = (chosen, project, path, side) => new Map(chosen).set(path, { hash: fileHash(project, path), side });

export function choiceOf(chosen, project, path) {
  const made = chosen.get(path);
  return made && made.hash === fileHash(project, path) ? made.side : undefined;
}
