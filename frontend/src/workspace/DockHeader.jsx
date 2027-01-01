import React, { useCallback, useLayoutEffect, useRef, useState } from "react";
import { t } from "../shared/i18n/i18n.js";
import { ArrowDownIcon, ArrowLeftIcon, ArrowRightIcon, ArrowUpIcon, ChevronRightIcon, LayoutIcon,
  PinIcon, SplitColumnsIcon, SplitRowsIcon, TabGroupIcon, UndoIcon, XIcon } from "../shared/ui/Icons";
import { checked, ContextMenu, MenuDivider, MenuItem, MenuLabel } from "../shared/ui/Menus";
import { menuAnchor } from "../shared/ui/placement.js";
import { doublePress, isMenuKey, menuPress } from "../shared/ui/press.js";
import { dragDock } from "./dockDrag.js";

export const tabId = (id) => "dock-tab-" + id;
export const panelId = (id) => "dock-body-" + id;

// Right click, long press and the keyboard arrange windows. The overflow
// count only lists tabs. A tab command can target an inactive tab.
// Whole-pane commands always preserve the pane's current selection.
function LayoutMenu({ pane, panes, tools, dock, move, close, fold, folded, subject, tabsOnly, dismiss, ...anchor }) {
  const { active, side, tabs } = pane;
  const at = tabs.indexOf(subject);
  if (at < 0) return null;
  const { title, pinTools } = tools[subject];
  const grouped = tabs.length > 1;
  const others = panes.filter((p) => p !== pane);
  const same = panes.filter((p) => p.side === side);
  const place = same.indexOf(pane);
  const run = (fn) => () => { dismiss(); fn(); };
  const send = (zone) => run(() => move(zone.whole ? active : subject, zone));
  const horizontal = side === "bottom";
  const sides = [
    ["left", ArrowLeftIcon, t("Dock left"), t("Move group to left")],
    ["right", ArrowRightIcon, t("Dock right"), t("Move group to right")],
    ["bottom", ArrowDownIcon, t("Dock bottom"), t("Move group to bottom")],
  ];
  const choices = tabs.map((id) => (
    <MenuItem key={id} icon={tools[id].icon} {...checked(id === active, "menuitemradio")}
      onClick={run(() => dock.activate(id))}>{tools[id].title}</MenuItem>
  ));
  if (tabsOnly) return <ContextMenu {...anchor} onClose={dismiss} aria-label={t("Windows")}>{choices}</ContextMenu>;
  return (
    <ContextMenu {...anchor} onClose={dismiss} aria-label={t("Arrange windows")}>
      <MenuItem icon={XIcon} onClick={run(() => close(subject))}>{t("Close {title}", { title })}</MenuItem>
      <MenuItem icon={LayoutIcon} onClick={run(fold)}>{folded ? t("Expand window") : t("Collapse window")}</MenuItem>
      {pinTools && <MenuItem icon={PinIcon} onClick={run(pinTools.toggle)}>{pinTools.label}</MenuItem>}
      {grouped && <>
        {at > 0 && <MenuItem icon={ArrowLeftIcon} onClick={send({ side, target: tabs[at - 1], after: false, tab: true })}>{t("Move tab left")}</MenuItem>}
        {at + 1 < tabs.length && <MenuItem icon={ArrowRightIcon} onClick={send({ side, target: tabs[at + 1], tab: true })}>{t("Move tab right")}</MenuItem>}
        <MenuItem icon={horizontal ? SplitColumnsIcon : SplitRowsIcon} onClick={send({ side, target: tabs.find((id) => id !== subject) })}>
          {t("Split into separate pane")}
        </MenuItem>
        {sides.map(([dest, Icon, label]) => dest !== side && (
          <MenuItem key={dest} icon={Icon} onClick={send({ side: dest })}>{label}</MenuItem>
        ))}
      </>}
      {!!others.length && <>
        <MenuLabel>{t("Group {title} with", { title })}</MenuLabel>
        {others.map((p) => (
          <MenuItem key={p.id} icon={TabGroupIcon} onClick={send({ side: p.side, target: p.tabs.at(-1), tab: true })}>
            {p.tabs.map((id) => tools[id].title).join(" / ")}
          </MenuItem>
        ))}
        <MenuItem icon={TabGroupIcon} onClick={run(() => dock.group(panes, subject))}>{t("Group all windows here")}</MenuItem>
      </>}
      <MenuDivider />
      {place > 0 && <MenuItem icon={horizontal ? ArrowLeftIcon : ArrowUpIcon}
        onClick={send({ side, whole: true, target: same[place - 1].active, after: false })}>{horizontal ? t("Move left") : t("Move up")}</MenuItem>}
      {place + 1 < same.length && <MenuItem icon={horizontal ? ArrowRightIcon : ArrowDownIcon}
        onClick={send({ side, whole: true, target: same[place + 1].active })}>{horizontal ? t("Move right") : t("Move down")}</MenuItem>}
      {sides.map(([dest, Icon, label, groupLabel]) => dest !== side && (
        <MenuItem key={dest} icon={Icon} onClick={send({ side: dest, whole: true })}>{grouped ? groupLabel : label}</MenuItem>
      ))}
      <MenuItem icon={UndoIcon} onClick={run(dock.reset)}>{t("Restore default layout")}</MenuItem>
      {grouped && <><MenuDivider />{choices}</>}
    </ContextMenu>
  );
}

// Once icons and close targets alone no longer fit, show only complete
// tabs. Give the count's space back as soon as all tabs fit without it.
function useTabStrip(index, size, dragging) {
  const strip = useRef(null);
  const [capacity, setCapacity] = useState(size);
  useLayoutEffect(() => {
    if (size < 2) return;
    const row = strip.current;
    const fit = () => {
      const min = parseFloat(getComputedStyle(row.firstElementChild).minWidth);
      if (min && row.clientWidth) {
        const fitsAll = row.closest(".dockStrip").clientWidth >= size * min;
        setCapacity(fitsAll ? size : Math.max(1, Math.floor(row.clientWidth / min)));
      }
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(row);
    return () => observer.disconnect();
  }, [size]);
  useLayoutEffect(() => {
    // Reordering can move the same selection off-screen. Let a drag
    // scroll freely and reveal the selection again on drop or cancel.
    if (size > capacity && !dragging) strip.current.children[index]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [index, size, capacity, dragging]);
  return { strip, capacity, overflow: Math.max(0, size - capacity) };
}

export default function DockHeader({ pane, tools, dock, panes, move, close, onFold, folded = false, slotRef, lastPress }) {
  const { active, tabs } = pane;
  const grouped = tabs.length > 1;
  const { strip, capacity, overflow } = useTabStrip(tabs.indexOf(active), tabs.length, !!dock?.preview);
  const overflowButton = useRef(null);
  const drag = useRef(null);
  const [menu, setMenu] = useState(null);
  const dismiss = useCallback(() => setMenu(null), []);
  useLayoutEffect(() => () => drag.current?.(), []);
  useLayoutEffect(() => {
    // An external control such as the Live return button can switch tabs
    // while preserving the reader's selection. Release focus only if it
    // was left on a tab or close button that just became inactive.
    strip.current.querySelector(".dockTab:not([data-current]) :focus")?.blur();
  }, [active, strip]);

  function fold() {
    // Preserve the layout of the hidden body, but release an editor's
    // focus before making it inert.
    const panel = folded ? null : document.querySelector(`[data-panel-id="${CSS.escape(pane.id)}"]`);
    const box = panel?.getBoundingClientRect();
    if (box?.width && box.height) {
      panel.style.setProperty("--fold-w", box.width + "px");
      panel.style.setProperty("--fold-h", box.height + "px");
    }
    if (panel?.contains(document.activeElement)) document.activeElement.blur();
    dock.fold(tabs, !folded);
    onFold(active, !folded);
  }

  function choose(id, e) {
    if (!dock) return;
    if (folded) {
      // A double tap folds on pointerup, before its click. A mouse
      // dblclick has already sent both clicks, so allow an immediate reopen.
      const prev = lastPress.current;
      if (prev?.id === id && prev.touchFold != null && e.detail && e.timeStamp - prev.touchFold < 350) return;
      lastPress.current = { id, opened: e.timeStamp };
      onFold(id, false);
    }
    if (folded || active !== id) dock.activate(id);
    // Dragging prevents native pointer focus. Calling focus() on click
    // can therefore inherit the last keyboard ring, even on a later click.
    // As in the document tabs, only move focus for keyboard activation.
    if (e.detail > 0) {
      strip.current?.querySelector(".dockTab :focus")?.blur();
      return;
    }
    const focus = () => document.getElementById(tabId(id))?.focus({ preventScroll: true });
    if (!folded) focus();
    else requestAnimationFrame(focus);
  }

  function remove(id) {
    const row = strip.current;
    const restore = row.contains(document.activeElement);
    close(id);
    if (restore) requestAnimationFrame(() => row.querySelector('[aria-selected="true"]')?.focus());
  }

  function step(e) {
    const id = e.target.closest("[data-window]")?.dataset.window;
    if (!id) return;
    const i = tabs.indexOf(id);
    const index = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (isMenuKey(e) && dock) {
      setMenu({ subject: id, ...menuAnchor(e.target.getBoundingClientRect()) });
    } else if (e.key === "Delete") remove(id);
    else if (index !== undefined) choose(tabs[(index + tabs.length) % tabs.length], e);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  const { onPointerDown, ...context } = menuPress(dock && ((e) => {
    e.preventDefault();
    e.stopPropagation();
    drag.current?.();
    const subject = e.target.closest("[data-window]")?.dataset.window || active;
    setMenu({ subject, x: e.clientX, y: e.clientY });
  }));

  function press(e, id) {
    if (!dock || e.button !== 0 || e.isPrimary === false) return;
    onPointerDown(e);
    drag.current?.();
    const whole = grouped && e.shiftKey;
    drag.current = dragDock(e, whole ? active : id, panes, dock.setPreview, move, whole);
  }

  const hint = folded ? t("Click to expand · drag to move this window") : t("Drag onto a title to group tabs · double-click to collapse");
  const dragHint = grouped ? hint + " · " + t("Shift-drag to move the group") : hint;
  return (
    <div className="dockWindowHeader" {...context}
      onClick={folded ? (e) => { if (!e.target.closest("button")) choose(active, e); } : undefined}>
      <div className={grouped ? "dockStrip grouped" : "dockStrip"}>
        <div className="dockBand">
          <div className="dockTabs" role="tablist" aria-label={t("Windows")} ref={strip} onKeyDown={step}
            style={overflow ? { "--dock-capacity": capacity } : undefined} data-overflow={overflow || undefined}>
            {tabs.map((id) => {
              const { icon: Icon, title, shortTitle, guide } = tools[id];
              const selected = id === active;
              return (
                <div key={id} role="presentation" className="dockTab" data-window={id} data-current={selected || undefined}>
                  <button type="button" className="dockGrip" id={tabId(id)} role="tab" aria-controls={panelId(id)}
                    aria-selected={selected} tabIndex={selected ? 0 : -1} aria-haspopup={dock ? "menu" : undefined}
                    data-guide={guide} data-dock-tab={id} title={dock ? title + " · " + dragHint : title} aria-label={title}
                    onPointerDown={(e) => press(e, id)} onClick={(e) => choose(id, e)}
                    {...doublePress(dock && !folded && ((e) => {
                      const prev = lastPress.current;
                      if (prev?.id === id && prev.opened != null && e.timeStamp - prev.opened <= 800) return;
                      if (e.type === "pointerup") lastPress.current = { id, touchFold: e.timeStamp };
                      fold();
                    }))}>
                    {folded && selected ? <ChevronRightIcon size={16} /> : <Icon size={16} />}
                    <span className="dockGripTitle">{shortTitle || title}</span>
                  </button>
                  <button type="button" className="uiClose" title={t("Close {title}", { title })}
                    aria-label={t("Close {title}", { title })} tabIndex={selected ? 0 : -1}
                    onClick={() => remove(id)}><XIcon size={14} /></button>
                </div>
              );
            })}
          </div>
          {slotRef && <div className="dockHeaderSlot" ref={slotRef} />}
        </div>
        {overflow > 0 && (
          <button type="button" className="ctlBtn dockOverflow" ref={overflowButton}
            aria-label={t("Show all {n} tabs", { n: tabs.length })} title={t("Show all {n} tabs", { n: tabs.length })}
            aria-haspopup="menu" aria-expanded={!!menu?.tabsOnly}
            onClick={(e) => setMenu(menu?.tabsOnly ? null : { subject: active, tabsOnly: true, ...menuAnchor(e.currentTarget.getBoundingClientRect()) })}>
            »{overflow}
          </button>
        )}
      </div>
      {menu && <LayoutMenu {...menu} ignoreRef={menu.tabsOnly ? overflowButton : undefined} dismiss={dismiss} pane={pane} panes={panes} tools={tools}
        dock={dock} move={move} close={remove} fold={fold} folded={folded} />}
    </div>
  );
}
