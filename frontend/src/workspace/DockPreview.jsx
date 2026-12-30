import React from "react";
import { t } from "../shared/i18n/i18n.js";
import { ArrowDownIcon, ArrowLeftIcon, ArrowRightIcon, ArrowUpIcon, TabGroupIcon } from "../shared/ui/Icons";
import { DOCK_SIDES } from "./dockLayout.js";

function destination(zone, tools, reorder, sides) {
  const { side, after, target, tab } = zone;
  if (!target) return sides[side];
  const title = tools[target]?.shortTitle || tools[target]?.title;
  if (tab) {
    if (!reorder) return [TabGroupIcon, t("Group with {title}", { title })];
    return after ? [ArrowRightIcon, t("After {title}", { title })] : [ArrowLeftIcon, t("Before {title}", { title })];
  }
  if (side === "bottom") return after ? [ArrowRightIcon, t("Split right")] : [ArrowLeftIcon, t("Split left")];
  return after ? [ArrowDownIcon, t("Split below")] : [ArrowUpIcon, t("Split above")];
}

function Label({ item: [Icon, text] }) {
  return <span className="dockDropLabel"><Icon size={16} /><span>{text}</span></span>;
}

export function DockPreview({ preview, tools }) {
  const { edges, zone, area, line, reorder } = preview;
  const sides = {
    left: [ArrowLeftIcon, t("Dock left")],
    right: [ArrowRightIcon, t("Dock right")],
    bottom: [ArrowDownIcon, t("Dock bottom")],
  };
  return (
    <div className="dockDragLayer" aria-hidden="true">
      {DOCK_SIDES.map((side) => edges[side] && (
        <div key={side} className="dockEdge" data-side={side} style={edges[side]}
          data-over={zone?.side === side && !zone.target || undefined}>
          <Label item={sides[side]} />
        </div>
      ))}
      {area && (
        <div className="dockPreview" data-drop={zone.tab ? "tab" : zone.target ? "split" : "dock"} style={area}>
          <Label item={destination(zone, tools, reorder, sides)} />
        </div>
      )}
      {line && <div className="dockInsertion" style={line} />}
    </div>
  );
}
