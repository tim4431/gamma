// GPT-Live 1.2 audio, USD per minute. Video is not enabled by Gamma.
// https://developers.openai.com/api/docs/guides/voice-latency-cost
export const LIVE_RATES = { active: 0.05, standby: 0.02 };
export const LIVE_INITIAL_SECONDS = 15; // credited against duration, never added on top

const seconds = (n) => Number.isSafeInteger(n) && n >= 0;

// The data channel reports cumulative totals, sometimes without a split.
// Use the monotonic clock between reports. Mute, captions and Chat activity
// are not evidence that the provider paused or resumed inference.
export function liveUsage(voice, start = performance.now()) {
  const provider = voice?.provider_name || "";
  let standby = !!voice?.idle_timeout_s;
  let since = start, pausedMs = 0, reported = 0, split;
  const pausedAt = (now) => pausedMs + (standby ? now - since : 0);

  function sample(now = performance.now(), final = false) {
    const elapsed = Math.max(0, Math.floor((now - start) / 1000));
    const total = final ? reported : Math.max(LIVE_INITIAL_SECONDS, elapsed, reported);
    // While the initial credit is being used, paused seconds may grow
    // even when the billable total stays fixed at 15.
    const paused = Math.min(total, split
      ? split.paused + Math.floor((pausedAt(now) - split.at) / 1000)
      : Math.floor(pausedAt(now) / 1000));
    const active = total - paused;
    const cost = (active * LIVE_RATES.active + paused * LIVE_RATES.standby) / 60;
    return { provider, standby, elapsed, active, paused, cost };
  }

  function event(e, now = performance.now()) {
    if (e.type === "session.paused" || e.type === "session.resumed") {
      pausedMs = pausedAt(now);
      since = now;
      standby = e.type === "session.paused";
    } else if (e.type === "session.usage.updated" || e.type === "session.closed") {
      const { seconds: total, active_seconds: active, paused_seconds: paused } = e.usage || {};
      if (!seconds(total) || total < reported) return;
      if (active != null || paused != null) {
        if ((active != null && (!seconds(active) || active > total))
          || (paused != null && (!seconds(paused) || paused > total))
          || (active != null && paused != null && active + paused !== total)) return;
        const value = paused ?? total - active;
        if (split && value < split.paused) return;
        if (e.type === "session.closed" || total !== reported || value !== split?.paused) {
          split = { paused: value, at: pausedAt(now) };
        }
      }
      reported = total;
    } else return;
    return sample(now, e.type === "session.closed");
  }
  return { sample, event };
}
