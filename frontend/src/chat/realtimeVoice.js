import { API, apiJson, jsonInit } from "../shared/lib/utils.js";
import { gestureContext } from "../recording/recorder.js";
import { transcriptionLanguage } from "../recording/recording.js";
import { t } from "../shared/i18n/i18n.js";

export const canCall = () => !!(window.RTCPeerConnection && navigator.mediaDevices?.getUserMedia);

function connectionError(error) {
  if (error.name === "NotAllowedError") return t("Microphone access was denied.");
  if (error.name === "NotFoundError") return t("No microphone was found.");
  if (error.status === 429) return t("OpenAI Realtime has reached its usage limit. Check your API balance or try again later.");
  if (error.status === 503 || error.status === 403) return t("Connect a personal OpenAI API key in Settings → Models to use voice mode.");
  return t("Couldn't connect to OpenAI Realtime. Check your connection and API key.");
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

// Only the SDP handshake goes through Gamma. The peer carries both audio
// tracks and an ordered event channel. Close also owns late permission grants.
export function openRealtime({ dictationLang, chatModel }, { onEvent, onError }) {
  const controller = new AbortController();
  const { signal } = controller;
  const context = gestureContext();
  const speaker = new Audio();
  speaker.autoplay = true;
  let peer, channel, mic, timeout, remote, inputLevel, outputLevel;
  let ready = false, muted = false;

  function close() {
    if (signal.aborted) return;
    controller.abort();
    clearTimeout(timeout);
    mic?.getTracks().forEach((track) => track.stop());
    remote?.getTracks().forEach((track) => track.stop());
    channel?.close();
    peer?.close();
    speaker.pause();
    speaker.srcObject = null;
    context?.close().catch(() => {});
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
      if (event.type === "session.created") {
        if (ready) return;
        clearTimeout(timeout);
        ready = true;
        enable(!muted);
      }
      if (ready || event.type === "error") onEvent(event);
    };
    const offer = await peer.createOffer();
    if (signal.aborted) return;
    await peer.setLocalDescription(offer);
    if (signal.aborted) return;
    const request = { sdp: offer.sdp, language: transcriptionLanguage(dictationLang), model_hint: chatModel || "" };
    const { sdp } = await apiJson(API + "/ai/realtime", { ...jsonInit("POST", request), signal });
    if (!signal.aborted) await peer.setRemoteDescription({ type: "answer", sdp });
  }
  connect().catch((error) => fail(connectionError(error)));
  return {
    send, close, enable,
    level: () => Math.max(muted ? 0 : inputLevel?.() || 0, outputLevel?.() || 0),
  };
}
