import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { t } from "../shared/i18n/i18n.js";
import { useStableActions } from "../shared/lib/stableActions.js";
import { ChevronDownIcon, ChevronUpIcon, MicIcon, MicOffIcon, StopIcon, XIcon } from "../shared/ui/Icons";
import { keepSelection } from "../shared/ui/press.js";
import { fmtClock } from "../replay/clock.js";
import { runVoiceReader } from "../pdf/voiceReader.js";
import { VOICE_ENGINES } from "./voiceEngines.js";
import { canCall, openVoice } from "./voiceSession.js";
import { liveVoice } from "./liveVoice.js";
import { LIVE_INITIAL_SECONDS, LIVE_RATES } from "./liveUsage.js";
import { fmtCost, fmtPrice } from "./tokenUsage.js";
import { askVoiceAgent } from "./voiceCommands.js";
import { realtimeTurns } from "./realtimeTurns.js";
import { runVoiceTool, voiceTools } from "./voiceTools.js";
import { activityRow, latestActivity, VoiceActivity } from "./VoiceActivity.jsx";
import VoiceOrb from "./VoiceOrb.jsx";

// Changing engines changes the billing and microphone behavior.
let explained = "";

function pdfFeedback(result) {
  if (result?.page) return t("Page {page}", { page: result.page });
  if (result?.highlighted) return t("Selection highlighted");
  if (result?.error === "selection") return t("Select text on one visible PDF page first.");
  if (result?.error === "readOnly") return t("You can’t highlight this PDF.");
  return t("Open a PDF to use this command.");
}

function Control({ label, onClick, children, className = "" }) {
  return (
    <button type="button" className={"uiBtn chatCircleBtn " + className}
      aria-label={label} title={label} onMouseDown={keepSelection} onClick={onClick}>
      {children}
    </button>
  );
}

const estimatedCost = (usd) => (usd >= 0.01 ? "≈" : "") + fmtCost(usd);

function LiveUsage({ usage }) {
  const { provider, active, paused, cost, elapsed } = usage;
  const connection = provider ? t("Personal API · {provider}", { provider }) : t("Personal OpenAI API");
  return (
    <details className="chatVoiceUsage">
      <summary>
        <span className="chatVoiceProvider" title={connection}>{connection}</span>
        <span className="chatVoicePrice">{fmtClock(elapsed * 1000)} · {estimatedCost(cost)}</span>
      </summary>
      <div>{t("Billed as active · {time} at {price}/min", { time: fmtClock(active * 1000), price: fmtPrice(LIVE_RATES.active) })}</div>
      <div>{t("Billed as standby · {time} at {price}/min", { time: fmtClock(paused * 1000), price: fmtPrice(LIVE_RATES.standby) })}</div>
      <div>{t("The first {seconds} seconds are prepaid and count toward this call. Voice estimate only. Chat and tools are billed separately.", { seconds: LIVE_INITIAL_SECONDS })}</div>
    </details>
  );
}

export function WorkspaceVoice({ call }) {
  const adapter = useSyncExternalStore(call.subscribe, call.snapshot);
  const [marks, setMarks] = useState(null);
  useEffect(() => {
    if (!marks) return;
    const timeout = setTimeout(() => setMarks(null), marks.numbers ? 8000 : 1400);
    return () => clearTimeout(timeout);
  }, [marks]);
  return adapter && <>
    <VoiceMode {...adapter} channel={call} markPanes={(panes, numbers) => setMarks({ panes, numbers })}
      targets={marks && !marks.numbers ? marks.panes.map((pane) => "№ " + pane.number + " " + pane.title).join(" · ") : ""} />
    {marks?.panes.map(({ mount, group, number }) => {
      const host = mount.viewerRef.current?.closest(".viewerWrap");
      if (!host || adapter.workspace?.readers.mounted.get(mount.handle) !== mount) return null;
      return createPortal(
        <div className="voicePaneMark" aria-hidden="true"><span>{number}</span></div>, host, group);
    })}
  </>;
}

export default function VoiceMode({ settings, engines, openSettings, channel, slot, title, targets, reveal, pdfRef, onAsk, onSteer, onSave, onReceipt, workspace, markPanes,
  needsChat, context, computer, chatAvailable, onEnd, conversation, stop, busy, last, failed, onVoiceApproval, approvalAnswered,
  permissionChip, permissionRevision, scope, scopeReady }) {
  const live = settings.voiceEngine === "live";
  const onPdf = pdfRef && ((command) => runVoiceReader(pdfRef, command));
  const readers = workspace?.readers;
  const locationLabel = targets || title;
  const engine = VOICE_ENGINES[settings.voiceEngine];
  const issue = !engines.length ? t("Connect a personal OpenAI API key in Settings → Models to use voice mode.")
    : !engines.includes(settings.voiceEngine) ? live ? t("Update your Gamma server or choose Realtime API in Settings → AI → Models.")
      : t("Choose GPT-Live in Settings → AI → Models.")
    : !canCall() ? t("Voice mode needs WebRTC and microphone access over HTTPS or localhost.") : "";
  const [phase, setPhase] = useState("intro");
  const [caption, setCaption] = useState("");
  const [error, setError] = useState(null);
  const [activity, setActivity] = useState([]);
  const [muted, setMuted] = useState(false);
  const [captions, setCaptions] = useState({});
  const [playing, setPlaying] = useState(false);
  const [usage, setUsage] = useState(null);
  const [turnId, setTurnId] = useState("");
  const [expanded, setExpanded] = useState(false);
  const call = useRef(null);
  const turns = useRef(null);
  const timer = useRef(null);
  const chat = useRef(conversation);
  const location = useRef({ scope, scopeReady });
  const firstMessage = useRef(false);
  const pending = useRef(null);

  function release(receipt) {
    clearTimeout(timer.current);
    pending.current?.controller.abort();
    turns.current?.dispose();
    call.current?.close(receipt);
    call.current = turns.current = pending.current = null;
  }

  const actions = useStableActions({
    end() { release(); onEnd(); },
    fail(message = t("The voice session failed. Try again."), detail) {
      release();
      setError({ message, detail: typeof detail === "string" ? detail : "" });
      setPhase("intro");
    },
    show(next, text) {
      clearTimeout(timer.current);
      if (next === "listening") timer.current = setTimeout(actions.end, 60000);
      if (next === "thinking") timer.current = setTimeout(actions.fail, 45000);
      setPhase(next);
      setCaption(text);
    },
    send: (event) => call.current?.send(event),
    silence: () => call.current?.silence(),
    onSpeaking: setPlaying,
    onUsage: setUsage,
    update: (state) => { setCaptions(state); setPhase("listening"); },
    activity(event) {
      const row = activityRow(event);
      setActivity((prev) => [row, ...prev]);
    },
    pdf: (command) => pdfFeedback(onPdf?.(command)),
    currentPage: () => onPdf?.({ type: "status" })?.page,
    workspace: () => workspace,
    needsChat: (text) => needsChat || askVoiceAgent(text, actions.context()),
    tools: () => voiceTools(actions.context()),
    context: () => ({
      ...context(live ? (card) => turns.current?.readerApproval(card) : null),
      scope, scopeReady, title, markPanes, pdf: onPdf,
    }),
    invoke: (item, signal) => pending.current?.confirming ? { error: "awaitingConfirmation" }
      : runVoiceTool(actions.context(), item, signal, actions.context),
    save(question, answer) {
      firstMessage.current = !conversation;
      onSave(question, answer);
    },
    steer: (text, dialogue, page) => !!pending.current && onSteer(text, pending.current, { voice_dialogue: dialogue, voice_page: page }),
    decideApproval: (id, decision) => pending.current ? onVoiceApproval(id, decision, pending.current) : false,
    cancelChat() {
      if (!pending.current || !stop || computer) return false;
      stop.onClick();
      return true;
    },
    submit: (text, request) => onAsk(text, request),
    answer(text) {
      const problem = pending.current?.problem;
      pending.current = null;
      setTurnId("");
      if (!live) {
        if (text == null) return actions.end();
        call.current.enable(!muted);
      }
      turns.current.read(text, problem);
    },
    async ask(text, page, dialogue, sources) {
      const request = { page, live, scope, sources, controller: new AbortController(), confirming: live && computer };
      pending.current = request;
      if (live && !computer) {
        request.dialogue = dialogue;
        request.progress = (event, steering) => {
          if (!request.controller.signal.aborted) turns.current?.progress(event, steering, request.scope);
        };
      }
      if (!live) call.current.enable(false);
      let sent;
      try {
        // A computer agent has its own permission system. Confirm the
        // reconstructed request before giving it to that agent.
        if (request.confirming) {
          const approved = await context().confirm("computer", request.controller.signal, text);
          request.confirming = false;
          if (!approved) {
            request.problem = t("declined");
            if (pending.current === request) actions.answer(null);
            return;
          }
        }
        if (pending.current !== request) return;
        firstMessage.current = !conversation;
        sent = await actions.submit(text, request);
      } catch (err) { request.problem = err?.message; sent = false; }
      if (pending.current !== request) {
        if (live && !computer && !request.controller.signal.aborted) {
          turns.current?.read(sent?.text, request.problem, request.scope);
        }
        return;
      }
      if (!sent) firstMessage.current = false;
      if (sent?.turnId) setTurnId(sent.turnId);
      else actions.answer(sent?.text);
    },
    onEvent(event) {
      if (event.type === (live ? "session.started" : "session.created")) explained = engine;
      turns.current?.event(event);
    },
    onError(message) { actions.fail(message); },
    level: () => call.current?.level() || 0,
  });

  function start() {
    if (call.current || issue) return;
    firstMessage.current = false;
    setMuted(false);
    setError(null);
    setActivity([]);
    setCaption("");
    setTurnId("");
    setPlaying(false);
    setUsage(null);
    setCaptions({});
    setPhase("connecting");
    turns.current = live ? liveVoice(actions) : realtimeTurns(actions);
    call.current = openVoice(settings, actions);
  }

  useLayoutEffect(() => {
    const previous = location.current;
    location.current = { scope, scopeReady };
    if (live && (previous.scope !== scope || !previous.scopeReady)) {
      chat.current = conversation;
      firstMessage.current = false;
      if (previous.scope !== scope) {
        pending.current = turns.current?.documentChanged(scopeReady, scope, pending.current) || null;
        setTurnId("");
      } else if (scopeReady) turns.current?.documentReady();
      return;
    }
    if (!live && busy && !pending.current) return actions.end();
    if (chat.current !== conversation) {
      if (chat.current || !firstMessage.current) {
        if (!live) actions.end();
        else {
          pending.current?.controller.abort();
          pending.current = null;
          turns.current?.documentChanged(scopeReady, scope);
        }
      }
      firstMessage.current = false;
      chat.current = conversation;
    }
  }, [conversation, actions, busy, live, scope, scopeReady]);

  useEffect(() => {
    if (live) turns.current?.permissionsChanged(permissionRevision);
    const id = last?.approval?.id;
    if (live && pending.current && id && !approvalAnswered) turns.current?.cardShown(id);
  }, [last?.approval?.id, live, approvalAnswered, permissionRevision]);

  useLayoutEffect(() => {
    if (channel && issue && call.current) actions.end();
  }, [channel, issue, actions]);

  useLayoutEffect(() => {
    if (!channel) return;
    channel.show = () => {
      if (reveal) setExpanded(true);
      else slot?.firstElementChild?.scrollIntoView({ block: "nearest" });
    };
    if (!reveal) setExpanded(false);
    return () => { delete channel.show; };
  }, [channel, slot, reveal]);

  // Keep the physical page and layout on the same timeline as speech,
  // including a newly mounted reference pane that has not scrolled yet.
  useLayoutEffect(() => {
    if (!readers) return;
    const observer = new ResizeObserver(() => turns.current?.pageChanged());
    readers.observer = observer;
    for (const { viewerRef } of readers.mounted.values()) {
      if (viewerRef.current) observer.observe(viewerRef.current);
    }
    return () => { observer.disconnect(); delete readers.observer; };
  }, [readers]);
  useLayoutEffect(() => {
    if (live) turns.current?.pageChanged();
  }, [context, live]);

  useLayoutEffect(() => {
    if (document.hidden) { actions.end(); return; }
    const hide = () => { if (document.hidden) actions.end(); };
    const key = (e) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      e.stopPropagation();
      actions.end();
    };
    document.addEventListener("visibilitychange", hide);
    const scroll = () => turns.current?.pageChanged?.();
    if (live) document.addEventListener("scroll", scroll, true);
    window.addEventListener("pagehide", actions.end);
    // Let a dock drag, layout menu or confirmation consume Escape first.
    document.addEventListener("keydown", key);
    if (explained === engine) start();
    return () => {
      release();
      document.removeEventListener("visibilitychange", hide);
      document.removeEventListener("scroll", scroll, true);
      window.removeEventListener("pagehide", actions.end);
      document.removeEventListener("keydown", key);
    };
  }, []);

  // Computer agents accept a message before their answer arrives by poll.
  useEffect(() => {
    if (!turnId || busy || !pending.current) return;
    actions.answer(!failed && last?.turnId === turnId && last.role === "ai" && !last.error && !last.partial ? last.text : null);
  }, [actions, busy, turnId, last, failed]);

  function toggleMute() {
    call.current.enable(muted);
    turns.current.mute(!muted);
    setMuted(!muted);
    if (!muted) setCaption("");
  }

  function hangUp() {
    release((final) => onReceipt(t("GPT-Live · Estimated voice cost {cost}", { cost: fmtCost(final.cost) })));
    onEnd();
  }
  const close = <Control label={t("End voice mode")} className="chatVoiceEnd" onClick={hangUp}><XIcon size={16} /></Control>;
  // Only move the controls. The connection, audio, timers and pending
  // tasks are always owned by this component above the workspace layout.
  function place(children) {
    if (!channel) return children;
    if (!reveal) return createPortal(children, slot);
    return createPortal(
      <section className="chatComposer chatVoicePanel" aria-label={engine}>
        <div className="chatVoicePanelHeader">
          <button className="uiBtn sm" type="button" onClick={reveal}>{t("Open chat")}</button>
          {phase !== "intro" && <Control label={t("Collapse voice controls")} onClick={() => setExpanded(false)}>
            <ChevronDownIcon size={16} />
          </Control>}
        </div>
        {children}
      </section>, document.body);
  }
  if (phase === "intro") {
    return place(
      <div className="chatVoiceIntro">
        <div className="chatComposerBar">
          <VoiceOrb still />
          <strong>{engine}</strong>
          <span className="chatComposerSpacer" />
          {permissionChip}
          {close}
        </div>
        {error && <div role="alert">{error.message}
          {error.detail && <details className="chatErrorDetails"><summary>{t("Details")}</summary><pre>{error.detail}</pre></details>}
        </div>}
        {live && <VoiceActivity rows={activity} />}
        <div>{issue || (live
          ? t("GPT-Live receives audio, requested passages, tool status and short answers. The mic stays on while chat works. Captions are temporary.")
          : t("OpenAI Realtime receives live audio and chat answers for playback. API charges apply."))}</div>
        {!issue && live && <div>{t("Personal OpenAI API · {active}/min active, {standby}/min on standby. The first {seconds} seconds are prepaid. Muting doesn’t stop billing.", {
          active: fmtPrice(LIVE_RATES.active), standby: fmtPrice(LIVE_RATES.standby), seconds: LIVE_INITIAL_SECONDS,
        })}</div>}
        {!issue && live && <div>{t("Try “show window numbers”, “next page on the right” or “compare both papers”. The call continues when you switch papers or close Chat.")}</div>}
        {!issue && <div>{live && !chatAvailable ? t("Choose a chat model for document questions and edits.")
          : live ? t("GPT-Live shares recent excerpts with Gamma Chat. Document requests can be sent and saved there automatically. Chat calls, including task clarification, are billed separately.")
          : t("Voice mode can share requested passages with OpenAI. Document questions and edits use your chat model and its tool permissions.")}</div>}
        <div className="chatVoiceActions">
          {openSettings ? (
            <button type="button" className="uiBtn sm" onClick={() => { actions.end(); openSettings("ai"); }}>{t("Open settings")}</button>
          ) : null}
          {!issue && <button type="button" className="uiBtn primary sm" onMouseDown={keepSelection} onClick={start}>
            {error ? t("Try again") : t("Start listening")}
          </button>}
        </div>
      </div>
    );
  }

  const speaking = live ? playing : phase === "speaking";
  const waiting = phase === "chat";
  const connecting = phase === "connecting";
  const approving = live && captions.working && last?.approval && !approvalAnswered;
  const label = connecting ? t("Connecting…") : muted ? t("Microphone muted") : speaking ? t("Speaking…")
    : waiting || phase === "thinking" ? t("Thinking…") : usage?.standby ? t("Standby · speak to wake") : t("Listening…");
  const mic = <Control label={muted ? t("Unmute microphone") : t("Mute microphone")} className={muted ? "danger" : "chatMicBtn"}
    onClick={toggleMute}>{muted ? <MicOffIcon /> : <MicIcon />}</Control>;
  const interrupt = <Control label={t("Stop reading aloud")} className="chatMicBtn"
    onClick={() => turns.current?.interrupt()}><StopIcon size={16} /></Control>;
  if (live && reveal && !expanded) {
    const notice = error ? t("The voice session failed. Try again.")
      : captions.permissionPrompt ? t("Waiting for confirmation")
      : approving ? t("Waiting for your approval")
      : latestActivity(activity)?.failed ? t("Voice activity") + " · " + t("Failed")
      : captions.working && !muted && !speaking ? t("Working in chat…") : label;
    return createPortal(
      <div className={"chatComposerBar chatVoice chatVoiceFloat" + (muted ? " muted" : "")} role="group" aria-label={engine}>
        <button type="button" className="chatVoiceReturn" onClick={reveal} title={t("Open chat")}
          aria-label={t("Open chat")} aria-description={captions.permissionPrompt || notice}>
          <VoiceOrb level={actions.level} still={!!error || connecting || muted} floating />
          <span className="chatVoiceText">
            <strong>{engine}{usage && !error && <span className="chatVoicePrice"> {estimatedCost(usage.cost)}</span>}</strong>
            <span role="status" title={locationLabel}>{notice}{locationLabel && " · " + locationLabel}</span>
          </span>
        </button>
        <Control label={t("Expand voice controls")} onClick={() => setExpanded(true)}><ChevronUpIcon size={16} /></Control>
        {!error && speaking && interrupt}
        {!error && !connecting && mic}
        {close}
      </div>, document.body);
  }
  if (live && !connecting) return place(
    <div className="chatVoiceLive">
      <div className={"chatComposerBar chatVoice" + (muted ? " muted" : "")} data-speaking={speaking || undefined}>
        <VoiceOrb level={actions.level} still={muted} />
        <div className="chatVoiceText"><strong>{engine}</strong><div role="status">{label}</div></div>
        {permissionChip}
        {speaking && interrupt}
        {mic}
        {close}
      </div>
      {usage && <LiveUsage usage={usage} />}
      {locationLabel && <div className="chatVoiceTarget" title={locationLabel}>{locationLabel}</div>}
      {captions.background?.map((source, index) => <div className="chatVoiceTarget" key={index} title={source.title}>
        {source.waiting ? t("Waiting for your approval") : t("Working in chat…")}{source.title && " · " + source.title}
      </div>)}
      <div className="chatVoiceCaptions">
        {captions.input && <><b>{t("You")}</b><span>{captions.input.slice(-140)}</span></>}
        {captions.output && <><b>{engine}</b><span>{captions.output.slice(-140)}</span></>}
      </div>
      {captions.reader && <div className="chatVoiceTask" role="status">{t("Reader")} · {captions.reader}</div>}
      {captions.working && <div className="chatVoiceTask">
        <span role="status">{captions.permissionPrompt ? t("Waiting for confirmation")
          : approving ? t("Say “approve once”, “deny” or “allow in this chat”.") : t("Working in chat…")}</span>
        {stop && <button type="button" className="uiBtn sm" onClick={stop.onClick}>{stop.label}</button>}
      </div>}
      {captions.permissionPrompt && <div className="chatVoicePlan" role="status">{captions.permissionPrompt}</div>}
      <VoiceActivity rows={activity} />
    </div>
  );
  return place(
    <div className={"chatComposerBar chatVoice " + phase + (muted ? " muted" : "")}>
      <VoiceOrb level={actions.level} still={muted || waiting || connecting} />
      <div className="chatVoiceText">
        <strong role="status">{label}</strong>
        <div>{speaking ? t("Tap to interrupt") : caption || (onPdf ? t("Try “next page” or “highlight this”") : t("Ask a question"))}</div>
      </div>
      {permissionChip}
      {waiting ? stop && <Control label={stop.label} className="chatStopBtn" onClick={stop.onClick}><StopIcon size={16} /></Control>
        : speaking ? interrupt : !connecting && mic}
      {close}
    </div>
  );
}
