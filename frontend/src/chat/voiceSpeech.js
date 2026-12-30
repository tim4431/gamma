import { t } from "../shared/i18n/i18n.js";
import { blockSpans } from "../editor/mdScan.js";
import { plainSnippet } from "../search/snippets.js";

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

// Count Latin words rather than letters so a term like "transformer"
// doesn't outweigh the Chinese around it. Keep the user's regional voice
// and their choice for ambiguous text (numbers, other Latin languages).
function sentenceLanguage(text, fallback) {
  const base = fallback.split("-")[0].toLowerCase();
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) return base === "ja" ? fallback : "ja-JP";
  if (/\p{Script=Hangul}/u.test(text)) return base === "ko" ? fallback : "ko-KR";
  const han = text.match(/\p{Script=Han}/gu)?.length || 0;
  const words = text.match(/\p{Script=Latin}+/gu)?.length || 0;
  if (han && (han >= words || /[，。！？]/u.test(text))) return base === "zh" ? fallback : "zh-CN";
  if (words && ["zh", "ja", "ko", "hi", "ru", "ar"].includes(base)
    && !/[\p{Script=Cyrillic}\p{Script=Devanagari}\p{Script=Arabic}]/u.test(text)) return "en-US";
  return fallback;
}

// Strip fences and formulas before splitting lines so a multiline formula
// never becomes speech. Keep the label of a Markdown link, as the chat does.
export function replyUtterances(text, fallback) {
  let source = "", start = 0;
  for (const span of blockSpans(text).sort((a, b) => a.from - b.from)) {
    source += text.slice(start, span.from) + " ";
    start = Math.max(start, span.to);
  }
  const chunks = [];
  const segmenter = Intl.Segmenter && new Intl.Segmenter(undefined, { granularity: "sentence" });
  for (const row of (source + text.slice(start)).split("\n")) {
    const prose = plainSnippet(row, { mathApart: true }).trim();
    if (!prose) continue;
    const sentences = segmenter ? Array.from(segmenter.segment(prose), (s) => s.segment)
      : prose.split(/(?<=[。！？!?])\s*|(?<=\.)\s+/u);
    for (const sentence of sentences) {
      if (!/[\p{L}\p{N}]/u.test(sentence)) continue;
      const lang = sentenceLanguage(sentence, fallback);
      // Some engines cut off long utterances. Keep a sentence's language
      // even when its last few words are a number or an acronym.
      for (const part of sentence.match(/.{1,160}(?:\s+|(?<=[，、；：])|$)|.{1,160}/gu)) {
        chunks.push({ text: part.trim(), lang });
      }
    }
  }
  return chunks;
}

export function speakReply(text, language, signal) {
  const synth = window.speechSynthesis;
  if (!synth || !window.SpeechSynthesisUtterance) return Promise.resolve();
  const chunks = replyUtterances(text, language);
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
        const chunk = chunks[index++];
        const line = new SpeechSynthesisUtterance(chunk.text);
        line.lang = chunk.lang;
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
