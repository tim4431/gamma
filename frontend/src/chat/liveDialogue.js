import { spokenAnswer } from "./spokenAnswer.js";

const clip = (text, n) => text.slice(0, n).replace(/[\uD800-\uDBFF]$/, "");

// Only the server's interpretation of this request belongs in the bubble.
// Keep text as the caller's own words for history, corrections and retries.
export function voiceTaskOf(message, task = message.voiceTask) {
  if (message.role !== "user" || message.steered || typeof task !== "string") return "";
  const value = task.trim();
  return value !== message.text && [...value].length <= 600 ? value : "";
}

// Only completed prose in this Gamma conversation can seed Live. Never
// serialize message objects (tool arguments, reasoning, images or source IDs).
export function chatExcerpt(messages) {
  const rows = [];
  for (const message of messages.slice(-6)) {
    if (message.partial || message.error || !message.text || !["user", "ai"].includes(message.role)) continue;
    const text = clip(spokenAnswer(message.text), 200);
    if (text) rows.push({ speaker: message.role === "ai" ? "chat" : "caller", text });
  }
  return rows.slice(-4);
}

// The audio model and Chat have separate histories. Keep an ordered record
// for this call only. An entry here can never trigger a command or a grant.
export function liveDialogue() {
  const records = [];
  return {
    add(speaker, part) {
      const at = records.findLastIndex((r) => r.start_ms <= part.start_ms);
      records.splice(at + 1, 0, { speaker, start_ms: part.start_ms, end_ms: part.end_ms, delta: clip(part.delta, 600) });
      if (records.length > 600) records.shift();
    },
    before(at) {
      const rows = [];
      let end;
      for (const part of records) {
        if (part.start_ms >= at || part.end_ms > at) continue;
        let row = rows.at(-1);
        if (row?.speaker !== part.speaker || part.start_ms - end > 1800) {
          row = { speaker: part.speaker, text: "" };
          rows.push(row);
        }
        row.text += part.delta;
        end = part.end_ms;
      }
      let budget = 6000;
      const result = [];
      for (let i = rows.length - 1; i >= 0 && budget && result.length < 20; i--) {
        const text = clip(rows[i].text.trim(), Math.min(600, budget));
        if (!text) continue;
        result.unshift({ speaker: rows[i].speaker, text });
        budget -= text.length;
      }
      return result;
    },
    clear() { records.length = 0; },
  };
}
