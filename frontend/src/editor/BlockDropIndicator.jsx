import React, { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowDownIcon, ArrowUpIcon, GripIcon } from "../shared/ui/Icons";
import { Chevron } from "../shared/ui/MotionWidgets";
import { useBlockDrop } from "./blockDrop.js";
import { openDropGap } from "./blockMove.js";

// Give the destination a real place in the flow. Only this temporary
// host moves. The native drag source and all editors stay mounted.
function BlockPreview({ target }) {
  const { edge, parent } = target.anchor;
  const { above = false, type } = target.placement;
  const [gap] = useState(() => document.createElement("div"));
  const slot = useRef(null);
  const [arrow, setArrow] = useState(null);
  const lastChange = useRef(-Infinity);
  const list = edge.closest(".blockList");

  useLayoutEffect(() => {
    if (!list) return;
    list.dataset.blockDrop = "";
    gap.className = "blockDropPreview";
    gap.setAttribute("aria-hidden", "true");
    return () => {
      gap.remove();
      delete list.dataset.blockDrop;
    };
  }, [list, gap]);

  useLayoutEffect(() => {
    if (!list) return;
    const oldTop = gap.isConnected ? gap.getBoundingClientRect().top : Infinity;
    if (above) edge.before(gap);
    else edge.after(gap);
    const finish = openDropGap(list, gap, oldTop, lastChange.current);
    lastChange.current = performance.now();

    // An expanded branch can end below the viewport. Point to its gap
    // until scrolling brings the highlighted block into view.
    function updateArrow() {
      const pane = list.getBoundingClientRect();
      const row = slot.current.getBoundingClientRect();
      if (row.bottom <= pane.top) setArrow({ top: pane.top, left: row.left });
      else if (row.top >= pane.bottom) setArrow({ bottom: window.innerHeight - pane.bottom, left: row.left });
      else setArrow(null);
    }
    updateArrow();
    list.addEventListener("scroll", updateArrow);
    return () => {
      list.removeEventListener("scroll", updateArrow);
      finish?.();
    };
  }, [gap, list, edge, above]);

  useLayoutEffect(() => {
    if (!parent) return;
    parent.dataset.dropParent = "";
    return () => { delete parent.dataset.dropParent; };
  }, [parent]);

  const spacer = parent?.querySelector(".blockRow > .collapseSpacer");
  const Arrow = arrow?.top != null ? ArrowUpIcon : ArrowDownIcon;
  return (
    <>
      {createPortal(
        <div ref={slot} className={`blockDropSlot${type === "child" ? " child" : ""}`}>
          <GripIcon size={16} />
          <span>{target.previewText}</span>
        </div>, gap,
      )}
      {spacer && createPortal(<Chevron open dir="right" size={12} />, spacer)}
      {arrow && <Arrow className="blockDropEdge" style={arrow} />}
    </>
  );
}

export function BlockDropIndicator() {
  const target = useBlockDrop();
  if (!target) return null;
  if (target.anchor) return <BlockPreview target={target} />;
  // A picture or table can also go into a gap in rendered text.
  const child = target.placement?.type === "child";
  return <div className={`dropIndicator${target.inside ? " dropIndicatorInside" : ""}${child ? " child" : ""}`} style={target.rect} />;
}
