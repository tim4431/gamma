// The code editor's mode is independent of the notes' mode. In particular,
// the guide's "editable" fact describes notes, even on a text file.
import { T } from "../../shared/i18n/i18n.js";
import { TITLES } from "../titles.js";

export default {
  id: "code-editor",
  group: "files",
  ...TITLES["code-editor"],
  keywords: T("code view, text editor, text file, source file, LaTeX, main.tex, BibTeX, Python, upload, synced folder, read-only, read only, Editing, Reviewing, Reading, track changes, suggestions, diff, line by line, autosave, Save now, Ctrl+S, changed elsewhere, compare, conflict, unsaved edits, restore draft, recovery"),
  needs: [
    { text: T("You need workspace edit access. Open a text file you uploaded, or a tracked file in a synced folder.") },
    { text: T("An account of your own, not a guest's"), fact: "!guest" },
    { text: T("In a synced folder, use the desktop app on the computer that syncs it. For another server, enable Choose files → Edits made online.") },
  ],
  parts: [
    { clip: "code-save", title: T("Edit and save a file"),
      steps: [
        { beat: 0, text: T("Use {key:app.quickOpen} to open a text file like `main.tex`") },
        { beat: 1, text: T("Choose **Editing** in the file toolbar and type. The page header controls notes and highlights.") },
        { beat: 2, text: T("Pause to autosave or press {key:app.saveTextFile} to **Save now**") },
        { beat: 3, text: T("Wait for **Saved** before highlighting or quoting lines in chat") },
      ] },
    { clip: "code-review", title: T("Review changes to the file"),
      steps: [
        { beat: 0, text: T("Choose **Editing** → **Reviewing** in the file toolbar") },
        { beat: 1, text: T("Type a change. Gamma saves it in the file as a suggestion.") },
        { beat: 2, text: T("Use the toolbar arrows to step through suggestions") },
        { beat: 3, text: T("Choose **✓** to keep the change or **✗** to restore the previous text") },
      ] },
    { clip: "code-compare", title: T("Resolve a conflict or recover a draft"),
      steps: [
        { beat: 0, text: T("When you see **Changed elsewhere**, open **Compare**") },
        { beat: 1, text: T("For each difference, choose **Keep yours** or the other version (**Use disk** or **Use server's copy**)") },
        { beat: 2, text: T("Press **Apply choices** to save, or {key:Escape} to close without saving") },
        { text: T("Reopening a file? Choose **Restore unsaved edits** or **Compare** to recover selected changes.") },
      ] },
  ],
  show: {
    requires: { onPage: true },
    missing: T("Open a text file, then press Show me again."),
    steps: [
      { anchor: "file.saveStatus", title: T("Check whether your edits are saved"),
        body: T("If saving fails, try **Retry** or **Download** a copy before closing.") },
      { anchor: "file.reviewMode", optional: true, title: T("Choose how to edit the file"),
        body: T("Choose **Reviewing** to suggest changes or **Reading** to prevent typing. The page header controls notes and highlights separately.") },
    ],
  },
  guide: "code-editor",
  related: ["synced-folders", "editing-modes", "comments", "ai-chat"],
};
