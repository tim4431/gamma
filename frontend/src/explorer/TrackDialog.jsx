// Choose files…: what a work folder tracks of its directory
// (docs/dev/work_folders.md "The tracking dialog"), written as its
// .gammaignore when saved. The directory is read from the vault's server a
// directory at a time (GET /api/folder-links/{id}/tree, by the link's id:
// the page never names a path), as the import review's tree
// (transfers/ImportTree.jsx) with its folders read as they open. The
// choice is a base and the changes made on it (explorer/trackSelection.js),
// so a folder not read yet is ticked or unticked whole; the summary under
// the tree is the server's preview of the choice, asked 400 ms after the
// last change, which says what would leave, which files are too large to
// keep (listed without their bytes) and what the file would read. Every
// file ticked is a page, whatever its format (gamma/vault/kinds.py).
// `link`: the vault as GET /api/folder-links/{id} answers it; `fresh`: the
// vault is still choosing its first files (made from the shell, which
// opened this page with ?track=, or over its window with ?dialog=track),
// so Cancel removes it (`onCancelled`, told false when the server refused
// the removal).
// `tick`: the path of a file of the directory opened with Gamma, which the
// shell handed over with ?tick= (the folder does not track it yet): the
// folders down to it are read and opened, its row is shown and marked
// (ImportTree's `link`, one row lit), and it is ticked (trackSelection.js
// tickChange), a line over the tree saying so or why it cannot be.
// `onSaved(ticked, settingsOnly)` follows a Save, whose round runs in the
// background unless only the folder's settings changed (trackSelection.js
// savePlan):
// `ticked` whether the tick's row was ticked at the Save, null for no tick
// or one that cannot be tracked or is gone. A vault
// of another server (`link.remote_url`) uploads every file ticked to that
// server, which the dialog says, where to (that server and workspace) and
// with the secrets files among them (explorer/trackRemote.js); its switch
// "Edits made online" (`online_edit`) lets that workspace's editors edit
// its text files there, their edits written here. The desktop app shows
// such a dialog over its window by itself (main.jsx, ?dialog=track).
import React from "react";
import { T, t, tn } from "../shared/i18n/i18n.js";
import { API, apiJson } from "../shared/lib/utils";
import { fmtBytes } from "../shared/lib/format.js";
import { FormNotice, Row, Segmented, Toggle } from "../settings/SettingsKit";
import { SubDialog } from "../settings/DialogKit";
import ImportTree from "../transfers/ImportTree.jsx";
import { firstRow } from "../transfers/importReview";
import { formatLabel } from "../library/libraryUtils";
import { guideEvents } from "../guide/events.js";
import { body, boxOf, initial, isSelected, ofFormat, savePlan, tickChange, toggle, toggleAll, toggleFormat } from "./trackSelection.js";
import { destinationText, secretsWarning, serverOf, uploadsText, workspaceNameOf } from "./trackRemote.js";
import "../transfers/importReview.css";
import "./explorer.css";

// The format filters, which tick (or untick, when every file of theirs is
// ticked) the files of their format anywhere in the directory.
const FILTERS = [
  ["pdf", () => t("PDFs")],
  ["markdown", () => t("Notes")],
  ["latex", () => t("LaTeX sources")],
  ["image", () => t("Pictures")],
];
const PREVIEW_MS = 400;
const REVIEW = [["off", T("Off")], ["reviewing", T("While Reviewing")], ["always", T("Always")]];
const REVIEW_HINT = {
  off: T("Sync edits from other apps without adding suggestions. Existing suggestions stay open."),
  reviewing: T("Show edits from other apps as suggestions if you’re in Reviewing mode for what they change (notes or text files) when the folder syncs."),
  always: T("Show edits from other apps as suggestions in tracked notes and text files, even in Editing mode."),
};

const dirKey = (path) => String(path || "").replace(/\/+$/, "");
const leaf = (path) => dirKey(path).split("/").pop();
// Why a row is never tracked, whatever is chosen (gamma/vault/disk.py's fixed rules).
const NEVER = {
  dot: () => t("never tracked: a dot folder or file"),
  node_modules: () => t("never tracked: node_modules"),
  link: () => t("never tracked: a link"),
  name: () => t("never tracked: a name Windows refuses"),
  case: () => t("never tracked: its name differs from another's in case only"),
  encoding: () => t("never tracked: its name cannot be read"),
};

// What a row says after its size.
function hintOf(e) {
  return [
    e.never ? NEVER[e.never]?.() || t("never tracked") : "",
    e.git_ignored ? t("git ignores it") : "",
    e.locked === "followed" ? t("a file vault's PDF, taken in") : "",
  ].filter(Boolean).join(" · ");
}

// The tree ImportTree draws, from the entries read so far (by path): each
// directory a node carrying its own entry (`path`, `walked`, …) with its
// folders by name and its files, which are the entries themselves, a file
// the preview joins to its page's other file (`joined`: path → that file)
// saying so.
function buildTree(entries, reading, joined) {
  const root = { path: "", directory: true, walked: true, folders: new Map(), files: [] };
  const dirs = new Map([["", root]]);
  const dirOf = (path) => {
    const key = dirKey(path);
    if (dirs.has(key)) return dirs.get(key);
    const parent = dirOf(key.includes("/") ? key.slice(0, key.lastIndexOf("/")) : "");
    const node = { path: `${key}/`, directory: true, walked: true, folders: new Map(), files: [] };
    parent.folders.set(leaf(key), node);
    dirs.set(key, node);
    return node;
  };
  for (const e of [...entries.values()].sort((a, b) => a.path.localeCompare(b.path))) {
    if (e.directory) {
      const node = dirOf(e.path);
      Object.assign(node, e, { path: `${dirKey(e.path)}/`, hint: hintOf(e), reading: reading.has(dirKey(e.path)) });
    } else {
      const parent = dirOf(e.path.includes("/") ? e.path.slice(0, e.path.lastIndexOf("/")) : "");
      const hint = joined.has(e.path) ? [hintOf(e), t("kept with {file}: a page's two files go together", { file: leaf(joined.get(e.path)) })]
        .filter(Boolean).join(" · ") : hintOf(e);
      parent.files.push({ ...e, name: leaf(e.path), hint, chip: formatLabel(e) });
    }
  }
  return root;
}

export default function TrackDialog({ link, fresh, tick = "", onSaved, onCancelled, onClose, setStatus, overlay = false }) {
  const base = fresh ? "preset" : "file";
  const [state, setState] = React.useState(() => initial(base));
  const [read, setRead] = React.useState(null); // {rules, capped, entries: Map} | {error}
  const [reading, setReading] = React.useState(() => new Set());
  const [preview, setPreview] = React.useState(null);
  const [library, setLibrary] = React.useState(fresh ? false : !!link.library);
  // The folder's settings, each switch shown where the link has it: the
  // review mode, which only the maker of a work folder is sent, and online
  // editing, null but for a work folder of another server that can edit
  // text online (gamma/folder_links.py online_edit).
  const [externalReview, setExternalReview] = React.useState(link.external_review);
  const [onlineEdit, setOnlineEdit] = React.useState(!!link.online_edit);
  const [saving, setSaving] = React.useState(false);
  const [problem, setProblem] = React.useState(null); // {text, again?}
  const url = `${API}/folder-links/${encodeURIComponent(link.id)}`;
  const say = setStatus || ((text) => setProblem({ text }));
  // A vault of another server: the name of its workspace there, as this
  // computer's link to that server has it (best effort: the server alone).
  const [workspace, setWorkspace] = React.useState("");
  React.useEffect(() => {
    if (!link.remote_url) return undefined;
    let live = true;
    apiJson(`${API}/computer-links`).then((d) => { if (live) setWorkspace(workspaceNameOf(link, d?.links)); }, () => {});
    return () => { live = false; };
  }, [link.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const readDir = React.useCallback(async (dir = "") => {
    const q = new URLSearchParams({ base });
    if (dir) q.set("dir", dir);
    return apiJson(`${url}/tree?${q}`);
  }, [url, base]);
  // Each read of the whole directory, so that a folder's rows read against
  // an earlier one are dropped (Read it again while one was being read).
  const generation = React.useRef(0);
  const readAll = React.useCallback(async () => {
    const n = ++generation.current;
    setRead(null);
    setPreview(null);
    setProblem(null);
    try {
      const d = await readDir();
      if (n === generation.current) {
        setRead({ rules: d.rules || {}, capped: !!d.capped, entries: new Map((d.entries || []).map((e) => [dirKey(e.path), e])) });
      }
    } catch (err) {
      if (n === generation.current) setRead({ error: err.message || String(err) });
    }
  }, [readDir]);
  React.useEffect(() => { readAll(); }, [readAll]);

  // A folder not read yet, opened: its rows are read and joined in.
  const openFolder = async (path) => {
    const key = dirKey(path);
    const entry = read?.entries?.get(key);
    if (!entry || entry.never || reading.has(key)) return;
    const n = generation.current;
    setReading((r) => new Set(r).add(key));
    try {
      const d = await readDir(`${key}/`);
      setRead((r) => {
        if (n !== generation.current || !r?.entries) return r;
        const entries = new Map(r.entries);
        for (const e of d.entries || []) entries.set(dirKey(e.path), e);
        entries.set(key, { ...entries.get(key), walked: true });
        return { ...r, entries };
      });
    } catch (err) {
      say(t("Could not read {path}: {message}", { path: key, message: err.message || err }));
    } finally {
      setReading((r) => { const next = new Set(r); next.delete(key); return next; });
    }
  };

  // The file opened from this computer (`tick`), once the folders down to
  // it are read, one at a time as the tree reads them: {path, why, never,
  // n}, `path` its file row ("" for none to show), `why` and `never` as
  // tickChange says, `n` each showing of the row (ImportTree opens the way
  // to it and scrolls to it once per `n`). The tick is a change like any
  // other: unticked again, it is not saved.
  const [ticked, setTicked] = React.useState(null);
  React.useEffect(() => {
    if (!tick || ticked || !read?.entries) return;
    const step = tickChange(state, read.entries, tick);
    if (step.read) { openFolder(step.read); return; }
    if (!step.why) setState((s) => tickChange(s, read.entries, tick).state);
    const file = step.entry && !step.entry.directory ? dirKey(step.entry.path) : "";
    setTicked({ path: file, why: step.why, never: step.entry?.never || "", n: 1 });
  }, [read, tick, ticked]); // eslint-disable-line react-hooks/exhaustive-deps

  const selection = body(state);
  const { changed, settingsOnly, settings } = savePlan(link, { selection, library, externalReview, onlineEdit, tick });
  const selectionKey = JSON.stringify(selection);
  // The preview pending or in flight: stopped before a fresh vault's Cancel
  // removes the link it would ask about.
  const previewRef = React.useRef(null); // {timer, ctl}
  const stopPreview = () => {
    const p = previewRef.current;
    previewRef.current = null;
    if (p) { clearTimeout(p.timer); p.ctl.abort(); }
  };
  React.useEffect(() => {
    if (!read?.entries) return undefined;
    const ctl = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const d = await apiJson(`${url}/selection/preview`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ selection }), signal: ctl.signal,
        });
        if (!ctl.signal.aborted) setPreview({ ...d, key: selectionKey });
      } catch (err) {
        if (!ctl.signal.aborted) setPreview({ error: err.message || String(err), key: selectionKey });
      }
    }, PREVIEW_MS);
    previewRef.current = { timer, ctl };
    return () => { clearTimeout(timer); ctl.abort(); if (previewRef.current?.ctl === ctl) previewRef.current = null; };
  }, [selectionKey, !!read?.entries]); // eslint-disable-line react-hooks/exhaustive-deps
  // Save confirms what leaves (the round's guard), so only once the summary
  // says what this choice, not an earlier one, comes to.
  const current = preview && !preview.error && preview.key === selectionKey ? preview : null;

  const entries = read?.entries || new Map();
  // The files the server keeps beside their page's other file (a paper's
  // PDF and its notes go together): ticked, and not to be unticked alone.
  const joined = React.useMemo(() => new Map((current?.joined || []).map((j) => [j.path, j.with])), [current]);
  const tree = React.useMemo(() => buildTree(entries, reading, joined), [entries, reading, joined]);
  const files = [...entries.values()].filter((e) => !e.directory && !e.never);
  const formatOn = (format) => {
    const of = files.filter((e) => ofFormat(e, format));
    return of.length > 0 && of.every((e) => isSelected(state, e));
  };
  const box = (node) => (!node.directory && joined.has(node.path)
    ? { checked: true, indeterminate: false, disabled: true } : boxOf(state, node, entries));
  // The tick's row, lit and shown (pressing its name shows it again).
  const tickLink = React.useMemo(() => {
    const key = ticked?.path;
    if (!key) return undefined;
    const at = firstRow(tree, new Set([key]), (file) => file.path);
    return { rowKey: (file) => file.path, linked: (k) => k === key, lit: new Set([key]), pressed: key,
      reveal: at && { ...at, n: ticked.n }, onPick: () => setTicked((x) => ({ ...x, n: x.n + 1 })) };
  }, [tree, ticked]);
  const tickRow = ticked?.path && !ticked.why ? entries.get(ticked.path) : null;
  const tickName = leaf(tick);
  const tickLine = !ticked ? null
    : ticked.why === "never" ? { warn: true, text: t("{file} is {why}.",
      { file: tickName, why: NEVER[ticked.never]?.() || t("never tracked") }) }
    : ticked.why === "gone" ? { warn: true, text: t("{file} is not in this synced folder any more.", { file: tickName }) }
    : link.remote_url ? { warn: false, text: t("Opened from your computer: {file} is ticked. Save to track it: it opens on {server} after the synced folder's next round.",
      { file: tickName, server: serverOf(link.remote_url) }) }
    : { warn: false, text: t("Opened from your computer: {file} is ticked. Save to track it and open it.", { file: tickName }) };

  async function save() {
    setSaving(true);
    setProblem(null);
    try {
      await apiJson(settingsOnly ? url : `${url}/selection`, {
        method: settingsOnly ? "PATCH" : "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(settingsOnly ? settings : { selection, base_hash: read.rules.hash || "", library, ...settings }),
      });
      guideEvents.emit("track.saved", { fresh: !!fresh });
      onSaved(tickRow ? !!box(tickRow).checked : null, settingsOnly);
    } catch (err) {
      if (!settingsOnly && err?.status === 409) setProblem({ text: t("The .gammaignore changed on disk since it was read."), again: true });
      else setProblem({ text: err.message || String(err) });
    } finally {
      setSaving(false);
    }
  }
  async function cancelFresh() {
    stopPreview();
    let gone = true;
    try {
      await apiJson(url, { method: "DELETE" });
    } catch (err) {
      gone = false;
      setStatus?.(t("Could not cancel the synced folder: {message}", { message: err.message || err }));
    }
    onCancelled(gone);
  }
  // A fresh vault's Cancel removes it, so it asks first, from the footer as
  // from Escape or the × (SubDialog's guard, `cancel`); Choose files… asks
  // once something changed.
  const close = fresh ? cancelFresh : onClose;
  const guard = fresh ? { question: t("Cancel making this synced folder?"), keep: t("Keep choosing"), leave: t("Cancel it"), cancel: true }
    : changed ? { question: t("Leave without saving?"), keep: t("Keep choosing"), leave: t("Leave") } : null;
  const draft = fresh ? undefined : { changes: state.changes, library, externalReview, onlineEdit };
  const name = link.dest ? leaf(link.dest.replace(/\\/g, "/")) : link.path ? leaf(link.path.replace(/\\/g, "/")) : "";
  const leaving = current?.leaving || [];
  const kept = leaving.filter((p) => p.notes || p.open_comments);
  const uploads = uploadsText(link, current);
  const secrets = secretsWarning(link, current);
  const destination = destinationText(link, workspace);

  return (
    <SubDialog title={t("Choose files")} onClose={close} guard={guard} draft={draft} className="trackDialog"
      help={overlay ? undefined : { topic: "synced-folders", part: 1 }}>
      <div className="importReviewHeader">
        <strong>{name}</strong>
        <p>{fresh ? t("Pick what this synced folder tracks: each file ticked becomes a page, and the rest stay on disk only.")
          : t("Pick what this synced folder tracks. A file unticked leaves Gamma for Recently deleted; it stays on disk.")}</p>
        {destination ? <p>{destination}</p> : null}
      </div>
      {tickLine ? tickLine.warn ? <FormNotice tone="warn">{tickLine.text}</FormNotice> : <p className="reportModalHint">{tickLine.text}</p> : null}
      {read?.error ? <FormNotice>{read.error}</FormNotice> : null}
      {!read ? <p className="reportModalHint loadingHint">{t("Reading…")}</p> : null}
      {read?.entries ? <>
        <div className="importSelectionToolbar">
          <div className="trackFilters" role="group" aria-label={t("Tick by format")}>
            {FILTERS.map(([format, label]) => {
              const on = formatOn(format);
              return (
                <button key={format} type="button" className={`uiBtn sm ${on ? "on" : ""}`} aria-pressed={on}
                  onClick={() => setState((s) => toggleFormat(s, format, !on))}>{label()}</button>
              );
            })}
          </div>
          <div className="importSelectionActions">
            <button type="button" className="uiBtn sm" onClick={() => setState((s) => toggleAll(s, entries.values(), true))}>{t("Select all")}</button>
            <button type="button" className="uiBtn sm" onClick={() => setState((s) => toggleAll(s, entries.values(), false))}>{t("Deselect all")}</button>
          </div>
        </div>
        <div className="importTreeScroll trackTree">
          <ImportTree node={tree} boxOf={box} onOpenFolder={openFolder} link={tickLink}
            onSelect={(node, on) => setState((s) => toggle(s, node, on))} />
        </div>
        {read.capped ? <p className="reportModalHint">{t("The directory is large: folders not read yet are ticked or unticked whole.")}</p> : null}
        <div className="trackSummary" role="status">
          {current ? <>
            <p>{tn("{n} file, {size}", "{n} files, {size}", current.files, { size: fmtBytes(current.bytes || 0) })}</p>
            {uploads ? <p>{uploads}</p> : null}
            {joined.size ? (
              <details>
                <summary>{tn("{n} file kept with its page's other file", "{n} files kept with their page's other file", joined.size)}</summary>
                <ul>{[...joined].map(([path, other]) => (
                  <li key={path}><strong>{path}</strong> <span>{t("with {file}", { file: other })}</span></li>
                ))}</ul>
              </details>
            ) : null}
            {leaving.length ? (
              <details>
                <summary>{tn("{k} leaves: {j} with notes or open comments", "{k} leave: {j} with notes or open comments",
                  leaving.length, { k: leaving.length, j: kept.length })}</summary>
                <ul>{leaving.map((p) => (
                  <li key={p.page}><strong>{p.title || p.path}</strong>{" "}
                    <span>{[p.title && p.title !== p.path ? p.path : "", p.notes ? tn("{n} note", "{n} notes", p.notes) : "",
                      p.open_comments ? tn("{n} open comment", "{n} open comments", p.open_comments) : ""].filter(Boolean).join(" · ")}</span></li>
                ))}</ul>
              </details>
            ) : null}
            {current.large ? <p>{tn("{n} chosen file is over {size} and is listed without its bytes",
              "{n} chosen files are over {size} and are listed without their bytes",
              current.large, { size: fmtBytes(current.keep_bytes || 0) })}</p> : null}
            {secrets ? <>
              <FormNotice tone="warn">{secrets.text}</FormNotice>
              <ul>{secrets.files.map((path) => <li key={path}><strong>{path}</strong></li>)}</ul>
            </> : null}
            {!settingsOnly && current.over_cap ? <FormNotice tone="warn">{t("A synced folder tracks at most {cap} files: untick some to save.", { cap: current.cap })}</FormNotice> : null}
            {!settingsOnly && read.rules.exists && !current.rules_ours ? <p>{t("Your .gammaignore will be rewritten.")}</p> : null}
          </> : preview?.error && preview.key === selectionKey ? <FormNotice>{preview.error}</FormNotice> : <p>{t("Counting…")}</p>}
        </div>
        <div className="trackLibrary">
          <Toggle label={t("Add its PDFs and notes to the library")}
            hint={t("Each new file's page joins the library too; files already tracked keep their place")}
            checked={library} onChange={setLibrary} />
          {link.online_edit != null ? (
            <Toggle label={t("Edits made online")}
              hint={t("Editors of {workspace} can edit these files; their edits are written to this computer",
                { workspace: workspace || serverOf(link.remote_url) })}
              checked={onlineEdit} onChange={setOnlineEdit} disabled={saving} />
          ) : null}
          {REVIEW.some(([mode]) => mode === link.external_review) ? (
            <Row label={t("Track external file changes")} role="group" aria-label={t("Track external file changes")}
              hint={t(REVIEW_HINT[externalReview])}>
              <Segmented options={REVIEW} value={externalReview} onChange={setExternalReview} disabled={saving} />
            </Row>
          ) : null}
        </div>
        <p className="reportModalHint">{t("The AI chat sends a tracked file's text to the model provider when the file is in its context, as it sends a PDF's.")}</p>
      </> : null}
      {problem ? (
        <FormNotice>{problem.text}{" "}
          {problem.again ? <button type="button" className="uiBtn sm" onClick={readAll}>{t("Read it again")}</button> : null}
        </FormNotice>
      ) : null}
      <div className="reportModalBtns importReviewFooter">
        <button type="button" className="uiBtn" onClick={close}>{t("Cancel")}</button>
        <button type="button" className="uiBtn primary" disabled={!read?.entries || saving || (!settingsOnly && (!current || !!current.over_cap))}
          title={!settingsOnly && !current && read?.entries ? t("Save once the summary says what this choice comes to") : undefined}
          onClick={save}>{t("Save")}</button>
      </div>
    </SubDialog>
  );
}
