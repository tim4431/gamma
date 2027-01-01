import React from "react";
import { t } from "../shared/i18n/i18n.js";
import { FitPageIcon, FitWidthIcon, ZoomInIcon, ZoomOutIcon } from "../shared/ui/Icons";

// The same controls in the page's tool strip and in a reading pane. Only
// the page being edited supplies an anchor for the workspace tour.
export function PdfZoomButtons({ fitsPage, zoomStep, zoomTo, guide = false }) {
  const FitIcon = fitsPage ? FitPageIcon : FitWidthIcon;
  const fitLabel = fitsPage ? t("Fit page") : t("Fit to width");
  return (
    <div className="pdfCtlGroup" data-guide={guide ? "viewer.zoom" : undefined}>
      <button type="button" onClick={() => zoomStep(-1)} title={t("Zoom out")} aria-label={t("Zoom out")}>
        <ZoomOutIcon size={16} />
      </button>
      <button type="button" onClick={() => zoomStep(1)} title={t("Zoom in")} aria-label={t("Zoom in")}>
        <ZoomInIcon size={16} />
      </button>
      <button type="button" className="pdfFitWidthBtn" onClick={() => zoomTo("page-width")} title={fitLabel} aria-label={fitLabel}>
        <FitIcon size={16} />
      </button>
    </div>
  );
}
