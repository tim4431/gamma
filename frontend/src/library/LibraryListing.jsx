// The home listing: the rows or cards of `items` (App's homeItems), drawn a
// chunk at a time as they are scrolled to, moving as ListMotion moves a list
// (docs/dev/home_library.md). A synced folder's directory has its own
// (explorer/FolderTree.jsx).
import { useEffect, useRef, useState } from "react";
import { t } from "../shared/i18n/i18n.js";
import { FilePlusIcon, FolderPlusIcon } from "../shared/ui/Icons";
import ListMotion from "../shared/ui/ListMotion";
import { ListSearchElsewhere } from "./FileBrowser";
import { useItemKeys } from "./itemKeys.js";
import { NameField, libraryItem } from "./LibraryItems.jsx";

// A listing starts with a chunk of its items and takes the next one while
// AHEAD of it is still out of sight, so the wheel meets no end of the list.
// A chunk is taller than a window with AHEAD under it, or a listing just
// opened (each letter of the filter opens one) would draw two.
const CHUNK = 30;
const AHEAD = "300px";
function useChunks(scope, total) {
  const [drawn, setDrawn] = useState({ scope, count: CHUNK });
  if (drawn.scope !== scope) setDrawn({ scope, count: CHUNK }); // another listing begins at its start, one come back to as well
  const { count } = drawn;
  const more = () => setDrawn({ scope, count: count + CHUNK });
  const end = useRef(null);
  useEffect(() => {
    if (!end.current) return undefined;
    const near = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) more(); },
      { root: end.current.closest(".blockList"), rootMargin: `${AHEAD} 0px` });
    near.observe(end.current);
    return () => near.disconnect();
  }, [scope, count, total]);
  return { count, more, end };
}

// The time an item shows, the one its listing is sorted by: when it was
// viewed (or changed, for one not viewed lately, as the sort has it), when
// it was added, else when it was changed. The date column is headed by it.
const stampOf = (item, sort) => (sort === "viewed" ? item._viewedAt || item._updatedAt : sort === "created" ? item._createdAt : item._updatedAt);
const dateTitle = (sort) => (sort === "viewed" ? t("Viewed") : sort === "created" ? t("Added") : t("Modified"));

// New page and New folder, on one line over the listing whatever its view;
// null for one that cannot be made here. While `naming`, the folder's name
// is typed in its button's place; one left empty makes nothing.
export function NewLine({ onPage, onFolder, naming, onNaming }) {
  if (!onPage && !onFolder) return null;
  return (
    <div className="folderNewLine">
      {onPage ? (
        <button type="button" className="folderRow folderNewBtn" onClick={onPage} title={t("Start a blank page here")}>
          <FilePlusIcon size={16} /><span className="folderName">{t("New page")}</span>
        </button>
      ) : null}
      {!onFolder ? null : naming ? (
        <div className="folderRow folderNewRow">
          <FolderPlusIcon size={16} />
          <NameField className="folderNewInput" placeholder={t("Folder name…")} onCancel={() => onNaming(false)}
            onName={(name) => { onNaming(false); if (name.trim()) onFolder(name.trim()); }} />
        </div>
      ) : (
        <button type="button" className="folderRow folderNewBtn" onClick={() => onNaming(true)}>
          <FolderPlusIcon size={16} /><span className="folderName">{t("New folder")}</span>
        </button>
      )}
    </div>
  );
}

// `library` is what the items are drawn from (LibraryItems.jsx libraryItem),
// `sort` the listing's; `scope` names the listing (its view, folder, label,
// kinds, sort and filter: another scope is another list, drawn from its
// start with nothing moving), `still` a change that moves nothing (App's
// homeStill), `title` what it lists, `onBlank` a click on none of it.
// `search`: with a filter, {query, matches, keyLabel, onSearch}, the offer
// to search past it, on the row after its matches.
export default function LibraryListing({ library, items, cards, sort, scope, still, title, search, listRef, onBlank }) {
  const { count, more, end } = useChunks(scope, items.length);
  const shown = items.slice(0, count);
  const listed = search && search.matches <= shown.length ? shown.toSpliced(search.matches, 0, { key: "search" }) : shown;
  const { stop, groupProps } = useItemKeys({ library, items: listed, scope, cards, onSearch: search?.onSearch });
  const rows = listed.map((item) => (item.key === "search" ? <ListSearchElsewhere key="search" {...search} tabbable={stop === "search"} />
    : libraryItem(library, item, { itemKey: item.key, card: cards, stamp: stampOf(item, sort), dim: !!search && !item._match, tabbable: item.key === stop })));
  return (
    <>
      <div className={cards ? "fileGrid" : "fileList"} ref={listRef} aria-label={title} {...groupProps}
        onClick={(e) => { if (e.target === e.currentTarget) onBlank(); }}>
        {!cards && shown.length ? (
          <div className="fileListHead" aria-hidden="true">
            <span className="fileListHeadName">{t("Name")}</span>
            <span className="fileRowKind">{t("Kind")}</span>
            <span className="fileRowDate">{dateTitle(sort)}</span>
            <span className="fileRowPinSlot" />
            <span className="ctlBtn fileRowMenu fileRowMenuSlot" />
          </div>
        ) : null}
        <ListMotion keys={shown.map((item) => item.key)} scope={`${scope}|${count}`} still={still} strip={["data-item"]}
          enter={cards ? "card" : "fade"} leave={cards ? "card" : "row"}>{rows}</ListMotion>
      </div>
      {items.length > shown.length ? (
        <button type="button" ref={end} className="loadMoreBtn" onClick={more}>
          {t("Showing {shown} of {total} — load more", { shown: shown.length, total: items.length })}
        </button>
      ) : null}
    </>
  );
}
