import React, { useLayoutEffect, useRef, useState } from "react";
import { t } from "../shared/i18n/i18n.js";
import { Chevron } from "../shared/ui/MotionWidgets";

// Measure the whole line without the button, even when folded. Watching
// both widths catches a pane resize and a font change independently.
export function PageTitle({ children, onRename, hint, collapsed = false, onCollapsedChange }) {
  const lineRef = useRef(null);
  const [wraps, setWraps] = useState(false);
  useLayoutEffect(() => {
    const line = lineRef.current;
    const text = line.firstElementChild;
    const measure = () => setWraps(text.getBoundingClientRect().width > line.getBoundingClientRect().width);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(line);
    observer.observe(text);
    return () => observer.disconnect();
  }, [children]);

  const folded = wraps && collapsed;
  const label = folded ? t("Expand title") : t("Collapse title");
  return (
    <div className="pageHeading">
      <h3 className={`titleText${onRename ? " editable" : ""}${folded ? " folded" : ""}`}
        title={hint ?? (onRename ? t("Click to rename") : undefined)} onClick={onRename}>
        <span className="titleMeasure" ref={lineRef} aria-hidden="true"><span data-text={children} /></span>
        {children}
      </h3>
      {wraps && (
        <button type="button" className="ctlBtn" aria-expanded={!folded} aria-label={label} title={label}
          onClick={() => onCollapsedChange(!folded)}>
          <Chevron open={!folded} size={16} />
        </button>
      )}
    </div>
  );
}
