// The library's items as it draws them: a page, a folder or a label, as a
// row of the list or as a card of the grid and the strips. What a press on
// one does goes through `actions`, App's itemActions, each told the item's
// kind ("page", "folder", "label") and id. libraryItem, at the end, reads
// what an item shows off the library.
import { useRef } from "react";
import { t, tn } from "../shared/i18n/i18n.js";
import { composing } from "../shared/lib/hotkeys.js";
import FileKindIcon from "../shared/ui/FileIcon.jsx";
import { FileGlyph, FolderGlyph, FolderIcon, LabelGlyph, LabelIcon, PinIcon, XIcon } from "../shared/ui/Icons";
import { MenuButton } from "../shared/ui/Menus";
import { menuPress } from "../shared/ui/press.js";
import { StateTag } from "../shared/ui/StateTag";
import { CardLabels, PageCard, SelectCheck } from "./FileBrowser";
import { FlagMark } from "./Flags.jsx";
import { NO_LABEL, folderPath, formatFullDate, formatRelativeTime, formatShortDate, labelName, pageKindLabel } from "./libraryUtils";

const classes = (...names) => names.filter(Boolean).join(" ");
const stop = (e) => e.stopPropagation();

// An item's name being typed: Enter and leaving the field give it
// (`onName(text)`) once, Esc gives it up (`onCancel()`).
export function NameField({ name = "", className, placeholder, onName, onCancel }) {
  const over = useRef(false);
  const end = (then) => { if (!over.current) { over.current = true; then(); } };
  const give = (e) => { const { value } = e.currentTarget; end(() => onName(value)); };
  return (
    <input autoFocus className={className} defaultValue={name} placeholder={placeholder} aria-label={placeholder || t("Rename")}
      onClick={stop} onDoubleClick={stop} onBlur={give}
      onKeyDown={(e) => {
        if (composing(e)) return;
        if (e.key === "Enter") { e.preventDefault(); give(e); } else if (e.key === "Escape") end(onCancel);
      }} />
  );
}

// What a screen reader says of an item, whose label stands for all it holds:
// its name, then a page's kind ("PDF", "Page"), or "Folder" or "Label" and
// how many pages it has.
const spoken = ({ kind, name, page, count }) => [name, page ? pageKindLabel(page._doc) : kind === "folder" ? t("Folder") : t("Label"),
  page ? "" : pagesOf(count)].filter(Boolean).join(", ");

// What the element of every item has, a row's or a card's: its key among the
// items (itemKeys.js, ListMotion), its state, its presses, and its drags
// where the library may be organized. `menu` is false for one with no menu,
// or a card's, which PageCard gives it; `opens` a card a click opens rather
// than selects.
function itemProps({ kind, id, itemKey, name, page, count, selected, renaming, organize, tabbable, actions }, { menu = true, opens = false } = {}) {
  return {
    "data-item": itemKey,
    ...(renaming ? {} : { role: "option", "aria-selected": selected, "aria-label": spoken({ kind, name, page, count }) }),
    tabIndex: tabbable ? 0 : -1,
    onClick: (e) => (opens ? actions.open(kind, id) : actions.click(kind, id, e)),
    // (a tap opens where a click selects: ui-design.md, Device questions)
    onDoubleClick: opens ? undefined : () => { if (!renaming) actions.open(kind, id); },
    ...menuPress(menu ? (e) => actions.menu(kind, id, e) : null),
    ...(organize ? {
      draggable: kind !== "label" && !renaming && !opens,
      onDragStart: (e) => actions.drag(kind, id, e),
      onDragEnd: () => actions.dragEnd(),
      onDragOver: (e) => actions.over(kind, id, e),
      onDragLeave: () => actions.leave(),
      onDrop: (e) => actions.drop(kind, id, e),
    } : {}),
  };
}

const RenameField = ({ kind, id, name, className, actions }) => (
  <NameField name={name} className={className} onName={(text) => actions.rename(kind, id, text)} onCancel={() => actions.renameEnd(kind)} />
);

const PinButton = ({ kind, id, pinned, className, actions }) => (
  <button type="button" tabIndex={-1} className={classes("pinBtn", className, pinned && "pinned")} title={pinned ? t("Unpin") : t("Pin to top")}
    onClick={(e) => { stop(e); actions.pin(kind, id, !pinned); }}><PinIcon filled={pinned} size={14} /></button>
);

// The columns every row ends in, so they line up down the list and under its
// header: the kind ("PDF", "Page", a folder's or a label's page count), the
// date, the pin and the "⋯", the last two kept empty where there is none.
function RowEnd({ kind, stamp, date, pin = null, menu }) {
  return (
    <>
      <span className="fileRowKind">{kind}</span>
      <span className="fileRowDate" title={formatFullDate(stamp) || undefined}>{date}</span>
      {pin || <span className="fileRowPinSlot" aria-hidden="true" />}
      {menu ? <MenuButton className="fileRowMenu" tabIndex={-1} open={menu} /> : <span className="ctlBtn fileRowMenu fileRowMenuSlot" aria-hidden="true" />}
    </>
  );
}
const menuOf = ({ kind, id, actions }) => (e) => actions.menu(kind, id, e);
const pagesOf = (count) => tn("{n} page", "{n} pages", count);

const pageTip = (name) => t("{content}\nClick to select · double-click to open", { content: name });
function folderTip({ path, synced, organize }) {
  return `${path}\n${!organize ? t("Click to select · double-click to open")
    : synced ? t("Click to select · double-click to open · right-click to rename or stop syncing")
    : t("Click to select · double-click to open · right-click to rename or delete · drop a page or folder to move it in")}`;
}
const labelTip = ({ none, organize }) => (none ? t("Pages without any label · double-click to open · drop a page to clear its labels")
  : organize ? t("Click to select · double-click to open · right-click to rename or delete · drop a page to label it")
  : t("Click to select · double-click to open"));

function PageRow(props) {
  const { page, name, here, over, dim, selected, selecting, renaming, canPin, fileLabels, stamp, date, actions } = props;
  return (
    <div className={classes("fileRow rowMenuHost", dim && "homeDim", over, selected && "selected")} title={pageTip(name)}
      data-motion-key={props.itemKey} data-guide="home.card" {...itemProps(props)}>
      <span className="fileRowIcon">{selecting && selected ? <SelectCheck /> : <FileGlyph format={page._doc?.format} />}</span>
      {renaming ? <RenameField {...props} className="fileRowRename" /> : <span className="fileRowName">{name}</span>}
      <CardLabels className="fileRowLabels" folders={page._folderChips} labels={page._labelChips} here={here} inside={page._path} pages={page._subPages}
        mode={fileLabels} onLabelMenu={(label) => (e) => actions.menu("label", label, e)} />
      {props.flagSlot}
      <RowEnd kind={pageKindLabel(page._doc)} stamp={stamp} date={date} menu={menuOf(props)}
        pin={canPin ? <PinButton {...props} pinned={!!page._pinned} className="fileRowPin" /> : null} />
    </div>
  );
}

function FolderRow(props) {
  const { name, synced, keeper, count, over, dim, selected, selecting, renaming, stamp, date } = props;
  return (
    <div className={classes("folderRow rowMenuHost", dim && "homeDim", over, selected && "selected")} title={folderTip(props)}
      data-motion-key={props.itemKey} {...itemProps(props)}>
      <span className="fileRowIcon">{selecting && selected ? <SelectCheck />
        : synced ? <FileKindIcon root size={16} badge={keeper?.badge} /> : <FolderIcon size={16} />}</span>
      {renaming ? <RenameField {...props} className="folderNewInput" /> : <span className="folderName">{name}</span>}
      {keeper ? <span className="folderKeeper"><StateTag state={keeper} className="keeperTag" /></span> : null}
      <RowEnd kind={synced ? tn("{n} file", "{n} files", count) : pagesOf(count)} stamp={stamp} date={date} menu={menuOf(props)} />
    </div>
  );
}

function LabelRow(props) {
  const { name, flag, none, count, over, dim, selected, selecting, stamp, date } = props;
  return (
    <div className={classes("folderRow labelRow rowMenuHost", dim && "homeDim", over, selected && "selected")} title={labelTip(props)}
      data-motion-key={props.itemKey} {...itemProps(props, { menu: !none })}>
      <span className="fileRowIcon">{selecting && selected ? <SelectCheck />
        : flag ? <FlagMark flag={flag} size={16} /> : <LabelIcon size={16} strokeDasharray={none ? "2 1.5" : undefined} />}</span>
      <span className="folderName">{name}</span>
      <RowEnd kind={pagesOf(count)} stamp={stamp} date={date} menu={none ? null : menuOf(props)} />
    </div>
  );
}

// `strip`: a card of Recently viewed ("recent", which a click opens and its
// × takes off) or of Pinned ("pinned"), "" in the grid.
function PageTile(props) {
  const { page, id, name, here, snap, strip, over, dim, selected, selecting, renaming, canPin, fileLabels, date, actions } = props;
  const recent = strip === "recent";
  return (
    <PageCard className={classes(dim && "homeDim", over, selected && "selected")} data-motion-key={strip ? undefined : props.itemKey}
      data-guide={strip ? undefined : "home.card"} {...itemProps(props, { menu: false, opens: recent })} onMenu={menuOf(props)}
      glyph={<FileGlyph format={page._doc?.format} />} snap={snap} preview={page._preview} title={name} tip={recent ? name : pageTip(name)}
      kind={pageKindLabel(page._doc)} time={date}
      folders={page._folderChips} labels={page._labelChips} here={here} inside={page._path} pages={page._subPages} labelMode={fileLabels}
      renameNode={renaming ? <RenameField {...props} className="tileRenameInput" /> : null}
      checked={selecting && selected} flags={props.flagSlot}>
      {recent ? (
        <button type="button" tabIndex={-1} className="uiClose uiCloseSm pageCardClose" title={t("Remove from Recently viewed")}
          aria-label={t("Remove from Recently viewed")} onClick={(e) => { stop(e); actions.forget(id); }}><XIcon size={14} /></button>
      ) : canPin ? <PinButton {...props} pinned={!!page._pinned} className="tilePinBtn" /> : null}
    </PageCard>
  );
}

// A synced folder's card wears the synced folder's glyph, its arrows in its
// sync's tone, and names the computer that keeps it, or says what it is.
function FolderTile(props) {
  const { name, synced, keeper, count, strip, over, dim, selected, selecting, renaming, fileLabels, date } = props;
  return (
    <PageCard className={classes(dim && "homeDim", over, selected && "selected")} data-motion-key={strip ? undefined : props.itemKey}
      {...itemProps(props, { menu: false })} onMenu={menuOf(props)}
      glyph={synced ? <FileKindIcon root badge={keeper?.badge} /> : <FolderGlyph />} title={name} tip={folderTip(props)}
      kind={!synced ? t("Folder") : keeper ? <StateTag state={keeper} className="keeperTag" /> : t("Synced folder")} count={count} time={date}
      labelMode={fileLabels} renameNode={renaming ? <RenameField {...props} className="tileRenameInput" /> : null}
      checked={selecting && selected}>
      {strip ? <PinButton {...props} pinned className="tilePinBtn" /> : null}
    </PageCard>
  );
}

function LabelTile(props) {
  const { name, flag, none, count, over, dim, selected, selecting, fileLabels, date } = props;
  return (
    <PageCard className={classes(dim && "homeDim", over, selected && "selected")} data-motion-key={props.itemKey}
      {...itemProps(props, { menu: false })} onMenu={none ? undefined : menuOf(props)}
      glyph={flag ? <FlagMark flag={flag} size={null} className="tileGlyph" /> : <LabelGlyph dashed={none} />} title={name} tip={labelTip(props)}
      kind={flag ? t("Flag") : t("Label")} count={count} time={date} labelMode={fileLabels} checked={selecting && selected} />
  );
}

const DRAWN = { row: { page: PageRow, folder: FolderRow, label: LabelRow }, card: { page: PageTile, folder: FolderTile, label: LabelTile } };

// Item {kind, id, page} of the listing or a strip, drawn from `library`, what
// App has of it: the trees and the counts, the folder or label open
// (`here`), the selection, what is renamed and dragged over (`dropClass(kind,
// id)`), the flags (useFlags), what this session may do and the File labels
// preference. `stamp`: the time it shows.
export function libraryItem(library, { kind, id, page }, { itemKey, stamp, card = false, strip = "", dim = false, tabbable = false, snap = null }) {
  const { tree, meta, here, selected, selecting, renaming, dropClass, keeperOf, flags, organize, canPin, fileLabels, actions } = library;
  const folder = kind === "folder" ? tree.folders.get(id) : null;
  const synced = !!folder?.mark;
  const Item = DRAWN[card ? "card" : "row"][kind];
  return (
    <Item key={itemKey} kind={kind} id={id} itemKey={itemKey} strip={strip} dim={dim} tabbable={tabbable}
      stamp={stamp} date={card ? formatRelativeTime(stamp) : formatShortDate(stamp)}
      selected={strip !== "recent" && selected[kind].has(id)} selecting={selecting} renaming={!strip && renaming[kind] === id} over={dropClass(kind, id)}
      organize={organize} fileLabels={fileLabels} actions={actions}
      {...(kind === "page" ? { page, name: page.content, here, snap, canPin, flagSlot: flags.slot(page, card ? "tileFlags" : "fileRowFlags") }
        : kind === "folder" ? { name: folder.name, path: folderPath(tree, id), synced, keeper: synced ? keeperOf(id) : null, count: meta.folder[id]?.count || 0 }
        : { name: labelName(tree, id), flag: tree.labels.get(id)?.flag || null, none: id === NO_LABEL, count: meta.label[id]?.count || 0 })} />
  );
}
