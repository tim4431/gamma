// The chat's queue and Steer, as Codex has them (docs/dev/ai.md "Queue and
// Steer"). What the user sends while a reply runs in a conversation waits
// here, in order, drawn above the composer (ChatQueue.jsx), and goes as the
// next message once the reply ends on its own. A reply that was stopped or
// failed pauses the queue until Resume or Send on a queued row. A fresh
// prompt leaves it paused. Steer hands a queued message to the
// running reply instead (Gamma AI's: POST /api/ai/chat/steer/{reply},
// gamma/ai_steer.py; a computer agent's turn: POST
// /api/local-agents/chat/turns/{turn}/steer), which takes it at its next
// step. Until the reply says it did (Gamma AI's stream `{"steered"}`, the
// turn's message its `steers`) it stays here, marked as steering at the
// front; a reply that ends first leaves it there as the next message.
//
// Kept per conversation key for the tab's life, apart from the dock, so a
// reply that ends while the dock shows another bucket keeps its queue for
// when the dock comes back to it. A reload loses it, as Codex's.
//
// An item: {id, text, parts, state: "queued" | "steering"}, `parts` what
// went with the message from the composer (Gamma AI's pictures, files,
// passages and notes; a computer agent's passages; for both, the
// transcript's passages it quotes, `quotes`, and the skills it runs,
// `skills`: [{id, name, args}], chat/skills.js skillsIn). `text` is the
// message as typed, its mentions in it; the skills were read off it once,
// as it was queued, and never are again: an edit of the row says what it
// runs now (edit).
import { useCallback, useSyncExternalStore } from "react";
import { charCount } from "./passageBudget.js";
import { quoteMarkdown, withChatQuotes } from "./chatQuotes.js";

const EMPTY = Object.freeze({ items: Object.freeze([]), paused: false, reply: "" });
const queues = new Map(); // key -> {items, paused, reply}: `reply` the running reply's steer id, "" for none
const heard = new Set();

// A page can have several conversations, including archived ones reopened
// in this tab. A first send establishes the id before accepting follow-ups.
export const keyFor = (bucket, agent, conversation) =>
  conversation ? JSON.stringify([bucket, agent, conversation]) : "";

// A Gamma queue follows the prompt that started its reply. A save from
// another tab can change the first message while the stream is still open.
// After completion or a History swap, find that prompt in the transcript.
export function transcriptKey(bucket, agent, messages) {
  if (!queues.size) return "";
  for (let i = messages.length - 1; i >= 0; i--) {
    const key = keyFor(bucket, agent, messages[i].id);
    if (queues.has(key)) return key;
  }
  return "";
}

export const queueOf = (key) => queues.get(key) || EMPTY;

function change(key, edit) {
  if (!key) return;
  const before = queueOf(key);
  const after = edit(before);
  if (after === before) return;
  if (!after.items.length && !after.reply) queues.delete(key);
  else queues.set(key, after);
  for (const listener of heard) listener();
}

const withItems = (q, items) => ({ ...q, items, paused: q.paused && items.length > 0 });

// A message sent while the reply runs, at the end of the queue.
export function enqueue(key, { id, text, parts = {} }) {
  change(key, (q) => withItems(q, [...q.items, { id, text, parts, state: "queued" }]));
}

export function discard(key) {
  change(key, () => EMPTY);
}

export function remove(key, id) {
  change(key, (q) => (q.items.some((m) => m.id === id) ? withItems(q, q.items.filter((m) => m.id !== id)) : q));
}

// An open edit stays with the row through navigation. The previous
// instruction must never leave the queue while its replacement is pending.
export function draft(key, id, text) {
  change(key, (q) => withItems(q, q.items.map((m) => m.id === id && m.state === "queued"
    ? { ...m, draft: text } : m)));
}

// A queued message's text, edited in its row, with the skills the edited
// text runs (`ran`, read off it again by the caller; [] for none).
export function edit(key, id, text, ran = []) {
  const runs = (parts) => {
    const { skills: _was, ...rest } = parts || {};
    return ran.length ? { ...rest, skills: ran } : rest;
  };
  change(key, (q) => withItems(q, q.items.map((m) => (m.id === id && m.state === "queued"
    ? { ...m, text, draft: undefined, parts: runs(m.parts) } : m))));
}

// Moved to `to` (0 … the count: before the message at that index, or last),
// as shared/ui/useDragOrder.js reports a drop. A message being steered in
// stays where it is, at the front, and none goes ahead of it.
export function move(key, id, to) {
  change(key, (q) => {
    const from = q.items.findIndex((m) => m.id === id);
    if (from < 0 || q.items[from].state !== "queued") return q;
    const items = [...q.items];
    const [item] = items.splice(from, 1);
    const front = items.filter((m) => m.state === "steering").length;
    items.splice(Math.max(front, to > from ? to - 1 : to), 0, item);
    return items.every((m, i) => m === q.items[i]) ? q : withItems(q, items);
  });
}

// The message handed to the running reply: marked, behind the others being
// steered in, ahead of everything queued. Its item, or null.
export function steer(key, id) {
  const item = queueOf(key).items.find((m) => m.id === id && m.state === "queued" && m.draft === undefined);
  if (!item) return null;
  change(key, (q) => {
    const rest = q.items.filter((m) => m.id !== id);
    const front = rest.filter((m) => m.state === "steering").length;
    return withItems(q, [...rest.slice(0, front), { ...item, state: "steering" }, ...rest.slice(front)]);
  });
  return item;
}

// The reply did not take it (the steer request failed): queued again, at
// the front.
export function unsteer(key, id) {
  change(key, (q) => (q.items.some((m) => m.id === id && m.state === "steering")
    ? withItems(q, q.items.map((m) => (m.id === id ? { ...m, state: "queued" } : m))) : q));
}

// The reply took these in (`{"steered": {ids}}`): they leave the queue for
// the transcript. Returns them, in their order here.
export function landed(key, ids) {
  const taken = queueOf(key).items.filter((m) => ids.includes(m.id));
  if (taken.length) change(key, (q) => withItems(q, q.items.filter((m) => !ids.includes(m.id))));
  return taken;
}

// Only an explicit action on the queue resumes it. Typing a correction
// after Stop must not release instructions for the abandoned reply.
export function resume(key) {
  change(key, (q) => q.paused ? { ...q, paused: false } : q);
}

// Clear just the selected waiting rows. A message already handed to the
// agent stays until the reply acknowledges it or ends.
export function clearQueued(key, ids) {
  change(key, (q) => withItems(q, q.items.filter((m) => m.state !== "queued" || !ids.includes(m.id))));
}

// A new turn in this chat, including a retry or an edit, takes over
// the waiting rows without changing whether the user paused them.
export function continueIn(key, nextKey) {
  const q = queueOf(key);
  if (!q.items.length || key === nextKey || !nextKey) return;
  queues.delete(key);
  change(nextKey, () => q);
}

// The running reply takes steered messages under `reply` (the stream's
// `{"steer"}` line).
export function steerTo(key, reply) {
  change(key, (q) => ({ ...q, reply }));
}

// The reply ended: what it did not take in is queued again, and the queue
// goes on (`ok`) or pauses (stopped, failed).
export function ended(key, ok) {
  change(key, (q) => {
    const steering = q.items.some((m) => m.state === "steering");
    const paused = q.paused || !ok;
    if (!steering && q.paused === paused && !q.reply) return q;
    return { items: steering ? q.items.map((m) => ({ ...m, state: "queued" })) : q.items, paused, reply: "" };
  });
}

// The next message to send now, taken off the queue; null while paused or
// empty.
export function next(key) {
  const q = queueOf(key);
  const item = !q.paused && q.items.find((m) => m.state === "queued");
  if (!item || item.draft !== undefined) return null;
  remove(key, item.id);
  return item;
}

// --- what a message carries ---------------------------------------------

const SHOWN_QUOTE = 280;    // characters of the quoted passages a sent message's bubble shows
const STEER_MAX = 32_000;   // characters a steered message carries (gamma/ai_steer.py MAX_TEXT)

// The passages a message quotes: PDF selections, the selection in the note
// the cursor is in, the notes attached (their text).
export function quotesOf(parts = {}) {
  return [...(parts.selections || []).map((s) => s.text), parts.cursor?.sel?.text,
    ...(parts.notes || []).map((n) => n.text)].filter(Boolean);
}

// A sent message's text as its bubble shows it: the message, then the start
// of what it quotes.
export function quotedText(text, quotes) {
  const quoted = quotes.join("\n\n---\n\n");
  return quoted ? `${text}\n\n${quoteMarkdown(`${quoted.slice(0, SHOWN_QUOTE)}${quoted.length > SHOWN_QUOTE ? "…" : ""}`)}` : text;
}

// What a message says as it goes: the transcript's passages it quotes
// (chat/chatQuotes.js), then what the user wrote.
export const messageText = (text, parts = {}) => withChatQuotes(String(text || "").trim(), parts?.quotes);

// A queued message keeps the page selection, PDF switch and extensions it
// was sent with. Only a fresh request can change a running reply's.
function contextChanged(user, { pages, includeNotes, attachPdf }) {
  const previous = user?.contextPages || [];
  return pages.length !== previous.length || pages.some((id, i) => id !== previous[i].id)
    || !!user?.includeNotes !== includeNotes || !!user?.pdfDocs?.length !== attachPdf;
}

const extensionsChanged = (user, { extensions = [] }) => {
  const previous = user?.contextExtensions || [];
  return extensions.length !== previous.length || extensions.some(({ id }) => !previous.some((had) => had.id === id));
};

// A steer can add text, pictures and quotes. An attached file, a skill
// or a change to what to read or use needs a new request. A local
// turn accepts PDF selections separately and checks its own text limit.
export function steerLimit(item, local = false, user) {
  const parts = item.parts || {};
  if (parts.skills?.length) return "skills";
  if (parts.context && contextChanged(user, parts.context)) return "context";
  if (parts.context && extensionsChanged(user, parts.context)) return "extensions";
  if (parts.files?.length || parts.notes?.some((n) => n.kind !== "note")) return "attachments";
  if (!local && charCount(steerBody(item).text) > STEER_MAX) return "length";
  return "";
}

export const canSteer = (item, local = false, user) => !!item && !steerLimit(item, local, user);

// The steer request's body (POST /api/ai/chat/steer/{reply}): the text with
// the passages it quotes in full, and its pictures.
export function steerBody(item) {
  const quoted = quotesOf(item.parts).map((q) => q.split("\n").map((line) => `> ${line}`).join("\n")).join("\n\n---\n\n");
  const said = messageText(item.text, item.parts);
  const text = quoted ? `${said}\n\n${quoted}` : said;
  return { id: item.id, text, images: item.parts?.images || [] };
}

// The user's message the transcript shows where the reply took steered
// messages in: their texts as sent messages read, their pictures, and the
// extensions attached, the same for each (extensionsChanged).
export function steeredMessage(items, id) {
  const images = items.flatMap((m) => m.parts?.images || []);
  const extensions = items[0]?.parts?.context?.extensions || [];
  return {
    id, role: "user", steered: true,
    text: items.map((m) => quotedText(messageText(m.text, m.parts), quotesOf(m.parts))).join("\n\n"),
    ...(images.length ? { images } : {}),
    ...(extensions.length ? { contextExtensions: extensions } : {}),
  };
}

// The conversation's queue, `key` "" for none.
export function useChatQueue(key) {
  const subscribe = useCallback((listener) => { heard.add(listener); return () => heard.delete(listener); }, []);
  return useSyncExternalStore(subscribe, () => (key ? queueOf(key) : EMPTY));
}
