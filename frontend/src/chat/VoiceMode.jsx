import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { t } from "../shared/i18n/i18n.js";
import { useStableActions } from "../shared/lib/stableActions.js";
import { MicIcon, MicOffIcon, StopIcon, XIcon } from "../shared/ui/Icons";
import { keepSelection } from "../shared/ui/press.js";
import { canCall, openRealtime } from "./realtimeVoice.js";
import { askVoiceAgent } from "./voiceCommands.js";
import { voiceTurns } from "./voiceTurns.js";
import { runVoiceTool, voiceTools } from "./voiceTools.js";
import VoiceOrb from "./VoiceOrb.jsx";
import "./voice.css";

// An explicit first tap for the paid audio destination, once per tab.
let explained = false;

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

export default function VoiceMode({ settings, available, openSettings, onPdf, onAsk, onSave, needsChat, context,
  onEnd, conversation, stop, busy, last, failed }) {
  const [phase, setPhase] = useState("intro");
  const [caption, setCaption] = useState("");
  const [error, setError] = useState("");
  const [muted, setMuted] = useState(false);
  const call = useRef(null);
  const turns = useRef(null);
  const timer = useRef(null);
  const chat = useRef(conversation);
  const firstMessage = useRef(false);
  const pending = useRef(null);

  function release() {
    clearTimeout(timer.current);
    turns.current?.dispose();
    call.current?.close();
    call.current = turns.current = pending.current = null;
  }

  const actions = useStableActions({
    end() { release(); onEnd(); },
    fail(message = t("Realtime couldn't complete this turn. Try again.")) {
      release();
      setError(message);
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
    pdf: (command) => pdfFeedback(onPdf?.(command)),
    currentPage: () => onPdf?.({ type: "status" })?.page,
    needsChat: (text) => needsChat || askVoiceAgent(text, context()),
    tools: () => voiceTools(context()),
    invoke: (item, signal) => runVoiceTool(context(), item, signal),
    save(question, answer) {
      firstMessage.current = !conversation;
      onSave(question, answer);
    },
    async ask(text, page) {
      // An agent owns its turn until the answer is complete. In particular
      // a second utterance cannot be queued behind an outstanding tool call.
      const request = { previous: last?.id };
      pending.current = request;
      firstMessage.current = !conversation;
      call.current.enable(false);
      let sent;
      try { sent = await onAsk(text, page); } catch {
        if (pending.current === request) actions.fail();
        return;
      }
      if (pending.current !== request) return;
      if (!sent) return actions.end();
      setPhase("answer");
    },
    onEvent(event) {
      if (event.type === "session.created") explained = true;
      turns.current?.event(event);
    },
    onError(message) { actions.fail(message); },
    level: () => call.current?.level() || 0,
  });

  function start() {
    if (call.current || !available || !canCall()) return;
    setMuted(false);
    setError("");
    setCaption("");
    setPhase("connecting");
    turns.current = voiceTurns(actions);
    call.current = openRealtime(settings, actions);
  }

  useLayoutEffect(() => {
    if (busy && !pending.current) return actions.end();
    if (chat.current !== conversation) {
      if (chat.current || !firstMessage.current) actions.end();
      firstMessage.current = false;
      chat.current = conversation;
    }
  }, [conversation, actions, busy]);

  useLayoutEffect(() => {
    const hide = () => { if (document.hidden) actions.end(); };
    const key = (e) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      e.stopPropagation();
      actions.end();
    };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", actions.end);
    window.addEventListener("keydown", key, true);
    if (explained) start();
    return () => {
      release();
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", actions.end);
      window.removeEventListener("keydown", key, true);
    };
  }, []);

  // Computer agents accept a message before their answer arrives by poll.
  useEffect(() => {
    if (phase !== "answer" || busy || !pending.current) return;
    const { previous } = pending.current;
    pending.current = null;
    if (failed || last?.id === previous || last?.role !== "ai" || last.error || last.partial) return actions.end();
    call.current.enable(!muted);
    turns.current.read(last.text);
  }, [actions, busy, phase, last, failed, muted]);

  function toggleMute() {
    call.current.enable(muted);
    turns.current.mute(!muted);
    setMuted(!muted);
    if (!muted) setCaption("");
  }

  const close = <Control label={t("End voice mode")} className="chatVoiceEnd" onClick={actions.end}><XIcon size={16} /></Control>;
  if (phase === "intro") {
    const issue = !available ? t("Connect a personal OpenAI API key in Settings → Models to use voice mode.")
      : !canCall() ? t("Voice mode needs WebRTC and microphone access over HTTPS or localhost.") : "";
    return (
      <div className="chatVoiceIntro">
        <div className="chatComposerBar">
          <VoiceOrb still />
          <strong>{t("Voice mode")}</strong>
          <span className="chatComposerSpacer" />
          {close}
        </div>
        {error ? <div role="alert">{error}</div> : null}
        <div>{issue || t("OpenAI Realtime receives live audio and chat answers for playback. API charges apply.")}</div>
        {!issue && <div>{t("Voice mode can share requested passages with OpenAI. Document questions and edits use your chat model and its tool permissions.")}</div>}
        <div className="chatVoiceActions">
          {!available && openSettings ? (
            <button type="button" className="uiBtn sm" onClick={() => { actions.end(); openSettings("ai"); }}>{t("Open settings")}</button>
          ) : null}
          {!issue && <button type="button" className="uiBtn primary sm" onMouseDown={keepSelection} onClick={start}>
            {error ? t("Try again") : t("Start listening")}
          </button>}
        </div>
      </div>
    );
  }

  const speaking = phase === "speaking";
  const waiting = phase === "chat" || phase === "answer";
  const connecting = phase === "connecting";
  const label = connecting ? t("Connecting…") : speaking ? t("Speaking…")
    : waiting || phase === "thinking" ? t("Thinking…") : muted ? t("Microphone muted") : t("Listening…");
  return (
    <div className={"chatComposerBar chatVoice " + phase + (muted ? " muted" : "")}>
      <VoiceOrb level={actions.level} still={muted || waiting || connecting} />
      <div className="chatVoiceText">
        <strong role="status">{label}</strong>
        <div>{speaking ? t("Tap to interrupt") : caption || (onPdf ? t("Try “next page” or “highlight this”") : t("Ask a question"))}</div>
      </div>
      {waiting ? stop && <Control label={stop.label} className="chatStopBtn" onClick={stop.onClick}><StopIcon size={16} /></Control>
        : speaking ? <Control label={t("Stop reading aloud")} className="chatMicBtn"
            onClick={() => turns.current?.interrupt()}><StopIcon size={16} /></Control>
        : !connecting && <Control label={muted ? t("Unmute microphone") : t("Mute microphone")} className={muted ? "danger" : "chatMicBtn"}
            onClick={toggleMute}>
            {muted ? <MicOffIcon /> : <MicIcon />}
          </Control>}
      {close}
    </div>
  );
}
