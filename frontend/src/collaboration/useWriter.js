// App's: the name this tab's writes are credited to, which its new strokes
// carry (authors.js setWriter), kept in step with who is writing — a link
// visitor's "link:<name>", the signed-in viewer's of a share, else the
// account's in this workspace (a clone's `author`, the origin's name for
// it) or its username.
import { useEffect } from "react";
import { linkWriter, setWriter } from "./authors.js";

export function useWriter({ linkName, shareMode, viewer, author, user }) {
  const name = linkName ? linkWriter(linkName) : shareMode ? viewer || "" : author || user || "";
  useEffect(() => { setWriter(name); }, [name]);
}
