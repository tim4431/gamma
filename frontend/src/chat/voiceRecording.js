import { canRecord, createRecorder, gestureContext } from "../recording/recorder.js";
import { extensionFor } from "../recording/recording.js";
import { getLocale, t } from "../shared/i18n/i18n.js";
import { API, apiJson } from "../shared/lib/utils.js";

// Dictation and voice conversations use the same connection and language.
export async function transcribeSpeech(blob, { dictationLang, dictationModel, chatModel }, signal) {
  if (blob.size > 24 * 1024 * 1024) throw new Error(t("Recording too large to transcribe (max 25 MB)."));
  const form = new FormData();
  form.append("file", blob, `dictation${extensionFor(blob.type)}`);
  if (dictationModel) form.append("model", dictationModel);
  const language = dictationLang === "auto" ? "" : dictationLang || getLocale();
  if (language) form.append("language", language);
  if (chatModel) form.append("model_hint", chatModel);
  const data = await apiJson(`${API}/ai/transcribe`, { method: "POST", body: form, signal });
  return (data.text || "").trim();
}

// One turn on browsers without speech recognition. Release the microphone
// before uploading. Never send silence, an isolated click or a timed-out turn.
export async function recordPhrase({ signal, onStart, onTranscribing, settings }) {
  if (signal.aborted) return "";
  if (!canRecord()) throw new Error(t("This browser cannot record audio."));
  const context = gestureContext();
  if (!context) throw new Error(t("This browser cannot record audio."));
  let stream, recorder, blob, timeout, complete, finish;
  const ended = new Promise((resolve) => { finish = resolve; });
  const discard = () => {
    // The browser may still be asking for permission.
    if (!stream) context.close().catch(() => {});
    finish(false);
  };
  signal.addEventListener("abort", discard);
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (signal.aborted) return "";
    let last = 0, peaks = 0;
    recorder = createRecorder(stream, {
      context, segmentMs: 0,
      onSegment: (segment) => { blob = segment.blob; },
      onState: (state) => { if (state === "stopped") discard(); },
      onLevel(level) {
        // The meter ticks every 80 ms. Allow short gaps between syllables.
        const now = Date.now();
        if (level > 0.055) {
          if (peaks < 3 && now - last > 400) peaks = 0;
          last = now;
          if (++peaks === 3) {
            clearTimeout(timeout);
            timeout = setTimeout(discard, 30_000);
          }
        } else if (peaks >= 3 && now - last >= 900) finish(true);
      },
    });
    timeout = setTimeout(discard, 12_000);
    recorder.start();
    if (!recorder.analyser) throw new Error(t("This browser cannot record audio."));
    onStart();
    complete = await ended;
    if (recorder.state === "stopped") throw new Error(t("This browser cannot record audio."));
  } catch (error) {
    if (signal.aborted) return "";
    if (error.name === "NotAllowedError") throw new Error(t("Microphone access was denied."));
    if (error.name === "NotFoundError") throw new Error(t("No microphone was found."));
    throw new Error(t("The microphone could not be opened: {err}", { err: error.message }));
  } finally {
    signal.removeEventListener("abort", discard);
    clearTimeout(timeout);
    if (recorder) await recorder.stop();
    else {
      stream?.getTracks().forEach((track) => track.stop());
      context.close().catch(() => {});
    }
  }
  if (!complete || signal.aborted) return "";
  if (!blob?.size) throw new Error(t("This browser cannot record audio."));
  onTranscribing();
  return transcribeSpeech(blob, settings, signal);
}
