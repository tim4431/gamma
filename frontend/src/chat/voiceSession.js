import { API, apiJson, jsonInit } from "../shared/lib/utils.js";
import { gestureContext } from "../recording/recorder.js";
import { transcriptionLanguage } from "../recording/recording.js";
import { t } from "../shared/i18n/i18n.js";
import { liveUsage } from "./liveUsage.js";

export const canCall = () => !!(window.RTCPeerConnection && navigator.mediaDevices?.getUserMedia);

function connectionError(error, live) {
  if (error.name === "NotAllowedError") return t("Microphone access was denied.");
  if (error.name === "NotFoundError") return t("No microphone was found.");
  if (error.status === 429) return t("OpenAI has reached its voice usage limit. Check your API balance or try again later.");
  if (error.status === 503 || error.status === 403) return t("Connect a personal OpenAI API key in Settings → Models to use voice mode.");
  return live ? t("Couldn't connect to GPT-Live. Check your connection and your key’s access to GPT-Live.")
    : t("Couldn't connect to OpenAI Realtime. Check your connection and API key.");
}

// Sample the actual sound on each side, without routing the microphone to
// the speakers. Failure to create a meter must not prevent a call.
function meter(context, stream) {
  if (!context) return null;
  try {
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    return () => {
      analyser.getFloatTimeDomainData(samples);
      let power = 0;
      for (const x of samples) power += x * x;
      return Math.min(1, Math.sqrt(power / samples.length) * 7);
    };
  } catch { return null; }
}

// The Live HTTP handshake takes a complete offer. No later ICE candidates
// can be sent via this one-shot exchange.
function gatherIce(peer, signal) {
  if (peer.iceGatheringState === "complete") return;
  return new Promise((resolve) => {
    function check() {
      if (!signal.aborted && peer.iceGatheringState !== "complete") return;
      signal.removeEventListener("abort", check);
      peer.removeEventListener("icegatheringstatechange", check);
      resolve();
    }
    signal.addEventListener("abort", check);
    peer.addEventListener("icegatheringstatechange", check);
    check();
  });
}

// Only the SDP handshake goes through Gamma. Both engines use the same
// audio tracks and ordered event channel, with different lifecycle events.
export function openVoice({ voiceEngine, dictationLang, chatModel }, { onEvent, onError, onSpeaking, onUsage }) {
  const live = voiceEngine === "live";
  const started = live ? "session.started" : "session.created";
  const controller = new AbortController();
  const { signal } = controller;
  const context = gestureContext();
  const speaker = new Audio();
  speaker.autoplay = true;
  let peer, channel, mic, timeout, remote, inputLevel, outputLevel, playback;
  let voice, usageMeter, tick;
  let ready = false, muted = false;
  let speaking = false, lastSound = -Infinity;

  // Live has no end-of-response event. Follow remote audio through short
  // pauses, even with the orb stopped for reduced motion. Transcript events
  // also cover platforms where the Web Audio meter is unavailable.
  function checkPlayback() {
    const now = performance.now();
    if (outputLevel?.() > 0.01) lastSound = now;
    const active = now - lastSound < 800;
    if (!active) speaker.muted = false;
    const audible = active && !speaker.muted;
    if (audible !== speaking) {
      speaking = audible;
      onSpeaking(audible);
    }
  }

  function disconnect() {
    clearTimeout(timeout);
    if (channel) channel.onclose = channel.onerror = channel.onmessage = null;
    channel?.close();
    peer?.close();
  }

  function close(receipt) {
    if (signal.aborted) return;
    controller.abort();
    clearTimeout(timeout);
    clearInterval(playback);
    clearInterval(tick);
    speaker.pause();
    speaker.srcObject = null;
    mic?.getTracks().forEach((track) => track.stop());
    remote?.getTracks().forEach((track) => track.stop());
    context?.close().catch(() => {});
    // Stop capture and playback immediately. Leave only the channel alive
    // for Live's close acknowledgement, bounded if the connection was lost.
    if (live && ready && channel.readyState === "open") {
      timeout = setTimeout(disconnect, 3000);
      channel.onclose = channel.onerror = disconnect;
      channel.onmessage = ({ data }) => {
        try {
          const event = JSON.parse(data);
          if (event.type !== "session.closed") return;
          const final = usageMeter.event(event);
          if (final) receipt?.(final);
        } catch { /* No confirmed usage. */ }
        disconnect();
      };
      try { channel.send(JSON.stringify({ type: "session.close" })); } catch { disconnect(); }
    } else disconnect();
  }

  function fail(message = t("Voice connection lost. Start voice mode again.")) {
    if (signal.aborted) return;
    close();
    onError(message);
  }

  function enable(enabled) {
    muted = !enabled;
    for (const track of mic?.getAudioTracks() || []) track.enabled = ready && !muted;
  }

  function send(event) {
    if (signal.aborted) return;
    try { channel.send(JSON.stringify(event)); } catch { fail(); }
  }

  async function connect() {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    if (signal.aborted) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    mic = stream;
    enable(true);
    timeout = setTimeout(() => fail(t("Voice connection timed out. Try again.")), 22000);
    peer = new RTCPeerConnection();
    peer.onconnectionstatechange = () => {
      if (["disconnected", "failed", "closed"].includes(peer.connectionState)) fail();
    };
    peer.ontrack = ({ streams, track }) => {
      if (signal.aborted) { track.stop(); return; }
      remote = streams[0] || new MediaStream([track]);
      speaker.srcObject = remote;
      speaker.play().catch(() => fail(t("Audio playback was blocked. Allow sound and try again.")));
      outputLevel = meter(context, remote);
    };
    const [track] = mic.getAudioTracks();
    track.onended = () => fail(t("No microphone was found."));
    peer.addTrack(track, mic);
    inputLevel = meter(context, mic);
    channel = peer.createDataChannel("oai-events");
    channel.onclose = channel.onerror = () => fail();
    channel.onmessage = ({ data }) => {
      if (signal.aborted) return;
      let event;
      try { event = JSON.parse(data); } catch { return fail(); }
      if (!event || typeof event.type !== "string") return fail();
      if (event.type === started) {
        if (ready) return;
        clearTimeout(timeout);
        ready = true;
        if (live) {
          playback = setInterval(checkPlayback, 100);
          usageMeter = liveUsage(voice);
          onUsage(usageMeter.sample());
          tick = setInterval(() => onUsage(usageMeter.sample()), 1000);
        }
        enable(!muted);
      }
      if (live && event.type === "session.closed") {
        ready = false;
        return fail();
      }
      if (live && ready && event.type === "session.output_transcript.delta") lastSound = performance.now();
      const usage = usageMeter?.event(event);
      if (usage) onUsage(usage);
      if (ready || event.type === "error") onEvent(event);
    };
    const offer = await peer.createOffer();
    if (signal.aborted) return;
    await peer.setLocalDescription(offer);
    if (live) await gatherIce(peer, signal);
    if (signal.aborted) return;
    const request = { sdp: live ? peer.localDescription.sdp : offer.sdp, voice_engine: voiceEngine, ...(live && { standby: true }),
      language: transcriptionLanguage(dictationLang), model_hint: chatModel || "" };
    const answer = await apiJson(API + "/ai/realtime", { ...jsonInit("POST", request), signal });
    voice = answer.voice;
    if (!signal.aborted) await peer.setRemoteDescription({ type: "answer", sdp: answer.sdp });
  }
  connect().catch((error) => fail(connectionError(error, live)));
  return {
    send, close, enable,
    silence() { speaker.muted = true; checkPlayback(); },
    level: () => Math.max(muted ? 0 : inputLevel?.() || 0, speaker.muted ? 0 : outputLevel?.() || 0),
  };
}
