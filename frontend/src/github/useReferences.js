import { useEffect, useRef } from "react";
import { acceptCompletion, autocompletion, completionKeymap } from "@codemirror/autocomplete";
import { Compartment, Prec, StateEffect } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import { getCurrentWorkspace } from "../shared/lib/utils.js";
import { endpoint, github } from "./api.js";
import { argument, candidates } from "./completions.js";

// Fetch only when a command actually needs a key. Keep the last request
// across switches between chapters, scoped to this user's editor session.
function lookup(session, project) {
  const { folder, revision } = project;
  const held = session.references;
  if (held?.folder === folder && held.revision === revision) return held.result;
  const result = github(endpoint(folder) + "/references").catch(() => {
    if (session.references?.result === result) session.references = null;
    return null; // a disconnected editor must still accept normal typing
  });
  session.references = { folder, revision, result };
  return result;
}

const keys = [...completionKeymap.filter((binding) => binding.key !== "Enter"), { key: "Tab", run: acceptCompletion }];
const completions = new Compartment();

export function useReferences(view, project, session, pageId) {
  const current = useRef(project);
  current.current = project;
  const source = project?.files.find((file) => file.page === pageId)?.path || "";
  const enabled = /\.(?:tex|ltx)$/i.test(source);
  useEffect(() => {
    if (!view || !enabled) return undefined;
    async function complete(context) {
      const { state, pos } = context;
      const saved = current.current;
      if (state.readOnly || !saved || getCurrentWorkspace() !== session.ws) return null;
      const line = state.doc.lineAt(pos);
      const arg = argument(line.text.slice(0, pos - line.from));
      if (!arg) return null;
      const refs = arg.kind === "cite" || arg.kind === "ref" ? await lookup(session, saved) : {};
      if (!refs || context.aborted) return null;
      const after = line.text.slice(pos - line.from);
      const rest = after.match(/^[^\s{},\\%]+(?=\s*[,}])/)?.[0] || "";
      const options = candidates(arg, saved.files, pageId, refs, after.slice(rest.length));
      return options.length ? { from: pos - arg.token.length, to: pos + rest.length, options, validFor: /^[^{},\\%]*$/ } : null;
    }
    const extension = [
      autocompletion({ override: [complete], defaultKeymap: false, interactionDelay: 0, icons: false, maxRenderedOptions: 20 }),
      Prec.highest(keymap.of(keys)),
    ];
    const effects = completions.get(view.state) === undefined ?
      StateEffect.appendConfig.of(completions.of(extension)) : completions.reconfigure(extension);
    view.dispatch({ effects });
    return () => {
      if (view.dom.isConnected) view.dispatch({ effects: completions.reconfigure([]) });
    };
  }, [view, enabled, pageId, session]);
}
