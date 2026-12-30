// The fetch wrapper's word on a refusal that locks the tab (shared/lib/utils.js):
// an answer refused because the account set its page to Reading
// (X-Gamma-Page-Reading), whatever its status, tells the window which page,
// so the page locks here too; one without the header tells nothing.
import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";

// shared/lib/utils.js imports without extensions and reads `window` as it loads.
register("data:text/javascript," + encodeURIComponent(`
  export async function resolve(specifier, context, next) {
    try { return await next(specifier, context); } catch (err) {
      if (err?.code === "ERR_MODULE_NOT_FOUND" && /^\\.\\.?\\//.test(specifier) && !/\\.[a-z]+$/.test(specifier)) return next(specifier + ".js", context);
      throw err;
    }
  }`));
const heard = [];
let answer = null;
globalThis.window = globalThis;
globalThis.location = new URL("http://gamma.test/");
globalThis.dispatchEvent = (e) => { heard.push([e.type, e.detail]); return true; };
globalThis.fetch = async () => answer;
const { apiError } = await import("../src/shared/lib/utils.js");

test("gateway pages never become the error message, with or without an HTML content type", async () => {
  for (const status of [502, 503, 504]) {
    const err = await apiError(new Response("<!DOCTYPE html><title>Bad gateway</title>", { status }));
    assert.equal(err.status, status);
    assert.equal(err.message, `The server is temporarily unavailable (HTTP ${status}). Try again later.`);
  }
  const page = await apiError(new Response("Gateway page", { status: 403, headers: { "Content-Type": "text/html; charset=utf-8" } }));
  assert.equal(page.message, "The server returned an unexpected response (HTTP 403).");
  const bare = await apiError(new Response("  <html>Not found</html>", { status: 404 }));
  assert.equal(bare.message, "The server returned an unexpected response (HTTP 404).");
  const large = await apiError(new Response("<html>Too large</html>", { status: 413 }));
  assert.match(large.message, /proxy.*413/);
});

test("Gamma's own details, conflict data and short text errors survive", async () => {
  const data = { detail: "Unable to reach GitHub.", code: "upstream" };
  const err = await apiError(Response.json(data, { status: 502 }));
  assert.equal(err.message, data.detail);
  assert.deepEqual(err.data, data);
  assert.equal((await apiError(new Response("Missing file", { status: 404 }))).message, "Missing file");
});

const refused = (status, headers = {}) => new Response(JSON.stringify({ detail: "You set this page to Reading.", error: "page_reading" }),
  { status, headers: { "Content-Type": "application/json", ...headers } });
const pageEvents = () => heard.filter(([type]) => type === "gamma:page-reading");

test("a change refused for a page set to Reading names the page and its surface to the window, a batch's 423 and a decision's 403 alike", async () => {
  answer = refused(423, { "X-Gamma-Page-Reading": "p1" });
  await window.fetch("/api/pages/p1/ops", { method: "POST" });
  answer = refused(403, { "X-Gamma-Page-Reading": "p2", "X-Gamma-Reading-Surface": "file" });
  await window.fetch("/api/ai/changes/c1", { method: "POST" });
  answer = refused(423);
  await window.fetch("/api/blocks/b1", { method: "PUT" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(pageEvents(), [["gamma:page-reading", { pageId: "p1", surface: "notes" }],
    ["gamma:page-reading", { pageId: "p2", surface: "file" }]], "no header: nothing");
});
