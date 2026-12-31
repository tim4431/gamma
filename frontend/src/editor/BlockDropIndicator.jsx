import React from "react";
import { ArrowDownIcon, ArrowUpIcon } from "../shared/ui/Icons";
import { useBlockDrop } from "./blockDrop.js";

// Suppress stale hover controls for the lifetime of the preview, without
// making every row subscribe to the pointer or the list watch its subtree.
function markPreview(el) {
  if (!el) return;
  const list = el.closest(".blockList");
  list.dataset.blockDrop = "";
  return () => { delete list.dataset.blockDrop; };
}

export function BlockDropIndicator() {
  const target = useBlockDrop();
  if (!target) return null;
  if (target.inside) return <div className="dropIndicator dropIndicatorInside" style={target.rect} />;

  const { bounds, rect, parentRect, placement } = target;
  const child = placement.type === "child";
  // A long branch can put the gap outside the pane. Point to it from
  // the destination column while keeping the line at the real gap.
  const Edge = rect.top < 0 ? ArrowUpIcon : rect.top > bounds.height ? ArrowDownIcon : null;
  return (
    <div ref={markPreview} className="blockDropPreview" style={bounds} aria-hidden="true">
      {parentRect && (
        <div className="blockDropParent" style={{
          top: parentRect.top, left: parentRect.left, width: parentRect.width, height: parentRect.height,
        }} />
      )}
      <div className={`dropIndicator blockDropLine${child ? " child" : ""}`} style={rect}>
        {parentRect && <span className="blockDropBranch" style={{ height: Math.max(0, rect.top - parentRect.guideTop) }} />}
      </div>
      {Edge && <Edge className="blockDropEdge" style={{ left: rect.left, [rect.top < 0 ? "top" : "bottom"]: 0 }} />}
    </div>
  );
}
