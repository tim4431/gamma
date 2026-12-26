// The bars an account arranges (docs/dev/settings.md "Bars: order and
// modes"): the top bar with its extension buttons (topbarLayout.js), the
// page header and the viewer's strip, by the names Settings opens them at.
// Each is {bar, value, edit}: its registry and rules, its layout, and the
// one way to change it, whoever does (a button's own menu, Settings). `edit`
// takes the next layout, or a function of the one in effect when it runs:
// the Undo of a pill pressed later changes what is there then, and two
// edits in one event build on each other.
//
// Also here: the bar menu that is open (app/barPress.js's press, drawn by
// app/BarMenu.jsx) and how many extension buttons the top bar has room for
// (`barRef` goes on the bar).
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { pageHeaderLayout, PAGE_HEADER } from "./pageHeaderItems.js";
import { extensionRoom, joinTopbar, splitTopbar } from "./topbarLayout.js";
import { VIEWER_TOOLS } from "./viewerToolItems.js";

// The room on the bar `el` for the `wanted` extension buttons. What is kept
// is the number that fit, so dragging a window's edge renders the app only
// as one goes or comes back, and never for an account without any.
function useExtensionRoom(wanted, scale) {
  const [el, barRef] = useState(null);
  const [room, setRoom] = useState(wanted);
  useLayoutEffect(() => {
    if (!el || !wanted) return undefined;
    const fit = () => setRoom(Math.min(wanted, extensionRoom(el.clientWidth, scale)));
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(el);
    return () => watch.disconnect();
  }, [el, wanted, scale]);
  return { room, barRef };
}

export function useToolbars(prefs, launchers) {
  const { topbar, pageHeader, pageExportButton, viewerTools, uiScale } = prefs;
  const top = useMemo(() => joinTopbar(topbar, launchers), [topbar, launchers]);
  const header = useMemo(() => pageHeaderLayout(pageHeader, pageExportButton), [pageHeader, pageExportButton]);
  const strip = useMemo(() => VIEWER_TOOLS.read(viewerTools), [viewerTools]);

  const now = useRef(null);
  now.current = {
    values: { topbar: top.value, "page-header": header, "viewer-tools": strip },
    store: {
      topbar: (before, next) => {
        const parts = splitTopbar(launchers, before, next);
        if (parts.topbar) prefs.setTopbar(parts.topbar);
        if (parts.buttons) prefs.setExtensionButtons(parts.buttons);
      },
      "page-header": (_, next) => prefs.setPageHeader(next),
      "viewer-tools": (_, next) => prefs.setViewerTools(next),
    },
  };
  const edits = useMemo(() => Object.fromEntries(["topbar", "page-header", "viewer-tools"].map((name) => [name, (next) => {
    const { values, store } = now.current;
    const before = values[name];
    const value = typeof next === "function" ? next(before) : next;
    if (value === before) return;
    values[name] = value;
    store[name](before, value);
  }])), []);

  const bars = useMemo(() => ({
    topbar: { ...top, edit: edits.topbar },
    "page-header": { bar: PAGE_HEADER, value: header, edit: edits["page-header"] },
    "viewer-tools": { bar: VIEWER_TOOLS, value: strip, edit: edits["viewer-tools"] },
  }), [top, header, strip, edits]);

  const [menu, setMenu] = useState(null);
  const closeMenu = useCallback(() => setMenu(null), []);

  return { bars, menu, openMenu: setMenu, closeMenu, ...useExtensionRoom(launchers.filter(({ show }) => show).length, uiScale) };
}
