// Flags (docs/dev/home_library.md "Flags"): what App does with them. A
// flag is a label of the label tree with an icon (flags.js), so its writes
// are App's: a page's labels set (`refile`, the open page's `fileOpen`),
// the tree's ops (`treeOps`), a label renamed or deleted (`renameLabel`,
// `deleteLabel`, which ask and say what they did). This owner holds only
// where the Flag menu of a slot and the flag editor are open, and gives
// App:
// - `list`: the workspace's flags in order, the first the default;
// - `of(id)`: a page's flags (the open page's from its live labels);
// - `slot(page, className, size)`: a row's, a card's or the open page's
//   slot (Flags.jsx FlagSlot);
// - `menuRows(ids, close, at, {keyed})`: the Flag menu's rows for pages
//   `ids`, `at()` where an editor it opens goes, `keyed` where the menu
//   acts on the library's selection, whose keys the rows name;
// - `toggleFirst(ids)`: the default flag on or off, made when there is none;
// - `edit(id, at)`, `turnIntoFlag(id, at)`: the editor, on a flag or on a
//   plain label made one;
// - `surfaces`: the slot's Flag menu and the editor, drawn once by App.
// While pages are selected in the library (`picked`, the home view's
// selection, null elsewhere), keys 1–9 put the flag at that place on them
// or take it off, as Zotero's coloured tags' keys do: a widget key
// (flags.js flagKey, docs/dev/hotkeys.md "Widget keys"), not a command,
// since on a page the digits are the highlighters' and the markup strip's.
// `organize` (library/libraryAccess.js): who may set flags; anyone else
// sees the marks only. `reread()` reads the library listing again (App's
// fetchHomeBlocks), `libTreeRef` the trees it read last.
import React, { useEffect, useMemo, useRef, useState } from "react";
import { ContextMenu } from "../shared/ui/Menus";
import { makeId } from "../shared/model/blockModel.js";
import { isTextField } from "../shared/lib/hotkeys.js";
import { t, tn } from "../shared/i18n/i18n.js";
import { filedIn } from "./libraryUtils.js";
import { FIRST_FLAG, FLAG_ICONS, defaultFlag, flagGoesOn, flagKey, flagPosition, freeLabelName, nextFlag, pageFlags, treeFlags,
  withFlag } from "./flags.js";
import { FlagEditor, FlagMenuRows, FlagSlot } from "./Flags.jsx";

const NONE = Object.freeze([]);

export function useFlags({ libTree, libTreeRef, pagesById, openPage, picked, organize, treeOps, nameWrite, reread, refile, fileOpen,
  renameLabel, deleteLabel, setStatus }) {
  const [menu, setMenu] = useState(null); // a slot's Flag menu: {ids, x, y, keyed}
  const [editor, setEditor] = useState(null); // {id, at}: the flag edited, where its editor opens
  const list = useMemo(() => treeFlags(libTree), [libTree]);
  const first = defaultFlag(list);

  // A page's labels as its next write starts from (the ids the tree has):
  // the open page's live ones, any other's from its row (App's page rows,
  // libraryUtils.pageBlocksOf `_labels`).
  const labelsOf = (id) => (id === openPage.id ? filedIn(libTree.labels, openPage.labels) : pagesById.get(id)?._labels || NONE);
  const of = (id) => (id === openPage.id ? pageFlags(libTree, openPage.labels) : pagesById.get(id)?._flags || NONE);

  const failed = (err) => setStatus(t("Could not change the flag: {message}", { message: err.message || err }));
  // Flag `id` (called `name`) on or off pages `ids`, as a delta the server
  // resolves against each page as it stands (`{add}` / `{remove}`), so a
  // label another writer put on meanwhile stays; it goes to every page,
  // whatever the listing last showed of it. The open page alone is
  // filed as its label field files it, so its header shows the change at
  // once; any other page, or several, in one batch that keeps the
  // selection. One page says nothing (its mark is the answer).
  async function setFlag(ids, id, on, name = libTree.labels.get(id)?.name || "") {
    const delta = { labels: on ? { add: [id] } : { remove: [id] } };
    if (ids.length === 1 && ids[0] === openPage.id) {
      const labels = labelsOf(ids[0]);
      const next = withFlag(labels, id, on);
      if (next !== labels) await fileOpen({ labels: next }, delta);
      return;
    }
    await refile(ids, () => delta,
      (n) => (on ? t("Flag {n} pages “{name}”", { n, name }) : t("Take the flag “{name}” off {n} pages", { n, name })),
      (n) => (n < 2 ? "" : on ? tn("Flagged {n} page “{name}”.", "Flagged {n} pages “{name}”.", n, { name })
        : tn("Took the flag “{name}” off {n} page.", "Took the flag “{name}” off {n} pages.", n, { name })),
      { keepSelection: true });
  }
  const toggle = (ids, id) => setFlag(ids, id, flagGoesOn(ids.map(labelsOf), id));

  // A new flag made on the label tree, last: `make(tree)` says what it is
  // ({flag, name}, or a flag there is already), from the tree as the writes
  // before it left it, or as the listing reads now (`fresh`: the first
  // flag, which another tab may have made since this one read it). In the
  // queue of the writes that make labels by name (App's afterNameWrites),
  // so a double click makes one. → {id, name}.
  const makeFlag = (make, fresh = false) => nameWrite(async () => {
    if (fresh) await reread();
    const tree = libTreeRef.current;
    const made = make(tree);
    if (made.id) return made;
    const id = makeId();
    await treeOps("labels", [{ op: "insert", id, parent: "labels", content: made.name, props: { flag: made.flag } }]);
    return { id, name: made.name };
  });

  // The default flag on pages `ids`, or off when every one carries it; the
  // first click in a workspace without a flag makes it (the first glyph,
  // its name free among the labels: never a plain label turned into one).
  async function toggleFirst(ids) {
    if (!organize || !ids.length) return;
    try {
      const flag = list[0] || await makeFlag((tree) => treeFlags(tree)[0]
        || { flag: FIRST_FLAG, name: freeLabelName(tree, t(FLAG_ICONS[0].name)) }, true);
      await (list[0] ? toggle(ids, flag.id) : setFlag(ids, flag.id, true, flag.name));
    } catch (err) {
      failed(err);
    }
  }

  // New flag: the next glyph's (flags.js nextFlag), on pages `ids`, its
  // editor open at `at`.
  async function newFlag(ids, at) {
    try {
      const { id, name } = await makeFlag(nextFlag);
      setEditor({ id, at });
      if (ids.length) await setFlag(ids, id, true, name);
    } catch (err) {
      failed(err);
    }
  }
  // One op on the label tree for flag `id`.
  const write = (op) => treeOps("labels", [op]).catch(failed);
  // Flag `id` to slot `to` of the flags (the editor's drag and arrow keys,
  // Make it the default flag at slot 0): one move on the label tree.
  const move = (id, to) => {
    const position = flagPosition(libTree, id, to);
    if (position) write({ op: "move", id, parent: "labels", position });
  };

  // The keys 1–9 while the library has a selection, read off the window as
  // the text highlighters' are (pdf/useTextHighlighter.js), the latest
  // selection and flags through a ref.
  const keys = useRef(null);
  keys.current = { picked, list, toggle };
  const keyed = organize && !!picked?.size && list.length > 0;
  useEffect(() => {
    if (!keyed) return undefined;
    const onKey = (e) => {
      const n = flagKey(e, {
        inField: isTextField(document.activeElement),
        dialog: !!document.querySelector(".reportOverlay:not([data-leaving])"),
        menu: !!document.querySelector(".ctxMenu:not([data-leaving])"),
      });
      const { picked: ids, list: flags, toggle: flip } = keys.current;
      const flag = n ? flags[n - 1] : null;
      if (!flag || !ids?.size) return;
      e.preventDefault();
      flip([...ids], flag.id).catch(failed);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [keyed]); // eslint-disable-line react-hooks/exhaustive-deps
  // A plain label made a flag (the next glyph's look), its editor open.
  async function turnIntoFlag(id, at) {
    await write({ op: "set", id, props: { flag: nextFlag(libTree).flag } });
    setEditor({ id, at });
  }

  const menuRows = (ids, close, at, { keyed: named = false } = {}) => (
    <FlagMenuRows flags={list} keyed={named} carried={(id) => ids.length > 0 && ids.every((p) => labelsOf(p).includes(id))}
      onToggle={(id, on) => { close(); setFlag(ids, id, on).catch(failed); }}
      onNew={() => { close(); newFlag(ids, at()); }}
      onEdit={() => { close(); setEditor({ id: list[0].id, at: at() }); }} />
  );

  const slot = (page, className = "", size = 14) => (
    <FlagSlot flags={of(page.id)} first={first} className={className} size={size}
      {...(organize ? {
        onSet: () => toggleFirst([page.id]),
        onClear: (id) => setFlag([page.id], id, false).catch(failed),
        // in the library its keys are named (the open page's slot is none of its)
        onMenu: (event) => setMenu({ ids: [page.id], x: event.clientX, y: event.clientY, keyed: !!picked }),
      } : {})} />
  );

  // the editor's flag, while it is one
  const edited = editor && libTree.labels.get(editor.id);
  const surfaces = (
    <>
      {menu ? (
        <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)}>
          {menuRows(menu.ids, () => setMenu(null), () => ({ x: menu.x, y: menu.y }), { keyed: menu.keyed })}
        </ContextMenu>
      ) : null}
      {edited?.flag ? (
        <FlagEditor key={edited.id} flags={list} flag={edited} at={editor.at} onClose={() => setEditor(null)}
          onPick={(id) => setEditor({ ...editor, id })}
          onNew={() => newFlag([], editor.at)}
          onRename={(name) => renameLabel(edited.id, name)}
          onLook={(patch) => write({ op: "set", id: edited.id, props: { flag: { ...edited.storedFlag, ...patch } } })}
          onMove={move} onStatus={setStatus}
          onPlain={() => write({ op: "set", id: edited.id, props: { flag: null } })}
          onDelete={() => deleteLabel(edited.id)} />
      ) : null}
    </>
  );

  return { list, of, slot, menuRows, toggleFirst, edit: (id, at) => setEditor({ id, at }), turnIntoFlag, surfaces };
}
