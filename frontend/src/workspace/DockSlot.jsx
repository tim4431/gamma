import React, { useMemo, useRef, useState } from "react";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import { LazyBoundary } from "../shared/ui/lazy.jsx";
import { DockContent } from "./DockActions.jsx";
import DockHeader, { panelId, tabId } from "./DockHeader.jsx";
import "./dock.css";

// A pane, even a single tool, owns exactly one header. Each tool can put
// controls there without knowing about panes, tab order, or how it opens.
function DockPane({ pane, tools, folded, active = true, guideAnchor, ...controls }) {
  const [el, setSlot] = useState(null);
  const slot = useMemo(() => el && { el, guideAnchor }, [el, guideAnchor]);
  return (
    <div className="dockWindow dockPane" data-dock-pane={folded ? undefined : pane.id}>
      {!folded && <DockHeader {...controls} tools={tools} pane={pane} slotRef={setSlot} />}
      {pane.tabs.map((id) => {
        const hidden = folded || id !== pane.active;
        return (
          <div key={id} id={panelId(id)} role="tabpanel" aria-labelledby={tabId(id)}
            className={id === pane.active ? "dockWindowBody" : "dockWindowBody inactive"} inert={!!hidden}>
            <DockContent slot={slot} hidden={!!hidden}>
              <LazyBoundary>{tools[id].render(!hidden && active)}</LazyBoundary>
            </DockContent>
          </div>
        );
      })}
    </div>
  );
}

export function DockOverlay({ id, ...props }) {
  return <DockPane pane={{ id, active: id, tabs: [id] }} {...props} />;
}

// One resizable panel per pane, independent of which tab is selected.
// Folded bodies stay mounted at their last measured size. Their bars sit
// outside the percentage-based splitter so each is exactly one row tall.
export default function DockSlot({ side, direction, refs, margins, ...controls }) {
  // A click after folding can land on the replacement header.
  const lastPress = useRef(null);
  const props = { ...controls, lastPress };
  const { dock, panes } = props;
  const slot = panes.filter((p) => p.side === side);
  const folded = (p) => !!dock.collapsed[p.active];
  const first = slot.findIndex((p) => !folded(p));
  const bar = (pane) => (
    <div key={pane.id} className="collapsedBar" data-dock-pane={pane.id}>
      <div className="dockWindow collapsed">
        <DockHeader {...props} pane={pane} folded />
      </div>
    </div>
  );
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
