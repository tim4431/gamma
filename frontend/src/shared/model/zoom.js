// One zoom policy for every viewer and every entry point (the toolbar buttons
// in App, Ctrl+scroll and pinch in the PDF and notebook viewers) — a limit
// change must not leave any two of them out of agreement.
export const ZOOM_MIN = 0.2, ZOOM_MAX = 8;
export const clampZoom = (s) => Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, s));

// Buttons and spoken commands step from the effective scale, including a
// fit (e.g. 87% → 100%), to the next multiple of twenty percent.
export function stepZoom(scale, direction) {
  const percent = Math.round(scale * 100);
  return clampZoom((direction > 0 ? Math.floor(percent / 20) + 1 : Math.ceil(percent / 20) - 1) / 5);
}
