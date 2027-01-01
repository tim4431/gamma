import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "../shared/i18n/i18n.js";
import { useStableActions } from "../shared/lib/stableActions.js";
import { MicIcon, MicOffIcon, StopIcon, XIcon } from "../shared/ui/Icons";
import { keepSelection } from "../shared/ui/press.js";
import { canCall, openVoice } from "./realtimeVoice.js";
import { liveVoice } from "./liveVoice.js";
import { askVoiceAgent } from "./voiceCommands.js";
import { voiceTurns } from "./voiceTurns.js";
import { runVoiceTool, voiceTools } from "./voiceTools.js";
import { activityRow, latestActivity, VoiceActivity } from "./VoiceActivity.jsx";
import VoiceOrb from "./VoiceOrb.jsx";
import "./voice.css";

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

export default function VoiceMode({ settings, available, supportsLive, openSettings, setLiveCall, reveal, onPdf, onAsk, onSteer, onSave,
  needsChat, context, computer, chatAvailable, onEnd, conversation, stop, busy, last, failed, onVoiceApproval, approvalAnswered,
  permissionChip, permissionRevision, scope, scopeReady }) {
  const live = settings.voiceEngine === "live";
  const engine = live ? "GPT-Live" : "Realtime API";
  const issue = !available ? t("Connect a personal OpenAI API key in Settings → Models to use voice mode.")
    : live && !supportsLive ? t("Update your Gamma server or choose Realtime API in Settings → AI → Models.")
    : !canCall() ? t("Voice mode needs WebRTC and microphone access over HTTPS or localhost.") : "";
  const [phase, setPhase] = useState("intro");
  const [caption, setCaption] = useState("");
  const [error, setError] = useState(null);
  const [activity, setActivity] = useState([]);
  const [muted, setMuted] = useState(false);
  const [captions, setCaptions] = useState({});
  const [playing, setPlaying] = useState(false);
  const [turnId, setTurnId] = useState("");
  const call = useRef(null);
  const turns = useRef(null);
  const timer = useRef(null);
  const chat = useRef(conversation);
  const location = useRef({ scope, scopeReady });
  const firstMessage = useRef(false);
  const pending = useRef(null);

  function release() {
    clearTimeout(timer.current);
    pending.current?.controller.abort();
    turns.current?.dispose();
    call.current?.close();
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
    update: (state) => { setCaptions(state); setPhase("listening"); },
    activity(event) {
      const row = activityRow(event);
      setActivity((prev) => [row, ...prev]);
    },
    pdf: (command) => pdfFeedback(onPdf?.(command)),
    currentPage: () => onPdf?.({ type: "status" })?.page,
    needsChat: (text) => needsChat || askVoiceAgent(text, context()),
    tools: () => voiceTools(context()),
    context: () => context(live ? (card) => turns.current?.readerApproval(card) : null),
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
    async ask(text, page, dialogue) {
      const request = { page, live, controller: new AbortController(), confirming: live && computer };
      pending.current = request;
      if (live && !computer) {
        request.dialogue = dialogue;
        request.progress = (event, steering) => {
          if (pending.current === request) turns.current?.progress(event, steering);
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
      if (pending.current !== request) return;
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
    setCaptions({});
    setPhase("connecting");
    turns.current = live ? liveVoice(actions) : voiceTurns(actions);
    call.current = openVoice(settings, actions);
  }

  useLayoutEffect(() => {
    const previous = location.current;
    location.current = { scope, scopeReady };
    if (busy && !pending.current) return actions.end();
    if (live && (previous.scope !== scope || !previous.scopeReady)) {
      chat.current = conversation;
      firstMessage.current = false;
      if (previous.scope !== scope) {
        setActivity([]);
        turns.current?.documentChanged(scopeReady);
      } else if (scopeReady) turns.current?.documentReady();
      return;
    }
    if (chat.current !== conversation) {
      if (chat.current || !firstMessage.current) actions.end();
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
    if (live) setLiveCall({ end: actions.end });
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
      if (live) setLiveCall(null);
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

  const close = <Control label={t("End voice mode")} className="chatVoiceEnd" onClick={actions.end}><XIcon size={16} /></Control>;
  if (phase === "intro" && !(reveal && error)) {
    return (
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
          ? t("GPT-Live receives audio, requested passages, tool status and short answers. The mic stays on while chat works. OpenAI bills by time, even when muted.")
          : t("OpenAI Realtime receives live audio and chat answers for playback. API charges apply."))}</div>
        {!issue && live && <div>{t("Try “next page”, “enable translation” or “open the paper …”. Say “approve once” or “deny” for a pending action.")}</div>}
        {!issue && <div>{live && !chatAvailable ? t("Choose a chat model for document questions and edits.")
          : live ? t("GPT-Live and Gamma Chat share recent conversation excerpts. Document requests can go to chat automatically. Your chat model may make an extra call to clarify the task.")
          : t("Voice mode can share requested passages with OpenAI. Document questions and edits use your chat model and its tool permissions.")}</div>}
        <div className="chatVoiceActions">
          {(issue || error || live) && openSettings ? (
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
    : waiting || phase === "thinking" ? t("Thinking…") : t("Listening…");
  const mic = <Control label={muted ? t("Unmute microphone") : t("Mute microphone")} className={muted ? "danger" : "chatMicBtn"}
    onClick={toggleMute}>{muted ? <MicOffIcon /> : <MicIcon />}</Control>;
  const interrupt = <Control label={t("Stop reading aloud")} className="chatMicBtn"
    onClick={() => turns.current?.interrupt()}><StopIcon size={16} /></Control>;
  if (live && reveal) {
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
            <strong>{engine}</strong>
            <span role="status">{notice}</span>
          </span>
        </button>
        {!error && speaking && interrupt}
        {!error && !connecting && mic}
        {close}
      </div>, document.body);
  }
  if (live && !connecting) return (
    <div className="chatVoiceLive">
      <div className={"chatComposerBar chatVoice" + (muted ? " muted" : "")} data-speaking={speaking || undefined}>
        <VoiceOrb level={actions.level} still={muted} />
        <div className="chatVoiceText"><strong>{engine}</strong><div role="status">{label}</div></div>
        {permissionChip}
        {speaking && interrupt}
        {mic}
        {close}
      </div>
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
  return (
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
