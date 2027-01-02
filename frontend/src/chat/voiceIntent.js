import { validVoiceArguments } from "./voiceTools.js";

// Even a forged response can only suggest a reversible view change. The
// normal tool runner checks each argument and the current permissions again.
const navigation = new Set(["turn_pdf_pages", "go_to_pdf_page", "zoom_pdf", "scroll_pdf", "scroll_chat", "control_panel"]);

export function intentInput(text, tools, last) {
  if (text.length > 600) return null;
  const available = tools.map((t) => t.name).filter((name) => navigation.has(name));
  if (!available.length) return null;
  const last_scroll = last && available.includes(last.name) && (last.name === "scroll_chat" || last.name === "scroll_pdf")
    ? last.name.slice("scroll_".length) : undefined;
  return { text, available, last_scroll };
}

export function intentResult(input, result, tools) {
  const { action, args } = result || {};
  if (action === "chat" || action === "clarify") {
    return Object.keys(result).length === 1 ? { action } : null;
  }
  const tool = tools.find((t) => t.name === action);
  if (!tool || !navigation.has(action) || !input.available.includes(action) || Object.keys(result).length !== 2
    || !validVoiceArguments(tool, args)) return null;
  if (action === "control_panel" && !["outline", "highlights", "comments", "files", "notes", "chat"].includes(args.panel)) return null;
  return { action, call: { name: action, arguments: JSON.stringify(args) } };
}
