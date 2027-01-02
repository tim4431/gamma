import React, { createContext, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import { LazyBoundary } from "../shared/ui/lazy.jsx";
import { DockContent } from "./DockActions.jsx";
import DockHeader, { panelId, tabId } from "./DockHeader.jsx";
import "./dock.css";

// A move across splitters or into another tab group replaces the pane.
// Keep a tool with a live connection mounted above those splitters and
// move its DOM container instead. Closing the tool removes its last slot.
const Host = createContext(null);

export function PersistentDock({ id, tool, children }) {
  const [place, setPlace] = useState(null);
  const host = useMemo(() => {
    const body = document.createElement("div");
    body.style.display = "contents";
    return { id, body, setPlace, attach(node) {
      if (node) node.appendChild(body);
      else body.remove();
    } };
  }, [id]);
  return (
    <Host.Provider value={host}>
      {children}
      {/* The pane clears place in its layout cleanup. Don't render a tool
          that just became unavailable with the new view's data first. */}
      {tool.available && (place || tool.keepAlive) && createPortal(
        <DockContent slot={place?.slot} hidden={place?.hidden ?? true}>
          <LazyBoundary>{tool.render(place?.active ?? false)}</LazyBoundary>
        </DockContent>, host.body)}
    </Host.Provider>
  );
}

// A pane, even a single tool, owns exactly one header. Each tool can put
// controls there without knowing about panes, tab order, or how it opens.
function DockPane({ pane, tools, folded, active = true, guideAnchor, ...controls }) {
  const [el, setSlot] = useState(null);
  const slot = useMemo(() => el && { el, guideAnchor }, [el, guideAnchor]);
  const host = useContext(Host);
  const here = host && pane.tabs.includes(host.id);
  const hiddenHost = !!folded || pane.active !== host?.id;
  useLayoutEffect(() => {
    if (!here) return;
    host.setPlace({ slot, hidden: hiddenHost, active: !hiddenHost && active });
    return () => host.setPlace(null);
  }, [host, here, hiddenHost, active, slot]);
  return (
    <div className="dockWindow dockPane" data-dock-pane={folded ? undefined : pane.id}>
      {!folded && <DockHeader {...controls} tools={tools} pane={pane} slotRef={setSlot} />}
      {pane.tabs.map((id) => {
        const hidden = folded || id !== pane.active;
        return (
          <div key={id} id={panelId(id)} role="tabpanel" aria-labelledby={tabId(id)} ref={id === host?.id ? host.attach : null}
            className={id === pane.active ? "dockWindowBody" : "dockWindowBody inactive"} inert={!!hidden}>
            {id !== host?.id && <DockContent slot={slot} hidden={!!hidden}>
              <LazyBoundary>{tools[id].render(!hidden && active)}</LazyBoundary>
            </DockContent>}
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
