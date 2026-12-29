// The viewer supplies a live outline and marks. The open flags outlast
// that viewer, so a file without a particular tool needn't close it.
import { useState } from "react";
import { usePersistedFlag } from "../shared/lib/utils";
import { highlightKey } from "../editor/noteRows.js";

export function useDocumentTools(doc, url) {
  const [outline, setPdfOutline] = useState(null);
  const [outlineShown, setOutlineShown] = usePersistedFlag("gamma-outline-shown", false);
  const [highlightsShown, setHighlightsShown] = usePersistedFlag("gamma-highlights-shown", false);
  const [activeHighlight, setActiveHighlight] = useState(null);
  const pdfOutline = url && outline?.url === url ? outline : null;
  return {
    pdfOutline, setPdfOutline, outlineShown, setOutlineShown,
    marksKey: highlightKey(doc, url), activeHighlight, setActiveHighlight, highlightsShown, setHighlightsShown,
  };
}
