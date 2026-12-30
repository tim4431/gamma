import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

test("dictation sends the chosen model and the shared language hint", async () => {
  const source = fileURLToPath(new URL("../src/chat/voiceRecording.js", import.meta.url));
  const { outputFiles } = await build({ entryPoints: [source], bundle: true, write: false, platform: "node", format: "esm",
    footer: { js: "//# sourceURL=voiceRecording.bundle.js" } });
  globalThis.window = Object.assign(new EventTarget(), { location: new URL("https://gamma.test/"), fetch });
  const { transcribeSpeech } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`);
  const settings = { dictationModel: "speech", chatModel: "chat" };
  for (const [dictationLang, expected] of [["zh", "zh"], ["en", "en"], ["display", "en"], ["auto", null]]) {
    globalThis.fetch = async (_url, { body }) => {
      assert.equal(_url, "/api/ai/transcribe");
      assert.equal(body.get("file").size, 5);
      assert.equal(body.get("model_hint"), "chat");
      assert.equal(body.get("language"), expected);
      assert.equal(body.get("model"), settings.dictationModel);
      return Response.json({ text: "请解释这个 theorem" });
    };
    assert.equal(await transcribeSpeech(new Blob(["audio"]), { ...settings, dictationLang }), "请解释这个 theorem");
  }
});
