// One choice of document and revision for the entire code view. The
// range reader can start before the permissions arrive. Once the session
// has its own complete text, no display read may replace it. This remains
// true while edits are held after a refusal to write.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { pendingTextSession, textSession, useTextSession } from "../textSessions.js";
import { fileHash } from "../pageDocument.js";
import { cutLinesOf, loadText } from "./textLoad.js";

// A linked asset may name a revision just replaced on disk. Prefer the
// session's authoritative GET (/api/pages/<id>/text), but let a stalled
// one fall back to the ordinary reader.
const READER_FALLBACK_MS = 1200;

// `writable`: the reader holds the file's complete session (an editor of a
// work folder's text file or a stored text document); `locked`: but may not
// change it now (the file set to Reading), so a switch to Reading and back
// keeps the session, the view and its history rather than falling back to
// the display read.
export function useTextSource({ doc, fileUrl, pageId, writable, locked = false, retain, keepPlace }) {
  const docHash = fileHash(doc);
  const editing = writable && !!pageId && !!fileUrl;
  const session = useMemo(() => editing ? textSession(pageId) : retain ? pendingTextSession(pageId) : null, [editing, retain, pageId]);
  const saving = useTextSession(session);
  const live = saving?.phase === "ready" && (editing || saving.pending);
  const editable = live && editing && saving.editable && !locked;
  const opening = editing && ["idle", "loading"].includes(saving.phase);

  useEffect(() => {
    if (!session) return undefined;
    const release = session.hold();
    if (!editing) return release;
    // A session that outlived its viewer may have missed a disk change.
    if (session.getState().editable) session.refresh().then(() => session.poke());
    else session.open();
    return release;
  }, [session, editing]);
  // A save refused while the file was set to Reading leaves the session
  // read-only with the typing held: lifting Reading checks the disk again
  // and saves it.
  const wasLocked = useRef(locked);
  useEffect(() => {
    const lifted = wasLocked.current && !locked;
    wasLocked.current = locked;
    if (lifted && editing && session?.getState().phase === "ready" && !session.getState().editable) session.open();
  }, [session, editing, locked]);
  const seenHash = useRef(docHash);
  useEffect(() => {
    if (seenHash.current === docHash) return;
    seenHash.current = docHash;
    if (editing) session.refresh();
  }, [session, docHash, editing]);

  // Show all and a new URL each supersede a previous display read. A
  // late response can supply the byte count only for the matching hash.
  const [load, setLoad] = useState({ status: "loading" });
  const [readingAll, setReadingAll] = useState(false);
  const readCtl = useRef(null);
  const read = useCallback((whole) => {
    readCtl.current?.abort();
    const ctl = new AbortController();
    readCtl.current = ctl;
    setReadingAll(whole);
    keepPlace();
    loadText(fileUrl, { whole, signal: ctl.signal }).then((got) => {
      if (ctl.signal.aborted) return;
      setReadingAll(false);
      setLoad(got.binary ? { status: "binary" } : { status: "ready", ...got, url: fileUrl, hash: docHash });
    }, (err) => {
      if (ctl.signal.aborted) return;
      setReadingAll(false);
      if (err?.tooLarge) setLoad((prev) => ({ ...prev, tooLarge: true }));
      else setLoad({ status: "gone", httpStatus: err?.status || 0 });
    });
  }, [fileUrl, docHash, keepPlace]);
  useEffect(() => () => { readCtl.current?.abort(); readCtl.current = null; }, [read]);
  useEffect(() => {
    if (!fileUrl || live || readCtl.current) return undefined;
    if (!opening) { read(false); return undefined; }
    const timer = setTimeout(() => read(false), READER_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [read, fileUrl, live, opening]);

  const ready = live || load.status === "ready";
  const hash = live ? saving.hash : load.hash || "";
  const stale = ready && !live && (load.url !== fileUrl || load.hash !== docHash);
  const pending = live && saving.pending;
  const downloadText = live && (pending || hash !== docHash || load.status === "gone");
  const size = downloadText ? null : load.hash === hash ? load.size : live && hash === docHash ? doc.size : null;
  const cutLines = useMemo(() => (ready && !live ? cutLinesOf(load.text) : null), [ready, live, load.text]);
  const filePane = !live && (!fileUrl || (!opening && (load.status === "binary" || load.status === "gone")));
  const retry = load.status === "gone" && load.httpStatus !== 404 && fileUrl
    ? () => { setLoad({ status: "loading" }); read(false); } : null;

  return { load, read, readingAll, ready, whole: live || load.whole, hash, stale, pending, size, cutLines,
    session, saving, live, editable, editing, opening, filePane, retry, downloadText };
}
