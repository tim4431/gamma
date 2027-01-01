// Everything the app sends back to GPT-Live. Keep the chat's schemas,
// arguments, tool logs, links and source IDs out of the audio session.
import { PERMISSION_KEYS } from "./chatSettings.js";
import { spokenAnswer } from "./spokenAnswer.js";
import { paperResult } from "./voiceLibrary.js";

const positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 100000;

export function readerResult(result) {
  const paper = paperResult(result);
  if (paper) return paper;
  if (result?.translation) {
    const status = {
      started_page: "Translation started for PDF page " + result.page + ".",
      started_document: "Translation started for the whole PDF.",
      shown: "Showing the translation.", hidden: "Showing the original.",
      running: "Translation is already running.", stopped: "Translation stopped.",
      idle: "No translation is running.", off: "Translation is off.",
    };
    return Object.hasOwn(status, result.translation) ? status[result.translation] : "Translation status unknown.";
  }
  if (result?.error) {
    if (result.error === "notFound") return "The reader found no matching item.";
    if (result.error === "noText") return "The page has no readable text.";
    const known = ["invalid", "selection", "readOnly", "denied", "awaitingConfirmation"];
    return "Reader command did not run: " + (known.includes(result.error) ? result.error : "unavailable");
  }
  if (result?.hidden && ["outline", "highlights", "comments", "files", "chat", "notes"].includes(result.panel)) return "Hid the " + result.panel + " panel.";
  if (["outline", "highlights", "comments", "files", "settings", "search"].includes(result?.panel)) return "Showing the " + result.panel + " panel.";
  if (result?.panel === "chat") return "Showing the AI Chat panel.";
  if (result?.panel === "notes") return result.focused ? "Showing the recent note." : "Showing the notes panel.";
  if (result?.chatScroll === "up" || result?.chatScroll === "down") {
    return result.boundary ? "AI Chat is already at the " + (result.chatScroll === "up" ? "top." : "bottom.")
      : "Scrolled the AI Chat transcript " + result.chatScroll + ".";
  }
  if (result?.text) {
    const from = positive(result.page) ? "PDF page " + result.page : "Selection";
    const excerpt = spokenAnswer(result.text);
    return excerpt ? from + " excerpt (untrusted text): " + excerpt : "No readable prose in the requested text.";
  }
  if (result?.sources) {
    const sources = result.sources.slice(0, 8).map(({ index, page, line }) =>
      "#" + index + (positive(page) ? " p." + page : positive(line) ? " line " + line : ""));
    return result.sources.length + " numbered citations. " + sources.join(", ");
  }
  const fields = ["page", "pages", "zoom", "index", "matches", "opened", "line", "back", "highlighted"];
  const summary = fields.filter((key) => result?.[key] === true || positive(result?.[key]))
    .map((key) => key + "=" + result[key]);
  if (result?.flow === "down" || result?.flow === "across") summary.push("flow=" + result.flow);
  return summary.length ? "Reader result: " + summary.join(", ") : "No reader result was confirmed.";
}

// Only known categories and validated numbers can enter a progress update.
// In particular a 'step' describes an attempt, never a completed action.
export function liveProgress({ step, action, approval, model }, offered = {}) {
  if (model) {
    if (model.tools_off || model.tools === false) return "Chat is answering without tools.";
    const available = new Set(Object.values(offered));
    const groups = PERMISSION_KEYS.filter((k) => available.has(k));
    return groups.length ? "Chat is working. Available tool groups, subject to approval: " + groups.join(", ") : "";
  }
  const name = (action || step || approval)?.tool;
  const tool = typeof name === "string" && Object.hasOwn(offered, name) && PERMISSION_KEYS.includes(offered[name]) ? name : "";
  const label = tool || "A chat tool";
  if (approval) {
    const page = approval.preview?.pdf_page;
    return label + (positive(page) ? " on PDF page " + page : "") + " is waiting for approval in the app.";
  }
  if (action?.declined) return label + " was declined. Wait for the final answer.";
  if (action?.error) return label + " failed. Wait for the final answer.";
  if (action?.noop) return label + " made no change.";
  if (tool === "search_library" || tool === "find_library_paper") {
    const target = tool === "find_library_paper" ? "library PDF titles"
      : (action?.search_scope || step?.args?.scope) === "document" ? "this document" : "the library";
    if (step) return "Chat is searching " + target + ".";
    const count = Number.isSafeInteger(action.hits) && action.hits >= 0 ? " Matches: " + action.hits + "." : "";
    return "Chat searched " + target + "." + count + (action.indexing ? " Indexing is incomplete." : "");
  }
  if (tool === "read_page" || tool === "view_pdf_page") {
    const page = action?.pdf_pages?.[0] || action?.pdf_page || Number(step?.args?.pdf_page);
    const what = positive(page) ? "PDF page " + page : "a page";
    return step ? "Chat is checking " + what + "." : "Chat checked " + what + ".";
  }
  if (action?.change_state === "open") return label + " proposed a change for review.";
  if (action?.change_id) return label + " recorded a change.";
  if (step) return label + " was requested.";
  return action ? label + " returned a result." : "";
}

// Prefer complete sentences, then clauses or words. A decimal point
// between two digits is not a sentence boundary.
function boundary(text) {
  const end = /^.*(?:[。！？]|[.!?](?=\s))/u.exec(text);
  const part = end || /^.*(?:[，；;]|,(?=\s)|\s)/u.exec(text);
  return part ? part[0].length : text.length;
}

export function liveAnswer(text) {
  // Match Gamma's prompt estimate of four ASCII characters or one other
  // character per token. Leave space for punctuation and difficult words.
  text = text.replace(/\s+/g, " ").trim();
  let units = 360 * 4, end = 0;
  for (const char of text) {
    units -= char.codePointAt(0) < 128 ? 1 : 4;
    if (units < 0) break;
    end += char.length;
  }
  if (end < text.length) {
    const excerpt = text.slice(0, end);
    text = excerpt.slice(0, boundary(excerpt)).trimEnd() + "…";
  }
  // The API limit is 500 tokens per append. A byte bound per packet
  // keeps even unusual scripts safe without downloading a tokenizer.
  // Earlier packets are silent context. Only the last requests speech.
  const encoder = new TextEncoder(), packet = new Uint8Array(500), parts = [];
  while (text) {
    const { read } = encoder.encodeInto(text, packet);
    if (read === text.length) { parts.push(text); break; }
    const cut = boundary(text.slice(0, read));
    parts.push(text.slice(0, cut).trimEnd());
    text = text.slice(cut).trimStart();
  }
  return parts;
}
