// How a suggestion to a work folder's text file is drawn, the account's
// choice (app/prefDefs.js fileDiffLayout; docs/dev/documents.md "An
// agent's changes to the file"): "inline" marks what changed in the text,
// as Overleaf and Word track changes; "unified" puts the lines that went
// above the lines that replaced them, as git and GitHub show a diff. The
// code view (viewers/textDiff.js), its strip, whose switch sets it
// (viewers/FileReviewStrip.jsx), the strip's list and the chat's card
// (chat/FileReview.jsx HunkRows) read it here; App provides it, and its
// setter, with the account's other preferences, and Settings → Reading &
// editing has the same switch.
import { createContext, useContext } from "react";
import { T } from "../shared/i18n/i18n.js";
import { SplitRowsIcon, StrikethroughIcon } from "../shared/ui/Icons";

// The choices, as SettingsKit's Segmented takes them: [value, name, glyph,
// what it does].
export const DIFF_LAYOUTS = [
  ["inline", T("In the text"), StrikethroughIcon, T("Changes marked in the text, as Overleaf and Word track changes")],
  ["unified", T("Line by line"), SplitRowsIcon, T("Removed lines above the lines that replaced them, as git and GitHub show a diff")],
];

// {layout, setLayout}: the account's choice and its setter (none outside
// the app, where the drawing stays in the text).
export const DiffLayoutContext = createContext({ layout: "inline", setLayout: null });
export const useDiffLayout = () => useContext(DiffLayoutContext);
