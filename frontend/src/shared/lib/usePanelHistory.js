// A compact two-step panel. Back goes from detail to the list, then
// closes the panel. Closing by another route removes its history entries.
import { useEffect, useRef } from "react";

// Help can open over another panel. Keep the underlying panel's location
// on every entry so navigating within Help never dismisses its parent.
function entry(name, detail) {
  return { ...window.history.state, gammaPanel: name, [name]: detail };
}

export function usePanelHistory(active, name, detail, go, close) {
  const latest = useRef(null);
  latest.current = { go, close, detail };
  const depth = useRef(0);
  useEffect(() => {
    if (!active || typeof window === "undefined") return undefined;
    window.history.pushState(entry(name, ""), "");
    depth.current = 1;
    if (latest.current.detail) {
      window.history.pushState(entry(name, latest.current.detail), "");
      depth.current = 2;
    }
    function pop(event) {
      const at = event.state?.[name];
      if (typeof at !== "string") { depth.current = 0; latest.current.close(); }
      else if (event.state.gammaPanel === name) {
        depth.current = at ? 2 : 1;
        if (at !== (latest.current.detail || "")) latest.current.go(at || null);
      }
    }
    window.addEventListener("popstate", pop);
    return () => {
      window.removeEventListener("popstate", pop);
      if (depth.current && window.history.state?.gammaPanel === name) window.history.go(-depth.current);
      depth.current = 0;
    };
  }, [active, name]);

  useEffect(() => {
    if (!active || !depth.current || window.history.state?.gammaPanel !== name || window.history.state[name] === detail) return;
    if (detail && depth.current === 1) { window.history.pushState(entry(name, detail), ""); depth.current = 2; }
    else if (detail) window.history.replaceState(entry(name, detail), "");
    else if (depth.current === 2) { depth.current = 1; window.history.back(); }
  }, [active, name, detail]);
}
