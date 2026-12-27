// Options → Permissions of one package (src/extensions/PermissionOptions.jsx),
// drawn on the server's renderer: the component bundled with React by
// esbuild (vite's), so the test needs no browser.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

async function load() {
  const { build } = await import("esbuild");
  const root = fileURLToPath(new URL("..", import.meta.url));
  const entry = [
    'import React from "react";',
    'import { renderToStaticMarkup } from "react-dom/server";',
    'import PermissionOptions from "./src/extensions/PermissionOptions.jsx";',
    "export const render = (props) => renderToStaticMarkup(React.createElement(PermissionOptions, props));",
  ].join("\n");
  const out = await build({ stdin: { contents: entry, resolveDir: root, loader: "js" }, bundle: true, write: false,
    format: "esm", platform: "node", jsx: "automatic", loader: { ".css": "empty" }, logLevel: "silent",
    // React's CommonJS asks for node's own modules
    banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' } });
  // the modules it imports reach for the window as they load
  globalThis.window ??= Object.assign(new EventTarget(), { location: new URL("http://gamma.test/"), fetch: globalThis.fetch });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "permission-options-"));
  const file = path.join(dir, "options.mjs");
  fs.writeFileSync(file, out.outputFiles[0].text);
  try {
    return (await import(pathToFileURL(file).href)).render;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("an older server's count of today's requests alone shows no tokens or cost", async () => {
  const render = await load();
  const options = (aiToday) => render({ busy: false, save: () => {}, reload: () => {},
    item: { id: "example.digest", permissions: { ai: "Writes a digest." }, grants: { ai: true }, aiModel: "", aiToday } });
  const older = options({ used: 3 });
  assert.ok(older.includes("Requests today") && !older.includes("Tokens today") && !older.includes("Cost today"));
  const newer = options({ used: 3, input: 900, output: 12, cost: 0.25, unpriced: 0 });
  assert.ok(newer.includes("Tokens today") && newer.includes("Cost today"), "the lines a newer server's counts show");
});
