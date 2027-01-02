import { permissionDraft, voicePermissionKeys } from "./voicePermissions.js";
import { captureVoiceTargets, validVoiceArguments } from "./voiceTools.js";

// Older servers advertised the intent check before they exposed a catalogue.
const views = ["turn_pdf_pages", "go_to_pdf_page", "zoom_pdf", "scroll_pdf", "scroll_chat", "control_panel"];
const fold = (s) => s.normalize("NFKC").toLowerCase();

// Only send the small data object. Keep the original UI references in the
// closure so a late answer cannot operate on a different note or selection.
export function voiceIntent({ text, context, tools, last, page, library, active, card, recovery }) {
  if (text.length > 600) return null; // A longer turn goes to Chat intact.
  const actions = context.intentActions || views;
  const available = tools.map((tool) => tool.name).filter((name) => {
    if (!actions.includes(name) || name === "ask_chat" || name === "highlight_selection") return false;
    if (card) return name === "scroll_chat" && context.permission("show") === "allow";
    return !active || name !== "open_library_paper";
  });
  const permissions = context.intentActions ? voicePermissionKeys(context.policy) : [];
  if (!available.length && !permissions.length) return null;
  const papers = available.includes("open_library_paper") && library.current();
  const unchanged = captureVoiceTargets(context);
  const data = { text, available };
  if (last && available.includes(last.name)) data.last_scroll = last.name.slice("scroll_".length);
  if (papers) data.paper_choices = papers.choices?.length || 0;
  if (context.recentNote && available.includes("show_panel")) data.recent_note = true;
  if (permissions.length) data.permissions = permissions;
  if (context.intentActions) {
    if (active) data.active_reply = true;
    if (card) data.pending_approval = true;
    if (recovery) data.recovery = true;
  }

  function resolve(result, now, currentTools) {
    const { action, args } = result || {};
    if (["chat", "clarify", "ignore"].includes(action)) {
      return Object.keys(result).length === 1 ? { action } : null;
    }
    if (!args || typeof args !== "object" || Array.isArray(args) || Object.keys(result).length !== 2) return null;
    if (action === "permissions" && permissions.length) {
      const rule = permissionDraft(args, permissions, card);
      return rule && (rule.scope === "chat" || active) ? { action, rule } : null;
    }
    const tool = currentTools.find((t) => t.name === action);
    if (!tool || !available.includes(action)) return null;
    if (action === "open_library_paper") {
      if (papers !== library.current() || Object.keys(args).length !== 1) return null;
      if (Object.hasOwn(args, "pick")) {
        const call = library.choose(args.pick, papers);
        return call && { action, call };
      }
      if (args.cancel && !papers) return null;
    }
    if (!validVoiceArguments(tool, args) || !unchanged(action, args, now)) return null;
    if (args.query && (!fold(text).includes(fold(args.query)) || /https?:\/\//i.test(args.query))) return null;
    if (action === "control_panel" && ["settings", "search"].includes(args.panel)) return null;
    if (action === "show_panel" && args.focus && !data.recent_note) return null;
    // Reader translation follows this view's settings and the page at
    // speech onset. The model cannot supply an alternate target.
    if (action === "translate_pdf" && args.page != null) return null;
    const current = (action === "translate_pdf" && args.mode === "page") || (action === "read_pdf_page" && !args.page);
    const params = current ? { ...args, page } : args;
    return { action, call: { name: action, arguments: JSON.stringify(params) } };
  }
  return { data, resolve };
}
