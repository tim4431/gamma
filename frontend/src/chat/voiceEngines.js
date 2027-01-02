// The browser chooses the engine before any microphone access or billing.
// Never silently substitute another engine when the selected one is missing.
export const VOICE_ENGINES = { live: "GPT-Live", realtime: "Realtime API" };
export const DEFAULT_VOICE_ENGINE = "live";

export function voiceEngines(info) {
  if (Array.isArray(info?.voice_engines)) return info.voice_engines.filter((name) => Object.hasOwn(VOICE_ENGINES, name));
  // Servers predating Live only reported this flag, and ignored voice_engine.
  return info?.realtime ? ["realtime"] : [];
}
