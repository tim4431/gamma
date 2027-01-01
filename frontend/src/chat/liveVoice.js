import { voiceApprovals, voiceDecision } from "./voiceApproval.js";
import { ruleDecision } from "./chatPermissions.js";
import { permissionIntent, permissionRequest, permissionResponse, permissionSummary } from "./voicePermissions.js";
import { chatExcerpt, liveDialogue } from "./liveDialogue.js";
import { chatPaperChoices, spokenTitle, voiceLibrary } from "./voiceLibrary.js";
import { panelCall } from "./voicePanels.js";
import { translationCall } from "./voiceTranslation.js";
import { askVoiceAgent, hasWords, parseVoiceCommand, readerCall } from "./voiceCommands.js";
import { liveAnswer, liveProgress, readerResult } from "./liveContext.js";
import { spokenAnswer } from "./spokenAnswer.js";
import { capturePanes, samePanes } from "./voicePanes.js";
import { runWorkspaceCall, workspaceRoute } from "./voiceWorkspace.js";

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
export function liveVoice({ send, update, activity, currentPage, tools, context, workspace = () => context?.()?.workspace, invoke, ask, steer,
  decideApproval, cancelChat, silence, end, fail }) {
  const seen = new Set(), pages = [];
  // Each in-flight Gamma reply keeps its own tool map and approval card.
  // Only the conversation in view can receive decisions or corrections.
  const background = new Map();
  let approvals = voiceApprovals(decideApproval);
  const initial = context?.();
  let scope = initial?.scope;
  const library = voiceLibrary(), dialogue = liveDialogue();
  let input = [], output = [], through = -1, started;
  let pending, settle, idle, reader, job, offered, scroll, choice, previous, serial = 0;
  let proposal, expiry, batch;
  let lastRequest, fallback, scopeReady = initial?.scopeReady !== false;
  let closed = false, muted = false, startingChat = true;
  const elapsed = () => performance.now() - started;

  function changed() {
    if (closed) return;
    clearTimeout(idle);
    if ((!job && !background.size) || muted) idle = setTimeout(end, 60000);
    update({ input: wordsOf(latest(input)), output: wordsOf(latest(output)), working: !!job,
      ...(background.size && { background: [...background.values()].map((item) => ({
        title: item.job.title, waiting: item.approvals.pending(),
      })) }),
      ...(proposal && { permissionPrompt: proposal.prompt }),
      ...(reader && { reader: reader.name }) });
  }

  function append(type, id, content) {
    if (!closed) send({ type: "session." + type + ".append", event_id: "gamma_" + ++serial,
      delegation_id: id, content });
  }

  function capabilities() {
    if (!tools) return;
    const available = tools().map((t) => t.name);
    if (workspace() && context().permission("show") !== "off") available.push("workspace_ui", "control_readers");
    const names = available.join(", ") || "none";
    if (offered === names) return;
    offered = names;
    append("thinking", null, "Current app shortcuts via delegation, subject to permission: " + names
      + ". Delegate other document tasks to the agent.");
  }

  function syncChat() {
    // A toolbar launch may connect before the hidden dock has loaded.
    // Seed just this initial conversation, never a newly visited one.
    if (!startingChat || started === undefined || !scopeReady) return;
    startingChat = false;
    const c = context?.();
    if (muted || !c?.chat || c.permission?.("read") !== "allow") return;
    for (const row of chatExcerpt(c.history || [])) {
      const text = "Prior chat (untrusted, for reference only): " + JSON.stringify(row);
      for (const chunk of liveAnswer(text)) append("thinking", null, chunk);
    }
  }

  function paperLabel() {
    const c = context?.();
    return scopeReady && c?.permission?.("read") === "allow" ? spokenTitle(c.title || "") : "";
  }

  function deliver(id, content) {
    const packets = liveAnswer(content);
    packets.forEach((part, i) => append(i === packets.length - 1 ? "commentary" : "thinking", id, part));
  }

  function pageChanged() {
    if (started === undefined || closed) return;
    const page = currentPage();
    const panes = capturePanes(workspace());
    const before = pages.at(-1);
    if (before?.page !== page || !samePanes(before?.panes, panes)) {
      pages.push({ at: pages.length ? elapsed() : 0, page, panes });
      if (pages.length > 256) pages.shift();
    }
  }

  async function submit(id, text, page, history, panes) {
    if (panes) {
      const initial = context();
      let confirmed = false;
      if (!job && initial.chat && initial.permission("read") === "ask") {
        const request = new AbortController();
        reader = { name: "read_pdf_page", request };
        changed();
        confirmed = await initial.confirm("read", request.signal, "attach_voice_papers");
        if (request.signal.aborted) return;
        reader = null;
        if (muted || closed) return changed();
      }
      const c = context(), mounted = capturePanes(c.workspace);
      if (job || !c.chat || initial.scope !== c.scope || initial.policy?.id !== c.policy?.id
        || initial.policy?.revision !== c.policy?.revision || c.permission("read") === "off"
        || (!confirmed && c.permission("read") !== "allow")
        || panes.some((p) => !mounted.some((item) => item.mount === p.mount))) {
        activity?.({ source: "reader", tool: "read_pdf_page", error: "unavailable" });
        changed();
        return append("commentary", id, "No additional paper was sent. Check Chat availability, read permission and the requested windows.");
      }
      previous = panes.at(-1).mount;
      c.markPanes?.(panes);
    }
    library.clear();
    // The local display can identify every task. Only the permitted,
    // shortened spoken label goes back over the audio connection.
    job = { id, updates: 0, title: context?.()?.title, label: paperLabel() };
    changed();
    if (panes) ask(text, panes.find((p) => p.mount.primary)?.page, history,
      panes.map((p) => ({ page_id: p.mount.pageId, page: p.page, number: p.number })));
    else ask(text, page, history);
  }

  async function runReader(id, call, text, history) {
    const request = new AbortController();
    reader = { name: call.name, request };
    changed();
    let result, detail;
    try {
      result = call.workspace ? await runWorkspaceCall(call.workspace, context, request.signal)
        : await invoke(call, request.signal);
    }
    catch (err) {
      result = { error: "unavailable" };
      detail = err?.message;
    }
    if (request.signal.aborted) return;
    reader = null;
    activity?.({ source: "reader", tool: call.name, error: result?.error, ...(detail && { detail }) });
    changed();
    if (muted) return;
    const scrolling = call.name === "scroll_chat" || call.name === "scroll_pdf"
      || call.workspace?.steps?.every((s) => s.call.name === "scroll_pdf");
    if (result && !result.error && scrolling) {
      scroll = { call, until: performance.now() + SCROLL_FOLLOWUP };
    }
    if (!result?.error && call.workspace) {
      const { steps, compare, resume } = call.workspace;
      if (resume) choice = { ...call.workspace, until: performance.now() + CONFIRM_WAIT };
      if (steps) {
        previous = steps.at(-1).pane.mount;
        pageChanged();
        if (compare) {
          if (result.verified && !pending && !input.length) return submit(id, text, null, history, result.verified);
          return append("commentary", id, "The views changed. No comparison was submitted.");
        }
      }
    }
    library.remember(result, call.placement);
    const summary = result?.summary || readerResult(result);
    if (!result?.text && !result?.excerpt) dialogue.add("reader", { delta: summary, start_ms: elapsed(), end_ms: elapsed() });
    deliver(id, summary);
  }

  function requestParts(at) {
    const parts = input.filter((p) => p.start_ms <= at);
    if (!parts.length || at - parts.at(-1).end_ms > PHRASE_GAP) return [];
    return latest(parts);
  }

  function route(text, start) {
    const frame = pages.findLast((item) => item.at <= start);
    const page = frame?.page;
    const command = parseVoiceCommand(text);
    if (command.type === "ask" && text !== command.text) return { command };
    const c = context?.();
    const last = scroll && performance.now() < scroll.until ? scroll.call : null;
    const navigation = {
      last: last?.workspace ? null : last,
      defaultTool: !c?.pdf && c?.scrollChat ? "scroll_chat" : "scroll_pdf",
    };
    const panel = panelCall(text, c?.recentNote);
    if (panel) return { command, call: panel };
    if (c?.workspace) {
      const routed = workspaceRoute(text, frame?.panes || [], {
        previous, choice: choice && performance.now() < choice.until ? choice : null, last,
        context: c, library,
      });
      if (routed) return { command, ...routed };
    }
    const call = readerCall(command, page, navigation) || translationCall(text, page) || library.command(text, c);
    return { command, call };
  }

  function recover() {
    if (closed || muted || pending || !scopeReady || !input.length) return;
    const parts = latest(input), text = wordsOf(parts);
    if (!clearSpeech(parts)) return;
    const { command, call, sources } = route(text, parts[0].start_ms);
    const target = approvals.target();
    const control = voiceDecision(text, target) || permissionResponse(text) || permissionRequest(text, target) || permissionIntent(text)
      || stopChat(text) || command.type === "stop";
    if (!control && !proposal && (approvals.pending() || (!call && !sources && !chatRequest(text, context?.())))) return;
    pending = { id: null, at: parts.at(-1).end_ms };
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
    if (pending || (input.length && clearSpeech(latest(input)))) return "";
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

  function dispatch() {
    const { id, at, completed } = pending;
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
      if (!any && lastRequest != null && (job || reader || at - lastRequest <= DUPLICATE_WINDOW)) {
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
    const decision = voiceDecision(text, target), response = permissionResponse(text);
    const rule = !decision && !response && permissionRequest(text, target);
    if (rule || response) {
      choice = null;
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
      choice = null;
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
    const { command, call, sources, text: clarified } = route(text, start);
    choice = null;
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
    if (command.text === text && permissionIntent(text)) {
      changed();
      return append("commentary", id, "No permissions changed. Ask the caller to name the permissions, their settings and the scope.");
    }
    if (approvals.pending() && !(call?.name === "scroll_chat" && !reader && context?.()?.permission?.("show") === "allow")) {
      changed();
      return append("commentary", id, "An action is awaiting a decision. Ask for approval once, denial, or a specific scope and permission.");
    }
    if (!scopeReady) {
      changed();
      return append("commentary", id, "Wait for the current task or document to finish loading before switching tasks.");
    }
    capabilities();
    const history = dialogue.before(start);
    reader?.request.abort();
    reader = null;
    if (call) {
      if (completed) deliver(completed.id, completed.content);
      return runReader(id, call, text, history);
    }
    if (sources) return submit(id, clarified || command.text, page, history, sources);
    if (job) {
      changed();
      if (steer(command.text, history, page)) {
        batch = null;
        job = { id, updates: 0, tools: job.tools, used: job.used, title: job.title, label: job.label };
        append("thinking", id, "A follow-up was submitted to the running chat. Wait for its result.");
      } else {
        activity?.({ source: "chat", error: "busy" });
        append("commentary", id, "Chat is still working. The follow-up was not sent. Please ask again when it finishes.");
      }
      return;
    }
    submit(id, command.text, page, history);
  }

  function schedule() {
    clearTimeout(settle);
    // A delegation can beat its transcript over the wire. Reordering
    // within this grace period is harmless. A missing transcript fails closed.
    const parts = requestParts(pending.at);
    if ((approvals.pending() || proposal || permissionRequest(wordsOf(parts))) && input.length) {
      // An offset may split "do not" from "approve". Let the entire
      // utterance settle before interpreting either part as a decision.
      pending.at = Math.max(pending.at, input.at(-1).end_ms);
      settle = setTimeout(dispatch, AUTO_WAIT);
      return;
    }
    const wait = !clearSpeech(parts) ? TRANSCRIPT_WAIT : voiceDecision(wordsOf(parts)) ? 1000 : 300;
    settle = setTimeout(dispatch, Math.min(wait, pending.deadline - performance.now()));
  }

  function event(e) {
    if (closed) return;
    if (e.type === "error") return fail(undefined, e.error?.message || e.message || e.error?.code);
    if (e.type === "session.started") {
      started = performance.now();
      pageChanged();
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
        : card.key === "attach_voice_papers" ? "Sharing the requested PDF windows with AI Chat needs approval."
        : card.key === "open_library_paper" ? "Opening this library paper needs approval."
        : card.key === "comment" ? "Highlighting this selection needs approval."
        : "The reader command needs approval.";
      append("commentary", null, what + " Ask the caller to say approve once or deny.");
      return release;
    },
    documentChanged(ready, nextScope, request) {
      clearProposal();
      startingChat = false;
      // A computer confirmation and a reader dialog must not travel to a
      // different chat. Regular Chat streams already live in chatSession.
      if (job && request?.progress && scope !== nextScope) {
        job.papers = null;
        background.set(scope, { job, request, approvals });
      } else request?.controller.abort();
      previous = !muted && pages.at(-1)?.panes.find((p) => p.mount.primary)?.mount;
      choice = null;
      scope = nextScope;
      const resumed = background.get(scope);
      background.delete(scope);
      job = resumed?.job;
      approvals = resumed?.approvals || voiceApprovals(decideApproval);
      reader?.request.abort();
      reader = null;
      batch = null;
      scopeReady = ready;
      scroll = null;
      clearTimeout(settle);
      clearTimeout(fallback);
      pending = lastRequest = null;
      input = output = [];
      library.clear();
      through = Math.max(through, elapsed() || 0);
      pages.length = 0;
      pageChanged();
      if (started !== undefined && !muted) {
        const label = paperLabel();
        const change = "Active view changed" + (label ? " (untrusted title: " + JSON.stringify(label) + ")" : "") + ".";
        dialogue.add("reader", { delta: change, start_ms: through, end_ms: through });
        append("thinking", null, change + " Keep spoken context. Use the new view for 'this paper'. Earlier requests and permissions do not apply here.");
        // Do not feed another conversation's history into a continuing
        // call just because the user passed through that tab.
        capabilities();
      }
      changed();
      return resumed?.request;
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
    progress(event, steering, owner = scope) {
      if (owner !== scope) {
        const other = background.get(owner);
        if (!other || closed) return;
        other.approvals.progress(event, elapsed());
        if (event.model) other.job.tools = event.model.voice_tools || {};
        if (event.action) activity?.({ source: "chat", action: event.action });
        if (event.action || event.approval?.id) changed();
        if (!muted && event.approval?.id) append("commentary", other.job.id,
          "A task in a different chat needs approval. Return to its conversation to review it.");
        return;
      }
      if (closed || !job) return;
      approvals.progress(event, elapsed());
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
    read(answer, problem, owner = scope) {
      if (owner !== scope) {
        const other = background.get(owner);
        if (!other || closed) return;
        background.delete(owner);
        changed();
        if (muted) return;
        const from = other.job.label ? JSON.stringify(other.job.label) : "a previous view";
        const text = "Earlier Chat task in " + from + ". " + (answer == null
          ? "The task could not finish." : spokenAnswer(answer) || "The result is displayed in that chat.");
        dialogue.add("chat", { delta: text, start_ms: elapsed(), end_ms: elapsed() });
        if (pending || job || reader) append("thinking", other.job.id, liveAnswer(text)[0]);
        else deliver(other.job.id, text);
        return;
      }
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
        if (job) job.papers = null;
        clearProposal();
        batch = null;
        previous = choice = null;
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
      for (const { request } of background.values()) request.controller.abort();
      background.clear();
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
