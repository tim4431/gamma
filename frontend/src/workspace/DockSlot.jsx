import React, { useLayoutEffect, useRef } from "react";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import { t } from "../shared/i18n/i18n.js";
import { ArrowDownIcon, ArrowLeftIcon, ArrowRightIcon, ArrowUpIcon, LayoutIcon, SplitRowsIcon, TabGroupIcon, UndoIcon, XIcon } from "../shared/ui/Icons";
import { checked, ContextMenu, MenuDivider, MenuItem, MenuLabel, useMenuTrigger } from "../shared/ui/Menus";
import { doublePress } from "../shared/ui/press.js";
import { DockBar, DockChrome } from "../shared/ui/Widgets";
import "./dock.css";

function Arrange({ pane, panes, frame, move, select, group, reset }) {
  const { trigger, menu, close } = useMenuTrigger();
  const { active, side, tabs } = pane;
  const at = tabs.indexOf(active);
  const grouped = tabs.length > 1;
  const others = panes.filter((p) => p !== pane);
  const same = panes.filter((p) => p.side === side);
  const place = same.indexOf(pane);
  const send = (zone) => () => { close(); move(active, zone); };
  const horizontal = side === "bottom";
  const sides = [
    ["left", ArrowLeftIcon, grouped ? t("Move group to left") : t("Dock left")],
    ["right", ArrowRightIcon, grouped ? t("Move group to right") : t("Dock right")],
    ["bottom", ArrowDownIcon, grouped ? t("Move group to bottom") : t("Dock bottom")],
  ];
  return (
    <>
      <button type="button" className="ctlBtn dockArrange" title={t("Arrange windows")} aria-label={t("Arrange windows")} {...trigger("layout")}>
        <LayoutIcon size={16} />
      </button>
      {menu && (
        <ContextMenu {...menu}>
          {!!others.length && <>
            <MenuItem icon={TabGroupIcon} onClick={() => { close(); group(panes, active); }}>{t("Group all windows here")}</MenuItem>
            <MenuDivider />
          </>}
          {grouped && <>
            {tabs.map((id) => (
              <MenuItem key={id} icon={frame(id).icon} {...checked(id === active, "menuitemradio")}
                onClick={() => { close(); select(id); }}>{frame(id).title}</MenuItem>
            ))}
            <MenuDivider />
            {at > 0 && <MenuItem icon={ArrowLeftIcon} onClick={send({ side, target: tabs[at - 1], after: false, tab: true })}>{t("Move tab left")}</MenuItem>}
            {at + 1 < tabs.length && <MenuItem icon={ArrowRightIcon} onClick={send({ side, target: tabs[at + 1], tab: true })}>{t("Move tab right")}</MenuItem>}
            <MenuItem icon={SplitRowsIcon} onClick={send({ side, target: tabs.find((w) => w !== active) })}>{t("Split into separate pane")}</MenuItem>
          </>}
          {!!others.length && <>
            <MenuLabel>{t("Group {title} with", { title: frame(active).title })}</MenuLabel>
            {others.map((p) => (
              <MenuItem key={p.id} icon={TabGroupIcon} onClick={send({ side: p.side, target: p.tabs.at(-1), tab: true })}>
                {p.tabs.map((id) => frame(id).title).join(" / ")}
              </MenuItem>
            ))}
          </>}
          {(grouped || !!others.length) && <MenuDivider />}
          {place > 0 && <MenuItem icon={horizontal ? ArrowLeftIcon : ArrowUpIcon}
            onClick={send({ side, whole: true, target: same[place - 1].active, after: false })}>{horizontal ? t("Move left") : t("Move up")}</MenuItem>}
          {place + 1 < same.length && <MenuItem icon={horizontal ? ArrowRightIcon : ArrowDownIcon}
            onClick={send({ side, whole: true, target: same[place + 1].active })}>{horizontal ? t("Move right") : t("Move down")}</MenuItem>}
          {sides.map(([dest, Icon, label]) => dest !== side && (
            <MenuItem key={dest} icon={Icon} onClick={send({ side: dest, whole: true })}>{label}</MenuItem>
          ))}
          <MenuItem icon={LayoutIcon} onClick={() => { close(); frame(active).common.onFold(); }}>{t("Collapse window")}</MenuItem>
          <MenuItem icon={UndoIcon} onClick={() => { close(); reset(); }}>{t("Restore default layout")}</MenuItem>
        </ContextMenu>
      )}
    </>
  );
}

const tabId = (id) => "dock-tab-" + id;
const panelId = (id) => "dock-body-" + id;

function DockStrip({ pane, frame, select, menu }) {
  const { tabs, active } = pane;
  const strip = useRef(null);
  const current = frame(active);
  useLayoutEffect(() => {
    const el = strip.current.querySelector('[aria-selected="true"]');
    if (el) el.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);
  function step(e) {
    const i = tabs.indexOf(active);
    const index = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (index === undefined && e.key !== "Delete") return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Delete") {
      const owner = strip.current.closest(".dockPane");
      current.onClose();
      // Two tabs become a single title. Its layout menu is the next
      // keyboard target once the tab strip has gone.
      requestAnimationFrame(() => owner.querySelector('[role="tab"][aria-selected="true"], .dockArrange')?.focus());
      return;
    }
    const next = tabs[(index + tabs.length) % tabs.length];
    select(next);
    document.getElementById(tabId(next))?.focus();
  }
  return (
    <div className="dockStrip">
      <div className="dockTabs" role="tablist" aria-label={t("Windows")} ref={strip} onKeyDown={step}>
        {tabs.map((id) => {
          const { icon: Icon, title, shortTitle, common, guide } = frame(id);
          return (
            <button type="button" key={id} id={tabId(id)} role="tab" aria-controls={panelId(id)}
              aria-selected={id === active} tabIndex={id === active ? 0 : -1}
              data-guide={guide} data-dock-tab={id} title={title} aria-label={title}
              onPointerDown={common.onGrip} onClick={(e) => { e.currentTarget.focus(); select(id); }} {...doublePress(common.onFold)}>
              <span><Icon size={16} /><span>{shortTitle || title}</span></span>
            </button>
          );
        })}
      </div>
      {menu}
      <button type="button" className="uiClose" onClick={current.onClose} title={t("Close window (reopen from the View menu)")}
        aria-label={t("Close {title}", { title: current.title })}><XIcon size={14} /></button>
    </div>
  );
}

function DockPane(props) {
  const { pane, frame, renderWindow, select, folded } = props;
  const { active, tabs } = pane;
  const tabbed = tabs.length > 1;
  const menu = <Arrange {...props} />;
  return (
    <div className="dockPane" data-dock-pane={pane.id}>
      {tabbed && !folded && <DockStrip pane={pane} frame={frame} select={select} menu={menu} />}
      {tabs.map((id) => {
        const inactive = id !== active;
        return (
          <div className={inactive ? "dockBody inactive" : "dockBody"} key={id} id={panelId(id)}
            role={tabbed ? "tabpanel" : undefined} aria-labelledby={tabbed && !folded ? tabId(id) : undefined} inert={inactive}>
            <DockChrome.Provider value={{ tabbed, inactive, menu }}>{renderWindow(id)}</DockChrome.Provider>
          </div>
        );
      })}
    </div>
  );
}

// One resizable panel per pane, independent of which tab is selected.
// Folded bodies stay mounted at their last measured size. Their bars sit
// outside the percentage-based splitter so each is exactly one row tall.
export default function DockSlot({ side, direction, refs, margins, collapsed, ...props }) {
  const { frame, panes } = props;
  const slot = panes.filter((p) => p.side === side);
  const folded = (p) => !!collapsed[p.active];
  const first = slot.findIndex((p) => !folded(p));
  const bar = (p) => {
    const { title, guide, common, onClose } = frame(p.active);
    return (
      <div key={p.id} className="collapsedBar">
        <DockBar title={title} guide={guide} onGrip={common.onGrip} onFold={common.onFold} onClose={onClose} />
      </div>
    );
  };
  const before = slot.filter((p, i) => folded(p) && (first === -1 || i < first));
  const after = slot.filter((p, i) => folded(p) && first !== -1 && i > first);
  const folds = slot.filter(folded).map((p) => p.id);
  const foldSet = slot.reduce((n, p, i) => folded(p) ? n | (1 << i) : n, 0);
  return (
    <div className={`slotStack slotStack-${direction}`}>
      {before.map(bar)}
      <div className="slotStackGroup">
        <PanelGroup direction={direction} autoSaveId={`gamma-slot-${side}${folds.length ? `:${folds.join("+")}` : ""}`}
          ref={(h) => { refs.current[`slot-${side}`] = h; }}>
          {slot.map((p, i) => {
            const pinned = folded(p) && first !== -1;
            const sash = i > 0 && !folded(slot[i - 1]) && slot.slice(i).some((x) => !folded(x));
            return (
              <React.Fragment key={p.id}>
                {i > 0 && <PanelResizeHandle className={sash ? `sash sash-${direction}` : "sashFolded"} disabled={!sash} hitAreaMargins={margins} />}
                <Panel id={p.id} order={foldSet * slot.length + i + 1} minSize={pinned ? 0 : 15} maxSize={pinned ? 0 : 100}
                  defaultSize={pinned ? 0 : undefined} className={folded(p) ? "dockPanelFolded" : undefined}>
                  <DockPane {...props} pane={p} folded={folded(p)} />
                </Panel>
              </React.Fragment>
            );
          })}
        </PanelGroup>
      </div>
      {after.map(bar)}
    </div>
  );
}
