import { t } from "../shared/i18n/i18n.js";
import { recentNote, scrollTranscript } from "./voicePanels.js";
import { recentSources } from "./voiceTools.js";

// A DOM Range moves when the document changes. Remember its actual
// endpoints and text so a new selection cannot inherit voice consent.
function voiceSelection() {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed) return null;
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  const passage = selection.toString();
  const unchanged = () => selection.anchorNode === anchorNode && selection.anchorOffset === anchorOffset
    && selection.focusNode === focusNode && selection.focusOffset === focusOffset && selection.toString() === passage;
  // WebKit clears the PDF selection when Cancel takes focus. Restore it
  // only across that synchronous focus change, never at approval time.
  function focusCancel(button) {
    if (!button) return;
    const keep = unchanged();
    button.focus({ preventScroll: true });
    if (keep && !selection.rangeCount && anchorNode.isConnected && focusNode.isConnected) {
      selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
    }
  }
  return { unchanged, focusCancel };
}

// These actions belong to the call. ChatDock supplies the current transcript,
// a guarded viewport lookup and the dialog host. Keep voice-only controls
// and their confirmation copy off the workspace's startup path.
export function voiceChatControls({ messages, notePageId, viewport, reveal, askConfirm, agentLabel }, readerApproval) {
  return {
    links: recentSources(messages),
    recentNote: notePageId ? recentNote(messages, notePageId) : null,
    scrollChat: async (args, signal) => {
      if (reveal) {
        reveal();
        // Let the dock unfold or switch tabs before measuring its viewport.
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      }
      const current = viewport();
      if (signal.aborted || !current) return { error: "unavailable" };
      return scrollTranscript(current.box, current.stick, args);
    },
    confirm: (key, signal, text) => new Promise((resolve) => {
      const selection = key === "comment" ? voiceSelection() : null;
      if ((key === "comment" && !selection) || signal.aborted) { resolve(false); return; }
      let release, settled = false;
      const close = () => askConfirm((box) => box === prompt ? null : box);
      const abort = () => { close(); done(false); };
      const done = (ok) => {
        settled = true;
        release?.();
        signal.removeEventListener("abort", abort);
        resolve(ok);
        return ok;
      };
      // Bind voice to this rendered reader dialog only. A superseding
      // dialog, a cancelled command or a computer prompt cannot inherit it.
      const bind = (button) => {
        release?.();
        if (!button || settled) return;
        if (selection) selection.focusCancel(button);
        else button.focus({ preventScroll: true });
        release = readerApproval({
          key: text || key,
          decide(decision) {
            if (settled || signal.aborted || !button.isConnected) return false;
            close();
            if (decision === "once") return prompt.onConfirm();
            prompt.onCancel();
            return true;
          },
        });
      };
      const prompt = {
        title: t("Voice mode"),
        keepSelection: !!selection, focusCancel: readerApproval && key !== "computer" ? bind : selection?.focusCancel,
        message: key === "computer" ? t("Send this spoken request to {agent}? “{text}”", { agent: agentLabel, text })
          : text === "translate_pdf" ? t("Allow voice mode to control PDF translation using your translation settings?")
          : text === "translate_pdf_document" ? t("Translate the entire PDF with your translation settings? Charges may apply.")
          : text === "workspace_ui" ? t("Allow voice mode to control the requested panel?")
          : text === "open_library_paper" ? t("Allow voice mode to open the requested paper in your library?")
          : key === "comment" ? t("Highlight the selected text in this PDF?")
          : key === "show" ? t("Allow voice mode to change your reading position or zoom?")
          : t("Allow voice mode to send the requested reading context to OpenAI?"),
        onConfirm: () => done(!selection || selection.unchanged()), onCancel: () => done(false),
      };
      signal.addEventListener("abort", abort, { once: true });
      askConfirm(prompt);
    }),
  };
}
