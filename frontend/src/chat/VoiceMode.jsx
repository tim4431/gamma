import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { gestureContext } from "../recording/recorder.js";
import { transcriptionLanguage } from "../recording/recording.js";
import { t } from "../shared/i18n/i18n.js";
import { useStableActions } from "../shared/lib/stableActions.js";
import { MicIcon, MicOffIcon, StopIcon, XIcon } from "../shared/ui/Icons";
import { keepSelection } from "../shared/ui/press.js";
import { parseVoiceCommand } from "./voiceCommands.js";
import { recordPhrase } from "./voiceRecording.js";
import { recognizePhrase, speakReply, speechRecognizer } from "./voiceSpeech.js";
import "./voice.css";

// Explain each audio destination before using it, once per tab. Never
// silently switch from the browser's recognizer to paid transcription.
const explained = new Set();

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

// The lifetime of the voice controls owns both the mic and playback. A
// sent chat message belongs to the usual session and survives closing them.
export default function VoiceMode({ settings, canTranscribe, onPdf, onAsk, onEnd, conversation, stop, busy, last, failed }) {
  // Browser speech needs one language up front. A transcriber can listen
  // without a language hint, including when the speaker switches languages.
  const requested = transcriptionLanguage(settings.dictationLang);
  const [browser, setBrowser] = useState(() => !!speechRecognizer() && (!!requested || !canTranscribe));
  const [phase, setPhase] = useState("intro");
  const [caption, setCaption] = useState("");
  const [error, setError] = useState("");
  const active = useRef(null);
  const audio = useRef(null);
  const restart = useRef(null);
  const feedback = useRef(null);
  const previous = useRef(null);
  const chat = useRef(conversation);
  const idle = useRef(null);
  const code = requested || navigator.language || "en-US";
  const language = code === "zh" ? "zh-CN" : code === "en" ? "en-US" : code;

  function clearIdle() {
    clearTimeout(idle.current);
    idle.current = null;
  }

  function cancelTurn() {
    clearTimeout(restart.current);
    clearTimeout(feedback.current);
    clearIdle();
    active.current?.abort();
    active.current = null;
  }

  function release() {
    cancelTurn();
    audio.current?.close().catch(() => {});
    audio.current = null;
  }

  function resume(note = "") {
    cancelTurn();
    setCaption(note);
    if (note) feedback.current = setTimeout(() => setCaption(""), 4000);
    setPhase("listening");
    // Leave a little quiet after playback and after the browser drops an
    // idle recognition session. A mute or close cancels this restart too.
    restart.current = setTimeout(actions.listen, 400);
  }

  const actions = useStableActions({
    end() {
      release();
      onEnd();
    },
    async listen() {
      const controller = new AbortController();
      active.current = controller;
      const { signal } = controller;
      const options = {
        signal, language, settings,
        onStart: () => {
          setPhase("listening");
          idle.current ??= setTimeout(actions.end, 60000);
        },
        onCaption: (text) => { clearTimeout(feedback.current); setCaption(text); },
        onTranscribing: () => { clearIdle(); setPhase("transcribing"); },
      };
      try {
        const text = await (browser ? recognizePhrase(options) : recordPhrase({ ...options, context: audio.current }));
        if (signal.aborted) return;
        if (!text) {
          restart.current = setTimeout(actions.listen, 400);
          return;
        }
        clearIdle();
        await actions.respond(text, signal);
      } catch (err) {
        if (signal.aborted) return;
        release();
        setError(err.message);
        if (browser && err.canRetry && canTranscribe) {
          setBrowser(false);
          setPhase("intro");
        } else setPhase("error");
      }
    },
    async respond(text, signal) {
      const command = parseVoiceCommand(text);
      if (command.type === "stop") return actions.end();
      if (command.type !== "ask") return resume(pdfFeedback(onPdf?.(command)));
      clearTimeout(feedback.current);
      setCaption(command.text);
      setPhase("thinking");
      previous.current = { id: last?.id };
      const sent = await onAsk(command.text);
      if (signal.aborted) return;
      if (!sent) return actions.end();
      setPhase("answer");
    },
    async read(text) {
      const { signal } = active.current;
      setPhase("speaking");
      await speakReply(text, language, signal);
      if (!signal.aborted) resume();
    },
  });

  function start() {
    // Only the tap can unlock Web Audio on iOS. Reuse it on timer restarts,
    // but release the actual microphone after every phrase.
    if (!browser) audio.current = gestureContext();
    explained.add(browser);
    setError("");
    setPhase("starting");
    actions.listen();
  }

  useLayoutEffect(() => {
    // A retry or queued turn started from the transcript owns the composer.
    if (busy && !previous.current) return actions.end();
    // A first send gives an empty conversation its id. Any other change
    // of conversation (including New chat) ends this session.
    if (chat.current !== conversation) {
      if (chat.current || !previous.current) actions.end();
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
    if (explained.has(browser)) start();
    return () => {
      release();
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", actions.end);
      window.removeEventListener("keydown", key, true);
    };
  }, []);

  // A computer's turn returns once accepted and continues through polls.
  // Both agents expose their finished answer through the same transcript.
  useEffect(() => {
    if (phase !== "answer" || busy) return;
    const before = previous.current;
    previous.current = null;
    if (!before || !active.current) return;
    if (failed || last?.id === before.id || last?.role !== "ai" || last.error || last.partial) actions.end();
    else actions.read(last.text);
  }, [actions, busy, phase, last, failed]);

  const muted = phase === "muted";
  const speaking = phase === "speaking";
  const waiting = phase === "thinking" || phase === "answer";
  const label = muted ? t("Microphone muted") : speaking ? t("Speaking…")
    : waiting ? t("Thinking…") : phase === "starting" ? t("Starting microphone…")
    : phase === "transcribing" ? t("Transcribing…") : t("Listening…");
  const close = <Control label={t("End voice mode")} className="chatVoiceEnd" onClick={actions.end}><XIcon size={16} /></Control>;
  if (phase === "intro" || phase === "error") return (
    <div className="chatVoiceIntro">
      <div className="chatComposerBar">
        <span className="chatVoiceOrb" aria-hidden="true" />
        <strong>{t("Voice mode")}</strong>
        <span className="chatComposerSpacer" />
        {close}
      </div>
      {error ? <div role="alert">{error}</div> : null}
      {phase === "intro" ? <>
        <div>{browser ? t("Your browser may process speech and replies online.")
          : t("Your speech-to-text provider will transcribe each phrase. Charges may apply.")}</div>
        {browser && !requested ? <div>{t("Browser speech uses one language ({language}). Change it in Settings → Models.", { language })}</div> : null}
        <div>{t("PDF commands run immediately. Other speech is sent to this chat and replies are read aloud.")}</div>
        <div className="chatVoiceActions">
          {!browser && !requested && !error && speechRecognizer() ? (
            <button type="button" className="uiBtn sm" onMouseDown={keepSelection} onClick={() => setBrowser(true)}>
              {t("Use browser speech ({language})", { language })}
            </button>
          ) : null}
          <button type="button" className="uiBtn primary sm" onMouseDown={keepSelection} onClick={start}>{t("Start listening")}</button>
        </div>
      </> : null}
    </div>
  );

  return (
    <div className={"chatComposerBar chatVoice " + phase}>
      <span className="chatVoiceOrb" aria-hidden="true" />
      <div className="chatVoiceText">
        <strong role="status">{label}</strong>
        <div>{speaking ? t("Tap to interrupt") : caption || (onPdf ? t("Try “next page” or “highlight this”") : t("Ask a question"))}</div>
      </div>
      {waiting ? stop && <Control label={stop.label} className="chatStopBtn" onClick={stop.onClick}><StopIcon size={16} /></Control>
        : speaking ? <Control label={t("Stop reading aloud")} className="chatMicBtn" onClick={() => resume()}><StopIcon size={16} /></Control>
        : <Control label={muted ? t("Unmute microphone") : t("Mute microphone")} className={muted ? "danger" : "chatMicBtn"}
            onClick={muted ? start : () => { release(); setCaption(""); setPhase("muted"); }}>
            {muted ? <MicOffIcon /> : <MicIcon />}
          </Control>}
      {close}
    </div>
  );
}
