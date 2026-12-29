// The live renderer knows which formula is being edited. Dock the notes'
// preview to the visible text column, hiding it if the caret scrolls away.
import React from "react";
import { MathLivePreview, mathPreviewRect } from "../../editor/LatexEditor.jsx";
import { mathPreview } from "../../editor/liveRender.js";
import { useFileSnapshot } from "./FileControls.jsx";

export default function FileMathPreview({ view, updates }) {
  const preview = useFileSnapshot(updates, () => view.hasFocus ? mathPreview(view.state) : null);
  if (!preview) return null;
  const { from, to, tex, display, macros, caret } = preview;
  const getRect = () => {
    // A scroll may land after a change has invalidated these file offsets.
    if (mathPreview(view.state) !== preview) return null;
    const at = view.coordsAtPos(view.state.selection.main.head);
    const box = view.scrollDOM.getBoundingClientRect();
    if (!at || at.bottom < box.top || at.top > box.bottom || at.right < box.left || at.left > box.right) return null;
    const text = view.contentDOM.getBoundingClientRect();
    const dock = { left: Math.max(box.left, text.left), right: Math.min(box.right, text.right) };
    return mathPreviewRect(dock, view.coordsAtPos(from), view.coordsAtPos(to), at);
  };
  return <MathLivePreview tex={tex} display={display} macros={macros} caret={caret} anchor={{ getRect }} completions={false} />;
}
