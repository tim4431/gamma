import { hasWords, parseVoiceCommand } from "./voiceCommands.js";
import { spokenAnswer } from "./spokenAnswer.js";

// Live accepts 500 tokens per commentary append. A UTF-8 byte budget is
// conservative even for non-Latin prose, without shipping a tokenizer.
function brief(text) {
  const bytes = new Uint8Array(500);
  const { written } = new TextEncoder().encodeInto(text, bytes);
  return new TextDecoder().decode(bytes.subarray(0, written));
}

// Client delegations carry no tool name, arguments or question. Only
// recognize whole reader commands. Leave compound requests to Gamma Chat.
function readerCall(command) {
  const call = (name, args = {}) => ({ name, arguments: JSON.stringify(args) });
  if (command.type === "highlight") return call("highlight_selection");
  if (command.type === "page") return call("go_to_pdf_page", { page: command.page });
  if (command.type === "move") return call("turn_pdf_pages", { delta: command.delta });
  const words = command.text.normalize("NFKC").trim().replace(/[.!。]+$/, "");
  const zoom = /^(?:zoom (?:to )?|缩放到|放大到|缩小到)(\d+)\s*(?:%|percent)$/i.exec(words);
  if (zoom) return call("zoom_pdf", { mode: "percent", percent: Number(zoom[1]) });
  if (/^(zoom in|放大)$/i.test(words)) return call("zoom_pdf", { mode: "in" });
  if (/^(zoom out|缩小)$/i.test(words)) return call("zoom_pdf", { mode: "out" });
  if (/^(go back|返回|上一处)$/i.test(words)) return call("go_back");
  if (/^(what page am i on|第几页|现在是第几页)\??$/i.test(words)) return call("get_reader_state");
  return null;
}

const wordsOf = (parts) => parts.map((part) => part.delta).join("").trim();

// A gap on the session timeline can separate unrelated phrases. A gap
// between packets on the network cannot. Slice *after* matching the offset
// so a later phrase arriving first doesn't replace the requested one.
const PHRASE_GAP = 1800;
function latest(parts, phrases = 1) {
  for (let i = parts.length - 1; i > 0; i--) {
    if (parts[i].start_ms - parts[i - 1].end_ms > PHRASE_GAP && --phrases === 0) return parts.slice(i);
  }
  return parts;
}

// Captions may arrive late and the two speakers can overlap. Grouping
// fragments for display never grants permission to act. Only a client
// delegation can consume an interval of user speech, and only once.
export function liveVoice({ send, update, currentPage, invoke, ask, steer, silence, end, fail }) {
  const seen = new Set(), pages = [];
  let input = [], output = [], through = -1, started;
  let pending, settle, idle, reader, job, serial = 0;
  let closed = false, muted = false;

  function changed() {
    if (closed) return;
    clearTimeout(idle);
    if (!job || muted) idle = setTimeout(end, 60000);
    update({ input: wordsOf(latest(input)), output: wordsOf(output), working: !!job });
  }

  function append(type, id, content) {
    if (!closed) send({ type: "session." + type + ".append", event_id: "gamma_" + ++serial,
      delegation_id: id, content: brief(content) });
  }

  function pageChanged() {
    if (started === undefined || closed) return;
    const page = currentPage();
    if (pages.at(-1)?.page !== page) pages.push({ at: performance.now() - started, page });
  }

  async function runReader(id, call) {
    const request = new AbortController();
    reader = request;
    changed();
    let result;
    try { result = await invoke(call, request.signal); } catch { result = { error: "unavailable" }; }
    if (request.signal.aborted) return;
    reader = null;
    changed();
    append("commentary", id, result?.error ? "Reader command did not run: " + result.error
      : "Reader result: " + JSON.stringify(result));
  }

  function requestParts(at) {
    const parts = input.filter((p) => p.start_ms <= at);
    if (!parts.length || at - parts.at(-1).end_ms > PHRASE_GAP) return [];
    return latest(parts);
  }

  function dispatch() {
    const { id, at, completed } = pending;
    pending = null;
    // Wait briefly for late words at the end of the request. Never borrow
    // words spoken *after* this delegation, or replay a previous question.
    const parts = requestParts(at);
    input = input.filter((p) => p.start_ms > at);
    through = at;
    const text = wordsOf(parts);
    if (!hasWords(text, true)) {
      if (completed) return append("commentary", completed.id, completed.content);
      append("commentary", id, "No clear request was received. Please ask the user to repeat it.");
      return;
    }
    const command = parseVoiceCommand(text);
    if (command.type === "stop") return end();
    const call = command.type !== "ask" || command.text === text ? readerCall(command) : null;
    reader?.abort();
    reader = null;
    if (call) {
      if (completed) append("commentary", completed.id, completed.content);
      return runReader(id, call);
    }
    if (job) {
      if (steer(command.text)) {
        job.id = id;
        append("thinking", id, "A follow-up was submitted to the running chat. Wait for its result.");
      } else {
        append("commentary", id, "Chat is still working. The follow-up was not sent. Please ask again when it finishes.");
      }
      return;
    }
    job = { id };
    changed();
    const page = pages.findLast((item) => item.at <= parts[0].start_ms)?.page;
    ask(command.text, page);
  }

  function schedule() {
    clearTimeout(settle);
    // A delegation can beat its transcript over the wire. Reordering
    // within this grace period is harmless. A missing transcript fails closed.
    const wait = requestParts(pending.at).length ? 300 : PHRASE_GAP;
    settle = setTimeout(dispatch, Math.min(wait, pending.deadline - performance.now()));
  }

  function event(e) {
    if (closed) return;
    if (e.type === "error") return fail();
    if (e.type === "session.started") {
      started = performance.now();
      pages.push({ at: 0, page: currentPage() });
      return changed();
    }
    const user = e.type === "session.input_transcript.delta";
    if (user || e.type === "session.output_transcript.delta") {
      if (typeof e.delta !== "string" || !e.delta || !Number.isFinite(e.start_ms)
        || !Number.isFinite(e.end_ms) || e.start_ms < 0 || e.end_ms < e.start_ms) return;
      if (user && muted) { through = Math.max(through, e.end_ms); return; }
      if (user && e.start_ms <= through) return;
      if (e.event_id && seen.has(e.event_id)) return;
      if (e.event_id) seen.add(e.event_id);
      const parts = user ? input : output;
      parts.push(e);
      parts.sort((a, b) => a.start_ms - b.start_ms);
      // Keep one previous phrase for a delayed handoff, without retaining
      // the entire conversation during a long stretch of ordinary speech.
      if (user && !pending) input = latest(parts, 2);
      if (!user) output = latest(parts).slice(-140);
      if (user && pending && e.start_ms <= pending.at) schedule();
      return changed();
    }
    if (e.type !== "session.delegation.created" || e.delegation?.target !== "client") return;
    const id = e.delegation.id, at = e.offset_ms;
    if (typeof id !== "string" || !id || seen.has(id) || !Number.isFinite(at) || at < 0) return;
    seen.add(id);
    if (muted) { through = Math.max(through, at); return; }
    if (at <= through || (pending && at <= pending.at)) return;
    // Two requests in the same unsettled phrase belong together. The latest
    // one includes the correction, without executing the abandoned command.
    pending = { id, at, deadline: performance.now() + PHRASE_GAP, completed: pending?.completed };
    schedule();
  }

  return {
    event, pageChanged,
    read(answer) {
      if (closed || !job) return;
      const { id } = job;
      job = null;
      changed();
      const content = answer == null ? "Chat could not complete this request. Check the chat before retrying."
        : spokenAnswer(answer) || "The result is displayed in chat.";
      // A reply can finish while a correction is still being transcribed.
      // Keep it in chat and speak it only if the new request is independent.
      if (pending) pending.completed = { id, content };
      else append("commentary", id, content);
    },
    interrupt() {
      silence();
      append("instructions", null, "Stop speaking now. Listen for the user's next request.");
    },
    mute(value) {
      muted = value;
      // Delayed captions from before the mute must not become a fresh
      // request on unmute. The disabled microphone track sends silence.
      through = Math.max(through, performance.now() - started, pending?.at ?? -1, input.at(-1)?.end_ms ?? -1);
      if (value) {
        clearTimeout(settle);
        pending = null;
        input = [];
      }
      changed();
    },
    dispose() {
      closed = true;
      clearTimeout(settle);
      clearTimeout(idle);
      reader?.abort();
    },
  };
}
