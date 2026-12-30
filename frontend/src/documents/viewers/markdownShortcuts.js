import { EditorView, keymap } from "@codemirror/view";
import { BLOCK_COMMANDS, GROUP_FORMAT } from "../../editor/blockCommands.js";
import { linkPlan } from "../../editor/markCommands.js";
import { dispatch } from "../../shared/lib/hotkeys.js";

// A file has no note link card. Leave the URL slot for typing, without
// reading the clipboard or making a second edit after the file has changed.
function insertLink({ editor: { view } }) {
  const { from, to } = view.state.selection.main;
  const plan = linkPlan(view.state.doc.toString(), from, to);
  if (plan) view.dispatch({ ...plan, userEvent: "input" });
  return true;
}

const formatting = BLOCK_COMMANDS
  .filter((cmd) => cmd.group === GROUP_FORMAT && cmd.edits)
  .map((cmd) => cmd.id === "block.link" ? { ...cmd, run: insertLink } : cmd);

// After Find and before the default editing keys (Mod-i selects a syntax
// node there). The shared dispatcher matches the account's physical keys.
export function markdownShortcuts(bindings) {
  return keymap.of([{
    any(view, event) {
      if (event.defaultPrevented || view.composing || view.state.readOnly || !view.state.facet(EditorView.editable)) return false;
      return !!dispatch(formatting, event, { editor: { view } }, bindings);
    },
  }]);
}
