// How a link in a note or an image in a Markdown file reaches its target.
// App provides it only while the open page is a work folder's:
//   { pageId, resolve(href) → Promise<page row[]>, open(pageId), say(text) }
// resolve asks GET /folders/{W}/at with the note's directory as the base
// (docs/dev/work_folders.md "Paths"). Without a provider a relative link is
// the plain link it always was. A module of its own so that App's provider
// imports no editor code.
import { createContext } from "react";

export const PathLinkContext = createContext(null);
