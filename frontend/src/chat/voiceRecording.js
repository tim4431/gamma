import { extensionFor, transcriptionLanguage } from "../recording/recording.js";
import { t } from "../shared/i18n/i18n.js";
import { API, apiJson } from "../shared/lib/utils.js";

// Only the dictation mic uploads a recording. Voice mode uses WebRTC.
export async function transcribeSpeech(blob, { dictationLang, dictationModel, chatModel }, signal) {
  if (blob.size > 24 * 1024 * 1024) throw new Error(t("Recording too large to transcribe (max 25 MB)."));
  const form = new FormData();
  form.append("file", blob, `dictation${extensionFor(blob.type)}`);
  if (dictationModel) form.append("model", dictationModel);
  const language = transcriptionLanguage(dictationLang);
  if (language) form.append("language", language);
  if (chatModel) form.append("model_hint", chatModel);
  const data = await apiJson(`${API}/ai/transcribe`, { method: "POST", body: form, signal });
  return (data.text || "").trim();
}
