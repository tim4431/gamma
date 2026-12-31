import { hasWords, parseVoiceCommand, readerCall } from "./voiceCommands.js";
import { liveAnswer, liveProgress, readerResult } from "./liveContext.js";
import { spokenAnswer } from "./spokenAnswer.js";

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

// A short, unsaved exchange can resolve "what about that in this paper?".
// Keep both sides separate from the request. Never include overlapping
// speech, an acknowledgement of this request, or old chat playback.
function recentExchange(input, output, parts) {
  if (!parts.length || !/\b(it|that|those|them|there|earlier|again|related|why|how about|what about|continue)\b|刚才|这个|那个|上面|之前|它|相关|继续|为什么/iu.test(wordsOf(parts))) return "";
  const at = parts[0].start_ms;
  const previous = latest(input.filter((p) => p.end_ms < at && at - p.start_ms < 30000));
  if (!previous.length) return "";
  const reply = latest(output.filter((p) => p.start_ms >= previous.at(-1).end_ms && p.end_ms <= at));
  const clip = (items, size) => wordsOf(items).slice(0, size).replace(/[\uD800-\uDBFF]$/, "");
  return reply.length ? "User: " + clip(previous, 180) + "\nVoice: " + clip(reply, 300) : "";
}

// Captions may arrive late and the two speakers can overlap. Grouping
// fragments for display never grants permission to act. Only a client
// delegation can consume an interval of user speech, and only once.
export function liveVoice({ send, update, activity, currentPage, tools, invoke, ask, steer, silence, end, fail }) {
  const seen = new Set(), pages = [];
  let input = [], output = [], through = -1, started;
  let pending, settle, idle, reader, job, offered, serial = 0;
  let closed = false, muted = false;

  function changed() {
    if (closed) return;
    clearTimeout(idle);
    if (!job || muted) idle = setTimeout(end, 60000);
    update({ input: wordsOf(latest(input)), output: wordsOf(latest(output)), working: !!job,
      ...(reader && { reader: reader.name }) });
  }

  function append(type, id, content) {
    if (!closed) send({ type: "session." + type + ".append", event_id: "gamma_" + ++serial,
      delegation_id: id, content });
  }

  function capabilities() {
    if (!tools) return;
    const names = tools().map((t) => t.name).join(", ") || "none";
    if (offered === names) return;
    offered = names;
    append("thinking", null, "Current app shortcuts via delegation, subject to permission: " + names
      + ". Delegate other document tasks to the agent.");
  }

  function deliver(id, content) {
    const packets = liveAnswer(content);
    packets.forEach((part, i) => append(i === packets.length - 1 ? "commentary" : "thinking", id, part));
  }

  function pageChanged() {
    if (started === undefined || closed) return;
    const page = currentPage();
    if (pages.at(-1)?.page !== page) pages.push({ at: performance.now() - started, page });
  }

  async function runReader(id, call) {
    const request = new AbortController();
    reader = { name: call.name, request };
    changed();
    let result, detail;
    try { result = await invoke(call, request.signal); }
    catch (err) {
      result = { error: "unavailable" };
      detail = err?.message;
    }
    if (request.signal.aborted) return;
    reader = null;
    activity?.({ source: "reader", tool: call.name, error: result?.error, ...(detail && { detail }) });
    changed();
    deliver(id, readerResult(result));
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
    const recent = recentExchange(input, output, parts);
    input = input.filter((p) => p.start_ms > at);
    through = at;
    const text = wordsOf(parts);
    if (!hasWords(text, true)) {
      if (completed) return deliver(completed.id, completed.content);
      activity?.({ source: "live", error: "unclear" });
      append("commentary", id, "No clear request was received. Please ask the user to repeat it.");
      return;
    }
    const command = parseVoiceCommand(text);
    if (command.type === "stop") return end();
    capabilities();
    const page = pages.findLast((item) => item.at <= parts[0].start_ms)?.page;
    const call = command.type !== "ask" || command.text === text ? readerCall(command, page) : null;
    reader?.request.abort();
    reader = null;
    if (call) {
      if (completed) deliver(completed.id, completed.content);
      return runReader(id, call);
    }
    if (job) {
      changed();
      if (steer(command.text)) {
        job = { id, updates: 0, tools: job.tools };
        append("thinking", id, "A follow-up was submitted to the running chat. Wait for its result.");
      } else {
        activity?.({ source: "chat", error: "busy" });
        append("commentary", id, "Chat is still working. The follow-up was not sent. Please ask again when it finishes.");
      }
      return;
    }
    job = { id, updates: 0 };
    changed();
    ask(command.text, page, recent);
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
    if (e.type === "error") return fail(undefined, e.error?.message || e.message || e.error?.code);
    if (e.type === "session.started") {
      started = performance.now();
      pages.push({ at: 0, page: currentPage() });
      capabilities();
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
      if (!user) output = latest(parts, 2).slice(-140);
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
    progress(event, steering) {
      if (closed || !job) return;
      // The caller can inspect a failed step even if the audio summary
      // was throttled or a correction is waiting to reach the agent.
      if (event.action) activity?.({ source: "chat", action: event.action });
      if (steering) return;
      // Keep long agent loops from filling the audio context. Still
      // surface an approval or a declined action after routine updates.
      if (event.model) job.tools = event.model.voice_tools || {};
      const message = liveProgress(event, job.tools);
      const approval = event.approval || event.action?.approval || event.action?.declined;
      if (!message || job.last === message || (job.updates >= 6 && !approval)) return;
      job.last = message;
      if (!approval) job.updates++;
      append("thinking", job.id, message);
    },
    read(answer, problem) {
      if (closed || !job) return;
      const { id } = job;
      job = null;
      activity?.({ source: "chat", error: answer == null ? "failed" : null, problem });
      changed();
      const content = answer == null ? "Chat could not complete this request. Check the chat before retrying."
        : spokenAnswer(answer) || "The result is displayed in chat.";
      // A reply can finish while a correction is still being transcribed.
      // Keep it in chat and speak it only if the new request is independent.
      if (pending) pending.completed = { id, content };
      else deliver(id, content);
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
        input = output = [];
      }
      changed();
    },
    dispose() {
      closed = true;
      clearTimeout(settle);
      clearTimeout(idle);
      reader?.request.abort();
    },
  };
}
