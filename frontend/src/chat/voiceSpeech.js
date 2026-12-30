import { t } from "../shared/i18n/i18n.js";
import { codeFences } from "../shared/lib/mdCode.js";
import { chipSegments } from "./chipText.js";

export const speechRecognizer = () => window.SpeechRecognition || window.webkitSpeechRecognition;

// One recognizer per utterance. Only a final result leaves this function.
// Browsers can deliver both end and error, or one last result after abort.
export function recognizePhrase({ signal, language, onStart, onCaption }) {
  return new Promise((resolve, reject) => {
    const Recognition = speechRecognizer();
    const mic = new Recognition();
    mic.lang = language;
    mic.continuous = false;
    mic.interimResults = true;
    const abort = () => finish("");
    function finish(text, error) {
      signal.removeEventListener("abort", abort);
      mic.onstart = mic.onresult = mic.onerror = mic.onend = null;
      try { mic.abort(); } catch { /* already stopped */ }
      if (error) reject(error);
      else resolve(text);
    }
    signal.addEventListener("abort", abort, { once: true });
    mic.onstart = onStart;
    mic.onresult = ({ results }) => {
      const parts = Array.from(results);
      const text = parts.map((r) => r[0].transcript).join("").trim();
      if (parts.every((r) => r.isFinal)) finish(text);
      else onCaption(text);
    };
    mic.onend = abort;
    mic.onerror = ({ error }) => {
      if (error === "no-speech") return abort();
      const denied = error === "not-allowed";
      const message = denied ? t("Microphone access was denied.")
        : error === "audio-capture" ? t("No microphone was found.")
        : t("Speech recognition failed in this browser ({error}).", { error });
      finish("", Object.assign(new Error(message), { canRetry: !denied && error !== "audio-capture" }));
    };
    try { mic.start(); } catch (error) { finish("", error); }
  });
}

// Speak only the prose of the completed reply. Short utterances also let
// speech engines that cut off long paragraphs finish the whole answer.
export function speakReply(text, language, signal) {
  const synth = window.speechSynthesis;
  if (!synth || !window.SpeechSynthesisUtterance) return Promise.resolve();
  let source = "", start = 0;
  for (const fence of codeFences(text)) {
    source += text.slice(start, fence.from) + " ";
    start = fence.end;
  }
  const prose = chipSegments(source + text.slice(start))
    .map((s) => s.text || " ").join("").trim();
  const chunks = prose.match(/.{1,160}(?:[。！？.!?]\s*|\s+|$)|.{1,160}/gu) || [];
  return new Promise((resolve) => {
    let index = 0;
    function done() {
      signal.removeEventListener("abort", cancel);
      resolve();
    }
    function cancel() {
      synth.cancel();
      done();
    }
    function next() {
      if (signal.aborted || index === chunks.length) return done();
      try {
        const line = new SpeechSynthesisUtterance(chunks[index++]);
        line.lang = language;
        line.onend = next;
        line.onerror = done;
        synth.speak(line);
      } catch {
        // A blocked speech engine leaves the answer in the transcript.
        done();
      }
    }
    signal.addEventListener("abort", cancel, { once: true });
    next();
  });
}
