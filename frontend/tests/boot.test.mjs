// What a page load asks for in its first script and what it opens
// (src/app/boot.js): the two reads, the workspace and the page.
import test from "node:test";
import assert from "node:assert/strict";
import { IMPORT_SHARE, chooseWorkspace, pageToOpen, startBootReads, takeBootRead } from "../src/app/boot.js";
import { setSessionScope } from "../src/app/sessionState.js";

// A browser at `address` that keeps `local` and `session`, on a server that
// answers `answers` ({url: body | status}; {} for any other). Returns the
// urls it asked for, in order.
function browser(t, address, { local = {}, session = {}, answers = {} } = {}) {
  const area = (data) => ({ getItem: (key) => data[key] ?? null });
  const had = { window: globalThis.window, localStorage: globalThis.localStorage, fetch: globalThis.fetch };
  t.after(() => {
    for (const name of ["config", "session"]) takeBootRead(name);
    setSessionScope("", "");
    for (const [name, value] of Object.entries(had)) {
      if (value === undefined) delete globalThis[name]; else globalThis[name] = value;
    }
  });
  globalThis.localStorage = area(local);
  globalThis.window = { location: new URL(address, "http://gamma.test"), localStorage: globalThis.localStorage, sessionStorage: area(session) };
  const sent = [];
  globalThis.fetch = async (url) => {
    sent.push(url);
    const answer = answers[url] ?? {};
    return typeof answer === "number"
      ? { ok: false, status: answer, json: async () => ({ detail: `refused ${answer}` }) }
      : { ok: true, status: 200, json: async () => answer };
  };
  return sent;
}

test("the server's config and the session are read by every load but a share's and the consent page's, each taken once", async (t) => {
  const sent = browser(t, "/?page=p1", { answers: { "/api/server-config": 503 } });
  startBootReads();
  assert.deepEqual(sent, ["/api/server-config", "/api/session"]);
  await assert.rejects(takeBootRead("config"), { status: 503, data: { detail: "refused 503" } }, "a refusal keeps its status and body");
  assert.ok(takeBootRead("session"));
  assert.equal(takeBootRead("session"), null, "a later taker asks the server itself");
  for (const address of ["/?share=tok", "/?gamma_oauth=1", "/?gamma_device=1"]) {
    const none = browser(t, address);
    startBootReads();
    assert.deepEqual(none, [], address);
  }
});

test("the page that opens: the one the address names, else the one last open here, none where the address asks for something else", (t) => {
  const at = (search, last, { user = "ann", session } = {}) => {
    browser(t, "/", { local: { "gamma-session:ann@w1": JSON.stringify(last) }, session });
    setSessionScope(user, "w1");
    return pageToOpen(new URLSearchParams(search));
  };
  const last = { focusedBlockId: "p7" };
  assert.equal(at("", last), "p7");
  assert.equal(at("ws=w1", last), "p7", "what the shells open");
  assert.equal(at("", last, { user: "bob" }), "", "another account's page is not opened");
  assert.equal(at("page=p1", last), "p1");
  assert.equal(at("page=p1&block=b1", last), "b1", "a block's own link names the block");
  for (const search of ["label=x", "unlabelled=1", "folder=f", "src=a.pdf", "url=https://x.test/a.pdf"]) assert.equal(at(search, last), "", search);
  assert.equal(at("", { ...last, extensionTab: "ext:a:b" }), "", "the extension's tab was the last one shown");
  assert.equal(at("page=ext:a:b", {}), "");
  assert.equal(at("", last, { session: { [IMPORT_SHARE]: "tok" } }), "", "a share to import");
});

test("the workspace that opens: the named one, the one that holds the page, the last one used, the default", async (t) => {
  const list = [{ id: "own", role: "owner" }, { id: "w1", role: "owner" }, { id: "seen", role: "viewer" }];
  const choose = (search, user = "ann", of = list, dflt = "own") => chooseWorkspace(new URLSearchParams(search), user, of, dflt);
  const find = (id) => `/api/workspaces/find-page/${id}`;
  browser(t, "/", { local: { "gamma-last-ws:ann": "w1", "gamma-last-ws:bob": "gone", "gamma-last-ws:cy": "seen" },
    answers: { [find("p1")]: { workspace_id: "seen" }, [find("p2")]: { workspace_id: "elsewhere" }, [find("p3")]: 404 } });
  assert.equal(await choose("ws=seen&page=p1"), "seen");
  assert.equal(await choose("ws=elsewhere"), null, "one the account cannot open is not replaced by another");
  assert.equal(await choose("page=p1"), "seen");
  assert.equal(await choose("page=p2"), "w1", "a page in a workspace of someone else's");
  assert.equal(await choose("page=p3"), "w1");
  assert.equal(await choose(""), "w1");
  assert.equal(await choose("", "bob"), "own", "the last one used is gone");
  assert.equal(await choose("", "cy"), "seen");
  assert.equal(await choose("", "dee", list, "gone"), "own");
  assert.equal(await choose("", "dee", [], "own"), null);
  browser(t, "/", { local: { "gamma-last-ws:cy": "seen" }, session: { [IMPORT_SHARE]: "tok" } });
  assert.equal(await choose("", "cy"), "own", "a share is not imported where the account may only read");
});
