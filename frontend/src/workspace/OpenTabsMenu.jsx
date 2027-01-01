import { useEffect, useRef, useState } from "react";
import { FlagMarks } from "../library/Flags.jsx";
import { PinIcon, XIcon } from "../shared/ui/Icons";
import { Popover } from "../shared/ui/Surfaces";
import { composing } from "../shared/lib/hotkeys.js";
import { t } from "../shared/i18n/i18n.js";
import { groupTint } from "./stripGroups.js";

// Only mounted while the overflow menu is open. Start on the active tab.
export default function OpenTabsMenu({ tabs, activeId, kindIcon, flagsOf, select, onClose, onMenuOpenChange }) {
  const [filter, setFilter] = useState("");
  const [pick, setPick] = useState(() => Math.max(0, tabs.findIndex((tab) => tab.id === activeId)));
  const listRef = useRef(null);
  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [pick]);
  const needle = filter.trim().toLowerCase();
  const listed = needle ? tabs.filter((tab) => (tab.title || "").toLowerCase().includes(needle)) : tabs;
  const openFromMenu = (tab) => {
    if (!tab) return;
    onMenuOpenChange?.(false);
    select(tab);
  };
  return (
    <Popover className="tabsPopover" role="dialog" aria-label={t("All open tabs")}>
      <input
        autoFocus
        className="searchInput"
        value={filter}
        placeholder={t("Find an open tab")}
        aria-label={t("Find an open tab")}
        onChange={(event) => { setFilter(event.target.value); setPick(0); }}
        onKeyDown={(event) => {
          if (composing(event)) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const step = event.key === "ArrowDown" ? 1 : -1;
            setPick((i) => (listed.length ? (i + step + listed.length) % listed.length : 0));
          } else if (event.key === "Enter") {
            event.preventDefault();
            openFromMenu(listed[pick]);
          } else if (event.key === "Escape") {
            event.preventDefault();
            onMenuOpenChange?.(false);
          }
        }}
      />
      <div ref={listRef} className="tabsMenuList" role="listbox" aria-label={t("All open tabs")}>
        {listed.map((tab, i) => (
          <div
            key={tab.id}
            role="option"
            aria-selected={i === pick}
            className={`tabsMenuRow${tab.id === activeId ? " current" : ""}${i === pick ? " picked" : ""}`}
            title={tab.title}
            onMouseEnter={() => setPick(i)}
            onClick={() => openFromMenu(tab)}
          >
            {kindIcon(tab, 14)}
            <span className="tabsMenuTitle">{tab.title}</span>
            <FlagMarks flags={flagsOf(tab.id)} className="tabFlags" />
            {tab.group ? <span className="stripGroupDot" style={groupTint(tab.group.color)} title={tab.group.title || t("Unnamed group")} /> : null}
            {tab.pinned ? <span className="tabsMenuPin"><PinIcon filled size={14} /></span> : (
              <button
                className="uiClose uiCloseSm"
                onClick={(event) => { event.stopPropagation(); onClose(tab.id); }}
                title={t("Close tab")}
                aria-label={t("Close {title}", { title: tab.title })}
              ><XIcon size={14} /></button>
            )}
          </div>
        ))}
        {!listed.length ? <div className="popoverHint">{t("No open tab matches.")}</div> : null}
      </div>
    </Popover>
  );
}
