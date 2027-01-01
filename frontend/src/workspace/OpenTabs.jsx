// The tab strip (OpenTabs): the topbar's, and each group's over its page
// (workspace/TabGroups.jsx), with Chrome's tab groups drawn in it
// (stripGroups.js, docs/dev/strip_groups.md).
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import FileIcon from "../shared/ui/FileIcon.jsx";
import { FlagMarks } from "../library/Flags.jsx";
import { PinIcon, XIcon } from "../shared/ui/Icons";
import { useWheelPan } from "../shared/ui/wheelPan";
import { dragPageTab, useTabDrag } from "./pageTabDrag.js";
import { menuPress } from "../shared/ui/press.js";
import { LazyBoundary, lazySurface } from "../shared/ui/lazy.jsx";
import { Chevron } from "../shared/ui/MotionWidgets";
import ListMotion from "../shared/ui/ListMotion";
import { stepIndex } from "../shared/ui/listKeys.js";
import { t } from "../shared/i18n/i18n.js";
import { collapseHeir, groupTint, stepTarget, stripRuns } from "./stripGroups.js";

const OpenTabsMenu = lazySurface(() => import("./OpenTabsMenu.jsx"));

// The topbar's tab strip (Chrome-style). Each tab leads with its page's kind
// icon (`kindOf(id)` → {format, file}: its document's format, "" for none,
// and a synced folder's file's name, whose kind's icon it is); pinned tabs come
// first, keep their title and carry a pin (click to unpin) where the close
// button would be. Where a pointer hovers, a tab in the background shows its
// close button under it only (app.css .tabClose). A page's flags (`flagsOf(id)`, library/useFlags.jsx)
// follow its title, at most three, in the all-tabs list too.
// The strip keeps the active tab in view, pans with a plain mouse wheel, and
// when it overflows fades its right edge and shows a "⌄ n" button whose
// popover lists every open tab with a filter. The tabs are a list that moves
// (ListMotion, docs/dev/ui-design.md "Lists that change"): one opened rises
// in, one closed sinks back out where it stood, and the others glide to
// their places; tabs read from elsewhere (this browser's cache, the server's
// copy) come `still`.
// A run of tabs in a group (Chrome's tab groups, workspace/stripGroups.js,
// docs/dev/strip_groups.md) has its chip before it: a click collapses the
// group (`onGroupChange`, opening first the nearest tab outside it when the
// strip's page is in it), a right-click opens its editor (`onGroupMenu`,
// with the chip), a drag or Ctrl+←/→ carries the whole group. An open group
// is underlined from its chip to its last tab, each item drawing its
// stretch (.stripGroupLine), and its active tab is outlined in the colour,
// the outline flaring into the line as Chrome draws it (.stripGroupOutline).
// A collapsed run's tabs leave the strip but for the active one. A dragged
// tab hands `onReorder` the tab it is over, `{group}` for a chip, or null
// for the strip's empty end, past the last item.
//
// From the keyboard the strip is one Tab stop, the open tab (or the item the
// focus is on): ← and → move along the tabs and the chips, Home and End to
// the ends, Enter or Space opens a tab or folds a chip's group, Delete
// closes a tab that is not pinned, and Ctrl+←/→ carries a tab or a group past
// its neighbour as the menu's Move left and Move right do.
const TAB_FADE = 40; // the right-edge fade the active tab keeps clear of
// Until the person has pressed or typed anything in this window, what
// changes the strip is the window loading (its tabs read back, the page it
// opened on getting its tab): nothing moves for that.
let acted = false;
const onAct = (event) => {
  if (!event.isTrusted) return;
  acted = true;
  window.removeEventListener("pointerdown", onAct, true);
  window.removeEventListener("keydown", onAct, true);
};
window.addEventListener("pointerdown", onAct, true);
window.addEventListener("keydown", onAct, true);

export function OpenTabs({
  tabs,
  activeId,
  still = false,
  kindOf,
  flagsOf,
  menuOpen = false,
  onMenuOpenChange,
  onReorder,
  onOpen,
  onClose,
  onTogglePin,
  onContext,
  groupId = null,
  moves,
  onGroupChange,
  onGroupMenu,
}) {
  const drag = useTabDrag();
  const draggingId = drag?.from === groupId ? drag.key : null;
  const hint = drag?.drop?.to === groupId ? drag.drop.index : null;
  const cancel = useRef(null);
  useLayoutEffect(() => () => cancel.current?.(), []);
  const stripRef = useRef(null);
  const tabElements = useRef(new Map());
  const wheelPan = useWheelPan();
  const setStrip = useCallback((el) => { stripRef.current = el; wheelPan(el); }, [wheelPan]);
  // Whether the tabs overflow the strip, and whether it is scrolled to its
  // end (nothing hidden on the right: the fade goes).
  const [overflow, setOverflow] = useState({ over: false, atEnd: true });
  const measure = useCallback(() => {
    const el = stripRef.current;
    if (!el) return;
    const over = el.scrollWidth > el.clientWidth + 1;
    const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 1;
    setOverflow((o) => (o.over === over && o.atEnd === atEnd ? o : { over, atEnd }));
  }, []);
  // Scroll the strip so that `item` is in view, clear of the fade on the
  // right. Positions are in the strip's content (offsetLeft; the strip is
  // the offset parent).
  const reveal = (item) => {
    const strip = stripRef.current;
    if (!strip || !item) return;
    const left = item.offsetLeft;
    const right = left + item.offsetWidth + TAB_FADE - strip.clientWidth;
    if (strip.scrollLeft > left) strip.scrollLeft = Math.max(0, left);
    else if (strip.scrollLeft < right) strip.scrollLeft = right;
  };
  // The open tab stays in view, as the strip's width changes too: the "⌄ n"
  // button and an opened page's own buttons take some of it.
  useLayoutEffect(() => {
    const show = () => { reveal(tabElements.current.get(activeId)); measure(); };
    show();
    const observer = new ResizeObserver(show);
    observer.observe(stripRef.current);
    return () => observer.disconnect();
  }, [activeId, tabs, measure]);
  // The strip stops overflowing (tabs closed): the menu has nothing to add.
  useEffect(() => { if (!overflow.over && menuOpen) onMenuOpenChange?.(false); }, [overflow.over, menuOpen, onMenuOpenChange]);

  useEffect(() => { if (overflow.over) OpenTabsMenu.preload(); }, [overflow.over]);
  const select = (tab) => {
    // A split can show a selected tab in a pane that isn't live yet.
    if (groupId || tab.id !== activeId) onOpen(tab.id);
  };
  const kindIcon = (tab, size) => {
    const kind = kindOf?.(tab.id);
    if (kind?.icon) return <kind.icon size={size} />;
    return <FileIcon path={kind?.file} format={kind?.format || ""} size={size} />;
  };
  // A press on a chip: its group collapses or opens. Collapsing the group the
  // strip's page is in opens the nearest tab outside it first (null: the
  // library), as Chrome does.
  const toggleGroup = (group) => {
    const heir = group.collapsed ? undefined : collapseHeir(tabs, group.id, activeId);
    onGroupChange?.(group.id, { collapsed: !group.collapsed });
    if (heir !== undefined) onOpen(heir);
  };
  // What the strip draws, in order: each group's chip before its run (with
  // the index of the run's first tab, where a drop before the chip lands),
  // and the tabs, a collapsed run's left out but for the active one, the
  // run's last marked where its underline ends.
  const drawn = stripRuns(tabs).flatMap((run) => (run.group ? [
    { group: run.group, first: tabs.indexOf(run.tabs[0]) },
    ...run.tabs.filter((tab) => !run.group.collapsed || tab.id === activeId).map((tab) => ({ tab, end: tab === run.tabs[run.tabs.length - 1] })),
  ] : [run]));
  const keyOf = (item) => (item.group ? `group:${item.group.id}` : item.tab.id);
  // The strip's Tab stop: the item the focus is on, else the open tab.
  const [focused, setFocused] = useState(null);
  const keys = drawn.map(keyOf);
  const stop = [focused, activeId].find((key) => keys.includes(key)) ?? keys[0];
  const onStripKey = (event) => {
    const items = [...stripRef.current.querySelectorAll("[role=tab], .stripGroupPill")];
    const at = items.indexOf(event.target);
    if (at < 0 || event.altKey || event.shiftKey) return;
    const { tab, group } = drawn.find((one) => keyOf(one) === event.target.closest("[data-motion-key]").dataset.motionKey);
    const dir = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    const next = stepIndex(event.key, at, items.length, { axis: "x", wrap: true });
    if (event.ctrlKey || event.metaKey) {
      const moved = group ? { group: group.id } : tab.id;
      const beside = dir && stepTarget(tabs, moved, dir);
      if (!beside) return;
      onReorder(moved, beside);
    } else if (next != null) items[next].focus();
    else if (event.key === "Enter" || event.key === " ") { if (group) toggleGroup(group); else select(tab); }
    else if (tab && !tab.pinned && event.key === "Delete") {
      (items[at + 1] || items[at - 1])?.focus();
      onClose(tab.id);
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };
  // The chip: an item as tall as a tab (a drop or a drag takes it like one,
  // and its stretch of the underline stands where the tabs' do) holding the
  // group's pill, the button: the control the keyboard reaches, zoomed with
  // the Interface size as every control is, while the item is not.
  const chip = ({ group, first }) => {
    const key = keyOf({ group });
    const name = group.title.trim();
    return (
      <div key={key} data-motion-key={key} data-strip-group={group.id}
        className={`stripGroupChip${draggingId === key ? " dragging" : ""}`}
        style={groupTint(group.color)}
        title={group.collapsed ? t("{name}: click to show its tabs, right-click for more", { name: name || t("Unnamed group") })
          : t("{name}: click to hide its tabs, right-click for more", { name: name || t("Unnamed group") })}
        data-tab-index={first}
        onClick={() => toggleGroup(group)}
        {...menuPress((event) => {
          event.preventDefault();
          onGroupMenu?.(group.id, event.currentTarget);
        })}
      >
        <span role="button" tabIndex={stop === key ? 0 : -1} aria-expanded={!group.collapsed} aria-label={name || t("Unnamed group")}
          className={`stripGroupPill${name ? "" : " unnamed"}`}>{name}</span>
        {group.collapsed ? null : <span className="stripGroupLine" aria-hidden="true" />}
      </div>
    );
  };

  const tabEl = (tab, end) => {
    const i = tabs.indexOf(tab);
    return (
      <div
        key={tab.id}
        data-motion-key={tab.id}
        role="tab"
        tabIndex={stop === tab.id ? 0 : -1}
        aria-selected={tab.id === activeId}
        ref={(element) => {
          if (element) tabElements.current.set(tab.id, element);
          else tabElements.current.delete(tab.id);
        }}
        className={`tab ${tab.id === activeId ? "active" : ""} ${draggingId === tab.id ? "dragging" : ""} ${tab.pinned ? "pinned" : ""}${tab.group ? " grouped" : ""}${end ? " groupEnd" : ""}`}
        style={tab.group ? groupTint(tab.group.color) : undefined}
        title={tab.title}
        data-tab-index={i}
        onClick={() => select(tab)}
        {...menuPress((event) => {
          event.preventDefault();
          onContext(tab, event.clientX, event.clientY);
        })}
      >
        {tab.group && !tab.group.collapsed ? <span className={tab.id === activeId ? "stripGroupOutline" : "stripGroupLine"} aria-hidden="true" /> : null}
        <span className="tabKind">{kindIcon(tab, 14)}</span>
        <span className="tabTitle">{tab.title}</span>
        <FlagMarks flags={flagsOf(tab.id)} className="tabFlags" />
        {tab.pinned ? (
          <button
            className="uiClose tabClose tabPin"
            tabIndex={-1}
            onClick={(event) => {
              event.stopPropagation();
              onTogglePin?.(tab.id);
            }}
            title={t("Unpin tab")}
            aria-label={t("Unpin tab")}
          >
            <PinIcon filled size={14} />
          </button>
        ) : (
          <button
            className="uiClose tabClose"
            tabIndex={-1}
            onClick={(event) => {
              event.stopPropagation();
              onClose(tab.id);
            }}
            title={t("Close tab")}
            aria-label={t("Close {title}", { title: tab.title })}
          >
            <XIcon size={14} />
          </button>
        )}
      </div>
    );
  };

  const items = drawn.map((item) => (item.group ? chip(item) : tabEl(item.tab, item.end)));
  if (hint != null) {
    // Anchor the marker in the visible list. A collapsed group may end
    // with just its chip, and an empty pane has only the marker.
    let at = drawn.findIndex(({ first, tab }) => (first ?? tabs.indexOf(tab)) >= hint);
    if (at < 0) at = items.length;
    // Dropping on the first member joins its group, just inside the chip.
    else if (drawn[at].group && drag.drop.over && drawn[at + 1]?.tab?.id === drag.drop.over) at++;
    // Key the gap so moving the marker never reinserts the tab holding
    // pointer capture, even when one mouse move crosses the whole strip.
    items.splice(at, 0, <span key={`gap:${at}`} className="tabInsertion" aria-hidden="true" />);
  }

  return (
    <>
      <div ref={setStrip} role="tablist" data-guide="header.tabs"
        data-tab-strip={groupId}
        className={`tabStrip${overflow.over && !overflow.atEnd && hint == null ? " fadeEnd" : ""}`}
        onKeyDown={onStripKey} onScroll={measure}
        onFocus={(event) => {
          // a press on a tab leaves the focus off the strip: the next key is the page's
          if (event.target.matches('[role="tab"]:not(:focus-visible)')) event.target.blur();
          else {
            const item = event.target.closest("[data-motion-key]");
            reveal(item);
            setFocused(item?.dataset.motionKey ?? null);
          }
        }}
        onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(null); }}
        onPointerDown={(event) => {
          cancel.current?.();
          cancel.current = dragPageTab(event, groupId, tabs, onReorder, moves);
        }}>
        {/* Measured in the window: a close that narrows a strip scrolled to
            its end scrolls it back, and the tabs before the one closed
            glide over its place from the left. */}
        <ListMotion keys={keys} still={still || !acted}
          enter="rise" leave="tab" strip={["role", "aria-selected", "data-strip-group"]}>
          {items}
        </ListMotion>
      </div>
      {overflow.over ? (
        <span data-popover="tabs" className="popoverAnchor tabsMenuAnchor">
          <button
            className={`iconBtn tabsMenuBtn ${menuOpen ? "activeIcon" : ""}`}
            onClick={() => onMenuOpenChange?.(!menuOpen)}
            title={t("All open tabs")}
            aria-label={t("All open tabs")}
            aria-expanded={menuOpen}
          >
            <Chevron open={menuOpen} dir="down" size={14} />
            <span className="tabsMenuCount">{tabs.length}</span>
          </button>
          {menuOpen ? (
            <LazyBoundary>
              <OpenTabsMenu tabs={tabs} activeId={activeId} kindIcon={kindIcon} flagsOf={flagsOf}
                select={select} onClose={onClose} onMenuOpenChange={onMenuOpenChange} />
            </LazyBoundary>
          ) : null}
        </span>
      ) : null}
    </>
  );
}

// Keeps the top bar's height while the tabs are in the pane headers.
export function TabReturnStrip() {
  const drag = useTabDrag();
  return (
    <div className={`tabStrip${drag?.drop?.back ? " returnHere" : ""}`} data-tab-return="" aria-hidden="true">
      {drag?.drop?.back ? t("Move to the other pane") : null}
    </div>
  );
}
