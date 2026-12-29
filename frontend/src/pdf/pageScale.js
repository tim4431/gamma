// The raster needs the viewer's committed scale as a number and keeps its
// own redraw timer (pageRaster.js). Page boxes, text and translations take
// the zoom in CSS (shared/lib/viewerZoom.js SCALE_VAR), so a zoom step
// reaches the raster without rendering the page component.
export function createPageScale(initial) {
  let live = initial;
  const subs = new Set();
  return {
    get: () => live,
    set(s) {
      if (s === live) return;
      live = s;
      for (const fn of [...subs]) fn();
    },
    subscribe(fn) {
      subs.add(fn);
      return () => { subs.delete(fn); };
    },
  };
}
