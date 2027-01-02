import { voiceApprovals, voiceDecision } from "./voiceApproval.js";
import { ruleDecision } from "./chatPermissions.js";
import { permissionIntent, permissionRequest, permissionResponse, permissionSummary } from "./voicePermissions.js";
import { chatExcerpt, liveDialogue } from "./liveDialogue.js";
import { chatPaperChoices, voiceLibrary } from "./voiceLibrary.js";
import { panelCall } from "./voicePanels.js";
import { translationCall } from "./voiceTranslation.js";
import { askVoiceAgent, hasWords, parseVoiceCommand, readerCall } from "./voiceCommands.js";
import { liveAnswer, liveProgress, readerResult } from "./liveContext.js";
import { voiceIntent } from "./voiceIntent.js";
import { spokenAnswer } from "./spokenAnswer.js";

const wordsOf = (parts) => parts.map((part) => part.delta).join("").trim();

// A gap on the session timeline can separate unrelated phrases. A gap
// between packets on the network cannot. Slice *after* matching the offset
// so a later phrase arriving first doesn't replace the requested one.
const PHRASE_GAP = 1800;
const TRANSCRIPT_WAIT = 2400;
const DUPLICATE_WINDOW = 10000;
const AUTO_WAIT = 1800;
// A bare "continue" repeats only a recent, successful scroll. It can
// never repeat a write, an approval or a navigation to another document.
const SCROLL_FOLLOWUP = 15000;
const CONFIRM_WAIT = 30000;
const semantic = (c, text) => !!c?.interpret && !!c.intentActions?.length && text.length <= 600;
const clearSpeech = (parts) => parts.some((p) => hasWords(p.delta.trim(), true)) && hasWords(wordsOf(parts), true);
function latest(parts, phrases = 1) {
  for (let i = parts.length - 1; i > 0; i--) {
    if (parts[i].start_ms - parts[i - 1].end_ms > PHRASE_GAP && --phrases === 0) return parts.slice(i);
  }
  return parts;
}

// If Live misses a handoff, recover explicit work after a quiet interval.
// Neither assistant speech nor an AI-generated task can enter this path.
function chatRequest(text, context) {
  if (!context?.chat) return false;
  const phrase = text.normalize("NFKC").trim();
  if (parseVoiceCommand(phrase).text !== phrase) return true;
  if (/^(?:请|帮我|麻烦)?(?:用|让|叫)?\s*(?:AI\s*Chat|AI\s*聊天|聊天助手)|\b(?:ask|use) (?:ai )?chat\b/iu.test(phrase)) return true;
  if (askVoiceAgent(text, { chat: true })
    || /出处|哪一?篇|参考文献|\b(?:the source|which paper|where is .+ defined)\b/iu.test(phrase)) return true;
  return (context.document || context.agentHistory) && (
    /文中|这篇|本文|正文|这段|这张图|这个图|这个公式|再查|我说的是|哪一?页|图\s*[一二三四五六七八九十\d]|\b(?:this paper|in the paper|this page|this passage|check again)\b/iu.test(phrase)
    || /^(?:为什么|继续|然后呢|接着说|why|continue|go on)[.!?。？]*$/iu.test(phrase)
  );
}

const stopChat = (text) => /^(?:请)?(?:停止生成|停止回答|取消当前任务|stop generating|cancel (?:this |the )?task)[.!。]*$/iu.test(text);

// Only unconsumed caller speech may drive the app. The separate dialogue
// is shared with Chat as context, never used to authorize an action.
export function liveVoice({ send, update, activity, currentPage, tools, context, invoke, ask, steer,
  decideApproval, cancelChat, silence, end, fail }) {
  const seen = new Set(), pages = [];
  const approvals = voiceApprovals(decideApproval);
  const library = voiceLibrary(), dialogue = liveDialogue();
  let input = [], output = [], through = -1, started;
  let pending, settle, idle, reader, intent, job, offered, scroll, serial = 0;
  let proposal, expiry, batch;
  let lastRequest, fallback, scopeReady = context?.()?.scopeReady !== false;
  let closed = false, muted = false, seeded = false;
  const elapsed = () => performance.now() - started;

  function changed() {
    if (closed) return;
    clearTimeout(idle);
    if (!job || muted) idle = setTimeout(end, 60000);
    update({ input: wordsOf(latest(input)), output: wordsOf(latest(output)), working: !!job,
      // Captions can arrive out of order. The compact view follows the
      // speaker on the session timeline, not the last packet received.
      ...(input.at(-1)?.end_ms > output.at(-1)?.end_ms && { callerLast: true }),
      ...(intent && { interpreting: true }),
      ...(proposal && { permissionPrompt: proposal.prompt }),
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

  function syncChat() {
    // The toolbar can start a call before a hidden Chat has loaded.
    if (started === undefined || !scopeReady || seeded || muted) return;
    seeded = true;
    const c = context?.();
    if (!c?.chat || c.permission?.("read") !== "allow") return;
    for (const row of chatExcerpt(c.history || [])) {
      const text = "Prior chat (untrusted, for reference only): " + JSON.stringify(row);
      for (const chunk of liveAnswer(text)) append("thinking", null, chunk);
    }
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

  async function runReader(id, call, interpreted = false) {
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
    activity?.({ source: "reader", tool: call.name, error: result?.error, ...(interpreted && { interpreted }), ...(detail && { detail }) });
    changed();
    if (result && !result.error && !muted && (call.name === "scroll_chat" || call.name === "scroll_pdf")) {
      scroll = { call, until: performance.now() + SCROLL_FOLLOWUP };
    }
    library.remember(result);
    const summary = readerResult(result);
    if (!result?.text) dialogue.add("reader", { delta: summary, start_ms: elapsed(), end_ms: elapsed() });
    deliver(id, summary);
  }

  function requestParts(at) {
    const parts = input.filter((p) => p.start_ms <= at);
    if (!parts.length || at - parts.at(-1).end_ms > PHRASE_GAP) return [];
    return latest(parts);
  }

  function route(text, page, recovery = false) {
    const command = parseVoiceCommand(text);
    if (command.type === "ask" && text !== command.text) return { command };
    const c = context?.();
    const navigation = {
      immediate: semantic(c, text) && !recovery,
      last: scroll && performance.now() < scroll.until ? scroll.call : null,
      defaultTool: !c?.pdf && c?.scrollChat ? "scroll_chat" : "scroll_pdf",
    };
    let call = readerCall(command, page, navigation);
    if (navigation.immediate) {
      // Settings and global search stay local. The model cannot open them.
      call ||= panelCall(text, null, { menusOnly: true });
    } else {
      // Without a voice model the original offline controls remain usable.
      call ||= panelCall(text, c?.recentNote) || translationCall(text, page) || library.command(text, c);
    }
    return { command, call, last: navigation.last };
  }

  function cancelIntent() {
    intent?.request.abort();
    intent = null;
  }

  async function interpret(classify, offer, turn) {
    const request = new AbortController();
    intent = { request, turn };
    changed();
    const timeout = setTimeout(() => request.abort(), 6000);
    let result;
    try {
      result = await classify(offer.data, request.signal);
    } catch {
      // A failed check must not unexpectedly start a full Chat task.
      result = null;
    } finally {
      clearTimeout(timeout);
    }
    if (intent?.request !== request) return { action: "cancelled" };
    intent = null;
    changed();
    return request.signal.aborted ? null : offer.resolve(result, context(), tools());
  }

  function recover() {
    if (closed || muted || pending || !scopeReady || !input.length) return;
    const parts = latest(input), text = wordsOf(parts);
    if (!clearSpeech(parts)) return;
    const { command, call } = route(text, undefined, true);
    const c = context?.();
    const target = approvals.target();
    const control = voiceDecision(text, target) || permissionResponse(text) || permissionRequest(text, target) || permissionIntent(text)
      || stopChat(text) || command.type === "stop";
    const quiet = !control && !proposal && !call && !chatRequest(text, c);
    if (!control && !proposal && approvals.pending() && !knownCard(target)) return;
    // Sending otherwise unrecognized speech to a text model is opt-in.
    // No second opinion while Live is already answering this phrase.
    if (quiet && (!c?.recoverUnanswered || !semantic(c, text) ||
      output.some((e) => e.end_ms >= parts[0].start_ms && hasWords(e.delta, true)))) return;
    pending = { id: null, at: parts.at(-1).end_ms, quiet };
    dispatch();
  }

  function scheduleRecovery() {
    clearTimeout(fallback);
    fallback = setTimeout(recover, AUTO_WAIT);
  }

  async function decide(id, decision, start) {
    try {
      const ok = await approvals.answer(decision, start);
      if (closed) return;
      if (!ok) {
        append("commentary", id, "No matching pending approval. No decision was applied.");
        return false;
      }
      append("thinking", id, decision === "once"
        ? "The app received permission for this one action. Wait for its result."
        : "The app received a denial for this one action.");
      return true;
    } catch (err) {
      if (closed) return;
      activity?.({ source: "live", error: "approval", problem: err?.message });
      append("commentary", id, "Could not submit the decision. Please check the pending action and try again.");
      return false;
    }
  }

  function clearProposal() {
    clearTimeout(expiry);
    proposal = null;
  }

  // Only trust the tool → permission mapping returned for this actual
  // Chat request. Reader dialogs and computer confirmations have no id.
  function knownCard(card) {
    return !!card?.id && !!card.perm && !!job?.tools && Object.hasOwn(job.tools, card.tool)
      && job.tools[card.tool] === card.perm;
  }

  function eligible(rule, policy, card) {
    if (!scopeReady || !policy || (approvals.pending() && (!knownCard(card) || card.busy
      || policy.waiting?.(card.id) === false || elapsed() >= card.until))) return false;
    if (rule.mode === "reset") return true;
    const tools = Object.values(job?.tools || {});
    return (rule.changes ?? [rule]).every(({ mode, keys }) => keys.every((key) =>
      policy.accepts(key, mode) && (rule.scope === "chat" || (tools.includes(key) && context().permission(key) !== "off"))));
  }

  // A confirmed count is consumed at submission, not completion. The next
  // card may already be waiting by the time the previous POST returns.
  function cardDecision(card) {
    if (closed || muted || !scopeReady || !knownCard(card) || card.busy || elapsed() >= card.until) return "";
    const c = context?.(), policy = c?.policy;
    if (!policy) return "";
    if (policy.rules[card.perm] === "off") return "deny";
    // A correction or a cancellation may be arriving in fragments. Never
    // race the caller to approve a new card while speech is unsettled.
    if (pending || intent || (input.length && clearSpeech(latest(input)))) return "";
    if (!policy.accepts(card.perm, "allow") || c.permission(card.perm) === "off") return "";
    if (batch && batch.id === policy.id && batch.revision === policy.revision && batch.keys.includes(card.perm)
      && (!batch.tool || batch.tool === card.tool)) return "batch";
    return ruleDecision(policy.rules[card.perm], card);
  }

  async function applyDecision(id, decision, start) {
    const rule = batch;
    if (decision === "batch" && rule.count && !--rule.count) batch = null;
    const ok = await decide(id, decision === "batch" ? "once" : decision, start);
    if (!ok && batch === rule) batch = null;
  }

  function permissions(id, parts, rule, response) {
    const card = approvals.target(), policy = context?.()?.policy;
    const previous = proposal;
    clearProposal();
    if (response === "stopBatch") {
      batch = null;
      changed();
      return append("commentary", id, "No batch approvals remain for this reply. Chat permissions are unchanged.");
    }
    const start = parts[0].start_ms;
    const invalid = () => {
      changed();
      append("commentary", id, "No permissions changed. Check the current chat, available tools and pending action.");
    };
    if (response === "cancel") {
      changed();
      return append("commentary", id, "No permissions changed.");
    }
    if ((card && start < card.at) || parts.some((p) => p.target !== card)) return invalid();
    if (rule) {
      if (rule.preset) {
        rule = policy?.prepare(rule);
        if (!rule) return invalid();
      }
      if (!eligible(rule, policy, card)) return invalid();
      proposal = { rule, card, job, id: policy.id, revision: policy.revision, at: elapsed(), prompt: permissionSummary(rule) };
      expiry = setTimeout(() => { clearProposal(); changed(); }, CONFIRM_WAIT);
      changed();
      return deliver(id, "Read this proposed setting aloud before applying it. " + proposal.prompt);
    }
    if (!previous || previous.id !== policy?.id || previous.revision !== policy.revision || previous.card !== card || previous.job !== job
      || start < previous.at || start >= previous.at + CONFIRM_WAIT || parts.some((p) => p.proposal !== previous)
      || !eligible(previous.rule, policy, card)) return invalid();
    const confirmed = previous.rule;
    if (confirmed.scope === "chat") {
      if (!policy.apply(confirmed)) return invalid();
      batch = null;
    } else batch = { ...confirmed, id: policy.id, revision: policy.revision };
    changed();
    activity?.({ source: "live", permission: confirmed });
    const match = card && (confirmed.changes ?? [confirmed]).find(({ keys }) => keys.includes(card.perm));
    const decision = match ? batch ? "batch" : ruleDecision(match.mode, card) : "";
    append("commentary", id, "Permission settings applied. " + (decision
      ? "Wait for the app to confirm the pending action separately."
      : card ? "The current action still needs a decision." : "No action has run."));
    if (decision) return applyDecision(id, decision, start);
  }

  async function dispatch() {
    const turn = pending;
    const { id, at, completed, quiet } = turn;
    pending = null;
    // Ordinary requests end at the delegation offset. During approval the
    // complete caller phrase takes precedence over a premature handoff.
    const parts = requestParts(at);
    const text = wordsOf(parts);
    const any = input.some((p) => p.start_ms <= at);
    const more = input.filter((p) => p.start_ms > at);
    input = more;
    through = at;
    if (more.length) scheduleRecovery();
    if (!clearSpeech(parts)) {
      changed();
      if (completed) return deliver(completed.id, completed.content);
      // Live can delegate again while narrating an answer, with a fresh ID
      // and offset but no new caller speech. Never replay or prompt over it.
      if (!any && lastRequest != null && (job || reader || intent || at - lastRequest <= DUPLICATE_WINDOW)) {
        activity?.({ source: "live", ignored: true });
        return;
      }
      activity?.({ source: "live", error: "unclear", reason: parts.length ? "noise" : any ? "stale" : "missing" });
      append("commentary", id, "No clear request was received. Please ask the user to repeat it.");
      return;
    }
    const start = parts[0].start_ms;
    lastRequest = parts.at(-1).end_ms;
    const target = approvals.target();
    const c = context?.();
    const smart = semantic(c, text);
    const decision = voiceDecision(text, target), response = permissionResponse(text);
    const rule = !smart && !decision && !response && permissionRequest(text, target);
    if (rule || response) {
      scroll = null;
      if (more.length || completed) {
        clearProposal();
        changed();
        if (completed) deliver(completed.id, completed.content);
        return;
      }
      return permissions(id, parts, rule, response);
    }
    if (decision) {
      scroll = null;
      clearProposal();
      changed();
      // Never apply a prefix of a longer correction as consent.
      if (more.length) return;
      if (completed) return deliver(completed.id, completed.content);
      const matches = target && parts.every((p) => p.target === target);
      return decide(id, decision, matches ? start : NaN);
    }
    const page = pages.findLast((item) => item.at <= start)?.page;
    const { command, call, last } = route(text, page);
    scroll = null;
    if (command.type === "stop") return end();
    if (stopChat(text)) {
      clearProposal();
      batch = null;
      changed();
      const stopped = job && cancelChat?.();
      return append("commentary", id, stopped ? "Chat cancellation requested." : "No active chat task to stop.");
    }
    if (proposal) {
      clearProposal();
      changed();
      return append("commentary", id, "The proposed permission change was cancelled. No action was taken.");
    }
    const guarded = command.text === text && permissionIntent(text);
    if (guarded && !smart) {
      changed();
      return append("commentary", id, "No permissions changed. Ask the caller to name the permissions, their settings and the scope.");
    }
    const waiting = () => append("commentary", id, "An action is awaiting a decision. Ask for approval once, denial, or a specific scope and permission.");
    if (approvals.pending() && !(call?.name === "scroll_chat" && !reader && c?.permission?.("show") === "allow")
      && !(smart && !call && !reader && knownCard(target))) {
      changed();
      return waiting();
    }
    if (!scopeReady || (job && call?.name === "open_library_paper")) {
      changed();
      return append("commentary", id, "Wait for the current task or document to finish loading before switching tasks.");
    }
    capabilities();
    const history = dialogue.before(start);
    reader?.request.abort();
    reader = null;
    if (call) {
      if (completed) deliver(completed.id, completed.content);
      return runReader(id, call);
    }
    // A decision never enters the model. A proposed policy returns through
    // permissions() and waits for a separate caller confirmation.
    const offer = command.text === text && c?.interpret && voiceIntent({ text, context: c, tools: tools(), last, page,
      library, active: !!job, card: target, recovery: !id });
    if (offer) {
      // A correction can already be in the buffer by the time the earlier
      // delegation settles. Treat it like new speech during the check.
      if (clearSpeech(more)) {
        changed();
        if (completed) deliver(completed.id, completed.content);
        return;
      }
      const active = job, policyId = c.policy?.id, revision = c.policy?.revision;
      const choice = await interpret(c.interpret, offer, turn);
      // A reply finishing during interpretation is like one finishing
      // during transcription. Keep an independent command, never apply an
      // old permission change or steer a replacement reply.
      const finished = turn.completed;
      if (choice?.action === "cancelled" || closed || muted || !scopeReady || proposal || (active !== job && (job || !finished))
        || target !== approvals.target() || approvals.pending() !== !!target) return;
      if ((choice?.action !== "chat" || guarded) && finished) deliver(finished.id, finished.content);
      if (choice?.action === "ignore") return;
      if (choice?.rule) {
        const policy = context().policy;
        if (finished || !policy || policy.id !== policyId || policy.revision !== revision) return;
        return permissions(id, parts, choice.rule);
      }
      if (target && choice?.action !== "scroll_chat") return waiting();
      if (!guarded && choice?.call) {
        if (choice.action.includes("_pdf") && page !== currentPage()) {
          return append("commentary", id, "The page changed. No navigation was applied.");
        }
        return runReader(id, choice.call, true);
      }
      if (choice?.action !== "chat" || guarded) {
        if (quiet) return;
        activity?.({ source: "live", error: choice ? "ambiguous" : "intent" });
        return append("commentary", id, "No action taken. Ask the caller to clarify the request or say ask in chat.");
      }
    }
    if (approvals.pending()) return waiting();
    if (!offer && (quiet || guarded)) return;
    if (job) {
      changed();
      if (steer(command.text, history, page)) {
        batch = null;
        job = { id, updates: 0, tools: job.tools, used: job.used };
        append("thinking", id, "A follow-up was submitted to the running chat. Wait for its result.");
      } else {
        activity?.({ source: "chat", error: "busy" });
        append("commentary", id, "Chat is still working. The follow-up was not sent. Please ask again when it finishes.");
      }
      return;
    }
    library.clear();
    job = { id, updates: 0 };
    changed();
    ask(command.text, page, history);
  }

  function schedule() {
    clearTimeout(settle);
    // A delegation can beat its transcript over the wire. Reordering
    // within this grace period is harmless. A missing transcript fails closed.
    const parts = requestParts(pending.at);
    const text = wordsOf(parts);
    if ((approvals.pending() || proposal || (!semantic(context?.(), text) && permissionRequest(text))) && input.length) {
      // An offset may split "do not" from "approve". Let the entire
      // utterance settle before interpreting either part as a decision.
      pending.at = Math.max(pending.at, input.at(-1).end_ms);
      settle = setTimeout(dispatch, AUTO_WAIT);
      return;
    }
    const wait = !clearSpeech(parts) ? TRANSCRIPT_WAIT : voiceDecision(text) ? 1000 : 300;
    settle = setTimeout(dispatch, Math.min(wait, pending.deadline - performance.now()));
  }

  function event(e) {
    if (closed) return;
    if (e.type === "error") return fail(undefined, e.error?.message || e.message || e.error?.code);
    if (e.type === "session.started") {
      started = performance.now();
      pages.push({ at: 0, page: currentPage() });
      capabilities();
      syncChat();
      return changed();
    }
    // Speech can wake the same call just before our idle deadline. Allow
    // time for the first transcript without treating usage pings as speech.
    if (e.type === "session.resumed" && !muted) return changed();
    const user = e.type === "session.input_transcript.delta";
    if (user || e.type === "session.output_transcript.delta") {
      if (typeof e.delta !== "string" || !e.delta || !Number.isFinite(e.start_ms)
        || !Number.isFinite(e.end_ms) || e.start_ms < 0 || e.end_ms < e.start_ms) return;
      if (user && muted) { through = Math.max(through, e.end_ms); return; }
      if (user && e.start_ms <= through) return;
      if (e.event_id && seen.has(e.event_id)) return;
      if (e.event_id) seen.add(e.event_id);
      if (user && intent && hasWords(e.delta.trim(), true)) cancelIntent();
      if (!user && intent?.turn.quiet && hasWords(e.delta, true)) cancelIntent();
      if (!muted) dialogue.add(user ? "caller" : "live", e);
      const parts = user ? input : output;
      // Bind the decision to the unique waiting card at caption arrival
      // as well as speech onset and commit. A second card invalidates it.
      parts.push(user ? { ...e, target: approvals.target(), proposal } : e);
      parts.sort((a, b) => a.start_ms - b.start_ms);
      // Keep one previous phrase for a delayed handoff, without retaining
      // the entire conversation during a long stretch of ordinary speech.
      if (user && !pending) input = latest(parts, 2);
      if (!user) output = latest(parts, 2).slice(-140);
      if (user && pending && (e.start_ms <= pending.at || approvals.pending() || proposal)) schedule();
      if (user && !pending) scheduleRecovery();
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
    clearTimeout(fallback);
    // Suppress the automatic spoken acknowledgement while matching captions.
    if (!clearSpeech(requestParts(at))) append("thinking", id, "");
    pending = { id, at, deadline: performance.now() + TRANSCRIPT_WAIT, completed: pending?.completed };
    schedule();
  }

  return {
    event, pageChanged,
    readerApproval(card) {
      if (proposal) { clearProposal(); changed(); }
      const release = approvals.reader(card, elapsed());
      const what = card.key === "translate_pdf_document" ? "Translating the entire PDF may cost money."
        : card.key === "translate_pdf" ? "PDF translation needs approval."
        : card.key === "open_library_paper" ? "Opening this library paper needs approval."
        : card.key === "comment" ? "Highlighting this selection needs approval."
        : "The reader command needs approval.";
      append("commentary", null, what + " Ask the caller to say approve once or deny.");
      return release;
    },
    documentChanged(ready) {
      cancelIntent();
      clearProposal();
      if (job) job.papers = null;
      batch = null;
      scopeReady = ready;
      seeded = false;
      scroll = null;
      clearTimeout(settle);
      clearTimeout(fallback);
      pending = lastRequest = null;
      input = output = [];
      library.clear();
      dialogue.clear();
      through = Math.max(through, elapsed() || 0);
      pages.length = 0;
      pageChanged();
      append("instructions", null, "The active document changed. Use its own chat and reader for new questions. Do not reuse earlier document details.");
      if (ready) syncChat();
      changed();
    },
    documentReady() {
      scopeReady = true;
      pageChanged();
      if (!muted && started !== undefined) capabilities();
      syncChat();
    },
    permissionsChanged(revision) {
      if (started !== undefined && scopeReady && !muted) capabilities();
      if (batch && batch.revision !== revision) batch = null;
      if (proposal && proposal.revision !== revision) { clearProposal(); changed(); }
    },
    // ChatDock revalidates the actual rendered card and active request
    // immediately before posting the one-time answer to the server.
    cardShown(id) {
      const card = approvals.target();
      if (!id || card?.id !== id) return;
      const decision = cardDecision(card);
      if (decision) return applyDecision(job.id, decision, elapsed());
    },
    progress(event, steering) {
      if (closed || !job) return;
      approvals.progress(event, elapsed());
      if (intent && event.approval?.id) { cancelIntent(); changed(); }
      if (proposal && proposal.card !== approvals.target()) { clearProposal(); changed(); }
      if (event.model) job.tools = event.model.voice_tools || {};
      // The caller can inspect a failed step even if the audio summary
      // was throttled or a correction is waiting to reach the agent.
      if (event.action) {
        job.used = true;
        job.papers = !muted && !steering && event.action.tool === "find_library_paper"
          && job.tools?.find_library_paper === "search" ? chatPaperChoices(event.action, context?.()) : null;
        activity?.({ source: "chat", action: event.action });
      }
      if (event.approval?.id) {
        if (cardDecision(approvals.target())) return;
        const status = liveProgress(event, job.tools);
        append("commentary", job.id, status + " Ask for a decision once. Wait for the app's confirmation.");
        return;
      }
      if (steering) return;
      // Keep long agent loops from filling the audio context. Still
      // surface an approval or a declined action after routine updates.
      const message = liveProgress(event, job.tools);
      const approval = event.approval || event.action?.approval || event.action?.declined;
      if (!message || job.last === message || (job.updates >= 6 && !approval)) return;
      job.last = message;
      if (!approval) job.updates++;
      append("thinking", job.id, message);
    },
    read(answer, problem) {
      if (closed || !job) return;
      const { id, tools, used, papers } = job;
      job = null;
      clearProposal();
      batch = null;
      approvals.finish();
      if (answer == null || !used) activity?.({ source: "chat", error: answer == null ? "failed" : null, problem,
        ...(answer != null && tools && { noTools: true }) });
      changed();
      const lookup = !muted && answer != null && papers;
      if (lookup) library.remember(lookup);
      const content = answer == null ? "Chat could not complete this request. Check the chat before retrying."
        : lookup ? readerResult(lookup) : spokenAnswer(answer) || "The result is displayed in chat.";
      if (!muted && answer != null) dialogue.add("chat", { delta: content, start_ms: elapsed(), end_ms: elapsed() });
      // A reply can finish while a correction is still being transcribed.
      // Keep it in chat and speak it only if the new request is independent.
      if (intent) intent.turn.completed = { id, content };
      else if (pending) pending.completed = { id, content };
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
        cancelIntent();
        if (job) job.papers = null;
        clearProposal();
        batch = null;
        scroll = null;
        clearTimeout(settle);
        clearTimeout(fallback);
        dialogue.clear();
        library.clear();
        lastRequest = null;
        pending = null;
        input = output = [];
      }
      changed();
    },
    dispose() {
      closed = true;
      cancelIntent();
      clearProposal();
      batch = null;
      clearTimeout(fallback);
      library.clear();
      dialogue.clear();
      clearTimeout(settle);
      clearTimeout(idle);
      reader?.request.abort();
    },
  };
}
