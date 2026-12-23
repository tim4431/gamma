// A compact two-step panel. Back goes from detail to the list, then
// closes the panel. Closing by another route removes its history entries.
import { useEffect, useRef } from "react";

export function usePanelHistory(active, name, detail, go, close) {
  const latest = useRef(null);
  latest.current = { go, close, detail };
  const depth = useRef(0);
  useEffect(() => {
    if (!active || typeof window === "undefined") return undefined;
    window.history.pushState({ [name]: "" }, "");
    depth.current = 1;
    if (latest.current.detail) {
      window.history.pushState({ [name]: latest.current.detail }, "");
      depth.current = 2;
    }
    function pop(event) {
      const at = event.state?.[name];
      if (typeof at !== "string") { depth.current = 0; latest.current.close(); }
      else { depth.current = at ? 2 : 1; latest.current.go(at || null); }
    }
    window.addEventListener("popstate", pop);
    return () => {
      window.removeEventListener("popstate", pop);
      if (depth.current && typeof window.history.state?.[name] === "string") window.history.go(-depth.current);
      depth.current = 0;
    };
  }, [active, name]);

  useEffect(() => {
    if (!active || !depth.current || window.history.state?.[name] === detail) return;
    if (detail && depth.current === 1) { window.history.pushState({ [name]: detail }, ""); depth.current = 2; }
    else if (detail) window.history.replaceState({ [name]: detail }, "");
    else if (depth.current === 2) { depth.current = 1; window.history.back(); }
  }, [active, name, detail]);
}
