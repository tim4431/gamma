import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

// Bundle the session-aware API wrapper as Vite does. Exercise the actual
// recorder, with a controllable microphone, clock and transcription service.
test("only a completed phrase reaches dictation, after the microphone closes", async ({ mock }) => {
  const source = fileURLToPath(new URL("../src/chat/voiceRecording.js", import.meta.url));
  const { outputFiles } = await build({ entryPoints: [source], bundle: true, write: false, platform: "node", format: "esm",
    footer: { js: "//# sourceURL=voiceRecording.bundle.js" } });
  globalThis.window = Object.assign(new EventTarget(), { location: new URL("https://gamma.test/"), fetch });
  const { recordPhrase, transcribeSpeech } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`);
  mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"] });
  const events = [];
  let loud = false;
  const tick = (ms, audible) => { loud = audible; mock.timers.tick(ms); };
  navigator.mediaDevices = { getUserMedia: async () => ({ getTracks: () => [{ stop: () => events.push("stop") }] }) };
  const context = {
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; },
    createAnalyser() { return { getByteTimeDomainData: (data) => data.fill(loud ? 160 : 128) }; },
    async close() { events.push("closed session"); },
  };
  globalThis.MediaRecorder = window.MediaRecorder = class {
    static isTypeSupported(type) { return type === "audio/mp4"; }
    start() { this.state = "recording"; this.onstart(); }
    stop() { this.ondataavailable({ data: new Blob(["audio"]) }); this.onstop(); }
  };
  const settings = { dictationLang: "auto", dictationModel: "speech", chatModel: "chat" };
  globalThis.fetch = async (url, { body, signal }) => {
    events.push("upload");
    assert.equal(url, "/api/ai/transcribe");
    assert.equal(body.get("file").size, 5);
    assert.equal(body.get("model"), "speech");
    assert.equal(body.has("language"), false);
    assert.equal(body.get("model_hint"), "chat");
    assert.ok(signal);
    return Response.json({ text: "  Next page. " });
  };
  const turn = (signal = new AbortController().signal) => recordPhrase({ settings, signal, context,
    onStart: () => events.push("start"), onTranscribing: () => events.push("transcribing") });

  const spoken = turn();
  await Promise.resolve();
  tick(400, true);
  tick(400, false);
  assert.deepEqual(events, ["start"]);
  tick(700, false);
  assert.equal(await spoken, "Next page.");
  assert.deepEqual(events.splice(0), ["start", "stop", "transcribing", "upload"]);

  for (const scenario of ["click", "noise", "cancel", "cancel while awaiting permission"]) {
    const controller = new AbortController();
    const result = turn(controller.signal);
    if (scenario !== "cancel while awaiting permission") await Promise.resolve();
    tick(scenario === "click" ? 80 : 400, true);
    if (scenario.startsWith("cancel")) controller.abort();
    else tick(31_000, scenario === "noise");
    assert.equal(await result, "", scenario);
    assert.deepEqual(events.splice(0), scenario === "cancel while awaiting permission" ? ["stop"] : ["start", "stop"], scenario);
  }

  for (const [dictationLang, expected] of [["zh", "zh"], ["en", "en"], ["display", "en"], ["auto", null]]) {
    globalThis.fetch = async (_url, { body }) => {
      assert.equal(body.get("language"), expected);
      assert.equal(body.get("model"), settings.dictationModel);
      return Response.json({ text: "请解释这个 theorem" });
    };
    assert.equal(await transcribeSpeech(new Blob(["audio"]), { ...settings, dictationLang }), "请解释这个 theorem");
  }
});
