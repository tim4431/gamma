import assert from "node:assert/strict";
import { test } from "node:test";
import { capturePanes, paneReference } from "../src/chat/voicePanes.js";
import { workspaceRoute, runWorkspaceCall } from "../src/chat/voiceWorkspace.js";
import { openBeside } from "../src/workspace/openBeside.js";
import { groupsOf, singleLayout } from "../src/workspace/tabLayout.js";
import { voiceLibrary } from "../src/chat/voiceLibrary.js";
import { liveVoice } from "../src/chat/liveVoice.js";

function setup() {
  const actions = [], mounted = new Map(), pages = new Map();
  const layout = openBeside(singleLayout(["a"], "a"), "b");
  const workspace = { layout, readers: { mounted }, pages, allowBeside: true };
  const context = { links: [], live: true, workspace, chat: true, permission: () => "allow" };
  for (const [i, pageId] of ["a", "b"].entries()) {
    pages.set(pageId, { content: ["Neutral atoms", "Transmon Qubits"][i] });
    let page = i + 1;
    const node = { isConnected: true, closest: () => null, getBoundingClientRect: () => ({
      left: i * 400, top: 0, right: i * 400 + 380, bottom: 500,
    }) };
    const handle = { current: { voiceView: () => ({
      at: page, numPages: 10, current: () => true, viewportPage: () => page,
      jumpToPage(n) { actions.push([pageId, "page", n]); page = n; return page; },
      viewer: { clientHeight: 400, scrollBy: ({ top }) => actions.push([pageId, "scroll", top > 0 ? "down" : "up"]) },
      widths: [], heights: [], scale: 1, across: false, fitScale: () => 1,
      onZoomTo: (value) => actions.push([pageId, "zoom", value === "page-width" ? "fit_width" : value * 100]),
      translation: () => ({}), translate: { translatePage: (n) => actions.push([pageId, "translate", n]) },
    }) } };
    mounted.set(handle, { pageId, handle, viewerRef: { current: node }, primary: !i });
  }
  const panes = capturePanes(workspace);
  const route = (text, extra) => workspaceRoute(text, panes, { context, library: voiceLibrary(), ...extra });
  const run = (call) => runWorkspaceCall(call.workspace, () => context, new AbortController().signal);
  return { context, run, route, actions, panes, mounted };
}

test("whole caller phrases resolve and dispatch through the existing PDF tools", async () => {
  for (const [speech, expected] of [
    ["右边翻到第 5 页", [["b", "page", 5]]],
    ["右边往下滑一点", [["b", "scroll", "down"]]],
    ["左边下一页", [["a", "page", 2]]],
    ["两边都放大到 150%", [["a", "zoom", 150], ["b", "zoom", 150]]],
    ["左边翻到第 3 页，右边翻到第 5 页", [["a", "page", 3], ["b", "page", 5]]],
    ["左边适应宽度，右边放大到 125%", [["a", "zoom", "fit_width"], ["b", "zoom", 125]]],
    ["左边往上滑一点，右边下一页", [["a", "scroll", "up"], ["b", "page", 3]]],
    ["第二个窗口下一页", [["b", "page", 3]]],
    ["二号窗口下一页", [["b", "page", 3]]],
    ["Transmon Qubits 那篇启用翻译", [["b", "translate", 2]]],
    ["next page on the right", [["b", "page", 3]]],
    ["Window two, next page", [["b", "page", 3]]],
    ["zoom both panes to 150%", [["a", "zoom", 150], ["b", "zoom", 150]]],
    ["左边下一页，然后左边下一页", [["a", "page", 2], ["a", "page", 3]]],
    ["右边翻到第五页，然后右边启用翻译", [["b", "page", 5], ["b", "translate", 5]]],
  ]) {
    const { route, actions, run } = setup();
    const call = route(speech)?.call;
    assert.ok(call?.workspace, speech);
    const result = await run(call);
    assert.ok(!result.error, speech);
    assert.deepEqual(actions, expected, speech);
  }
});

test("no substring of a negation, approval, edit or mixed instruction performs a local action", () => {
  const { route } = setup();
  for (const s of ["不要左边下一页", "别把右边放大", "如果右边下一页会怎样", "左边下一页，右边删除",
    "同意全部", "左边批准", "右边画图", "左边下一页再解释图", "do not turn to page 2 on the right"]) {
    assert.equal(route(s)?.call, undefined, s);
  }
});

test("scroll follow-ups keep their pane set until an explicit target replaces it", async () => {
  const { route, actions, run } = setup();
  const last = route("两边都往下滑一点").call;
  await run(route("继续", { last }).call);
  await run(route("再往上一点", { last }).call);
  await run(route("右边往下滑", { last }).call);
  assert.deepEqual(actions, [
    ["a", "scroll", "down"], ["b", "scroll", "down"],
    ["a", "scroll", "up"], ["b", "scroll", "up"], ["b", "scroll", "down"],
  ]);
  assert.equal(route("AI Chat 往上滑", { last }), null);
});

test("workspace panels and focus use the existing show permission, including after a prompt", async () => {
  const { route, actions, run, context } = setup();
  Object.assign(context.workspace, {
    panel: (id, show) => actions.push([id, show]),
    select: (_, id) => actions.push(["focus", id]),
    settings: () => actions.push(["settings"]),
    search: () => actions.push(["search"]),
    split: (side) => actions.push(["split", side]),
    join: () => actions.push(["join"]),
  });
  for (const phrase of ["打开目录", "关闭评论面板", "show files", "打开全局搜索", "打开设置", "切到右边", "向下分屏", "合并分屏"]) {
    const result = await run(route(phrase).call);
    assert.ok(!result.error, phrase);
  }
  assert.deepEqual(actions, [["outline", true], ["comments", false], ["files", true], ["search"],
    ["settings"], ["focus", "b"], ["split", "bottom"], ["join"]]);
  const call = route("隐藏聊天面板").call;
  context.permission = () => "off";
  assert.equal((await run(call)).error, "denied");
  context.permission = () => "ask";
  let scope = "first";
  context.confirm = async (key, signal, tool) => {
    assert.deepEqual([key, signal.aborted, tool], ["show", false, "workspace_ui"]);
    scope = "second";
    return true;
  };
  const result = await runWorkspaceCall(call.workspace, () => ({ ...context, scope }), new AbortController().signal);
  assert.equal(result.error, "unavailable");
  assert.equal(actions.length, 8, "no panel changed after the chat changed");
});

test("the right column can have two or more windows and a choice binds to its original mount", async () => {
  const { panes, run, actions } = setup();
  const stacked = [panes[0], { ...panes[1], bottom: 170 }, { ...panes[1], top: 175, number: 3 }];
  assert.deepEqual(paneReference("右边", stacked).matches.map((p) => p.number), [2, 3]);
  assert.equal(paneReference("右上角", stacked).matches[0].number, 2);
  assert.equal(paneReference("右下角", stacked).matches[0].number, 3);
  const choice = workspaceRoute("右边下一页", stacked).call.workspace;
  assert.deepEqual(choice.options.map((p) => p.number), [2, 3]);
  const resolved = workspaceRoute("2号窗口", panes, { choice }).call;
  await run(resolved);
  assert.deepEqual(actions, [["b", "page", 3]]);
  const three = [...stacked, { ...panes[1], left: 800, right: 1200, number: 4 }];
  assert.equal(paneReference("中间上面", three).matches[0].number, 2);
});

test("numbered clarifications preserve a library placement, focus request or original question", () => {
  const { panes, context } = setup();
  const stacked = [panes[0], { ...panes[1], bottom: 170 }, { ...panes[1], top: 175, group: "third", number: 3 }];
  const route = (speech, choice) => workspaceRoute(speech, stacked, { choice, context, library: voiceLibrary() });
  const placement = route("右边打开《Quantum optics》").call.workspace;
  const open = route("三号窗口", placement).call;
  assert.equal(open.placement.group, "third");
  assert.equal(JSON.parse(open.arguments).query, "quantum optics");
  const focus = route("切换到右边").call.workspace;
  assert.equal(route("窗口二", focus).call.workspace.focus.number, 2);
  const explain = route("解释右边这篇论文").call.workspace;
  const clarified = route("三号", explain);
  assert.equal(clarified.text, "解释右边这篇论文");
  assert.deepEqual(clarified.sources.map((p) => p.number), [3]);
  const compare = route("比较这两篇论文的结论").call.workspace;
  for (const invalid of ["一号", "一号和一号", "一号和四号"]) {
    assert.equal(route(invalid, compare).call.name, "choose_window");
  }
  const pair = route("一号和三号", compare);
  assert.equal(pair.text, "比较这两篇论文的结论");
  assert.deepEqual(pair.sources.map((p) => p.number), [1, 3]);
  assert.deepEqual(route("Explain window two").sources.map((p) => p.number), [2]);
  assert.equal(route("解释图 2 右上角的数字"), null);
});

test("preflight catches missing, replaced, out-of-range and disabled targets before moving either pane", async () => {
  for (const change of ["closed", "remounted", "range", "off", "zoom"]) {
    const { route, actions, run, mounted, panes, context } = setup();
    const { call } = route(change === "zoom" ? "左边第三页，右边放大到 999%" : "左边第三页，右边第" + (change === "range" ? 11 : 5) + "页");
    const right = panes[1].mount;
    if (change === "closed") right.viewerRef.current.isConnected = false;
    if (change === "remounted") mounted.set(right.handle, { ...right });
    if (change === "off") context.permission = () => "off";
    const result = await run(call);
    assert.ok(result.error);
    assert.deepEqual(actions, []);
  }
});

test("a resize cannot redirect speech to a new PDF, including during approval", async () => {
  const { route, run, context, panes, actions, mounted } = setup();
  const { call } = route("右边往下滑");
  const [a, b] = panes.map((p) => p.mount.viewerRef.current);
  [a.getBoundingClientRect, b.getBoundingClientRect] = [b.getBoundingClientRect, a.getBoundingClientRect];
  await run(call);
  assert.deepEqual(actions, [["b", "scroll", "down"]]);
  context.permission = () => "ask";
  context.confirm = async () => { mounted.delete(panes[1].mount.handle); return true; };
  const result = await run(call);
  assert.ok(result.error);
  assert.equal(actions.length, 1);
});

test("library placement opens on either side or reuses a specific pane", () => {
  const { route, context } = setup();
  const layout = singleLayout(["a"], "a");
  const stack = context.workspace.layout;
  const other = route("Open the paper Transmon Qubits on the right").call;
  assert.equal(JSON.parse(other.arguments).query, "transmon qubits");
  assert.deepEqual(groupsOf(openBeside(stack, "c", null, other.placement)).map((g) => g.active), ["a", "c"]);
  context.workspace.layout = layout;
  for (const [phrase, order] of [["在右边打开《Transmon Qubits》", ["a", "b"]], ["把 Transmon Qubits 打开在左边", ["b", "a"]]]) {
    const { call } = route(phrase);
    assert.equal(call.name, "open_library_paper");
    const next = openBeside(layout, "b", null, call.placement);
    assert.deepEqual(groupsOf(next).map((g) => g.active), order);
    assert.equal(next.active, layout.active);
  }
});

test("named location in a figure does not silently attach the other paper", () => {
  const { route } = setup();
  assert.equal(route("解释图 2 左边的虚线"), null);
  assert.equal(route("解释右边的论文").sources[0].mount.pageId, "b");
});

test("a clamped jump cannot cause the wrong pages to reach Chat", async () => {
  const { panes, run, route } = setup();
  const { call } = route("左边第三页，右边第五页，然后比较这两页");
  const reader = panes[1].mount.handle.current;
  const view = reader.voiceView();
  reader.voiceView = () => ({ ...view, jumpToPage: () => 4 });
  const result = await run(call);
  assert.equal(result.error, "invalid");
  assert.equal(result.verified, undefined);
});

test("comparison rechecks read access and source mounts after confirmation", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { context, mounted } = setup();
  let prompt, resolve, requests = 0;
  context.confirm = (_, signal, action) => new Promise((done) => { prompt = action; resolve = done; });
  context.permission = () => "ask";
  const c = liveVoice({ context: () => context, ask: () => { requests++; },
    send() {}, update() {}, currentPage: () => 1, end() {} });
  c.event({ type: "session.started" });
  c.event({ type: "session.input_transcript.delta", delta: "比较这两篇论文", start_ms: 100, end_ms: 300 });
  t.mock.timers.tick(2000);
  assert.equal(prompt, "attach_voice_papers");
  assert.equal(requests, 0);
  mounted.clear();
  resolve(true);
  await new Promise((done) => setImmediate(done));
  assert.equal(requests, 0);
  c.dispose();
});

test("one delegation compares two verified page anchors, with no duplicate task or prior chat lookup", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { context, actions } = setup(), asks = [];
  const c = liveVoice({ context: () => context, ask: (...args) => asks.push(args),
    send() {}, update() {}, currentPage: () => 1, end() {} });
  c.event({ type: "session.started" });
  c.event({ type: "session.input_transcript.delta", delta: "左边第三页，右边第五页，然后比较这两页", start_ms: 50, end_ms: 400 });
  c.event({ type: "session.delegation.created", delegation: { id: "one", target: "client" }, offset_ms: 500 });
  t.mock.timers.tick(400);
  await new Promise((done) => setImmediate(done));
  c.event({ type: "session.delegation.created", delegation: { id: "retry", target: "client" }, offset_ms: 600 });
  t.mock.timers.tick(2600);
  assert.deepEqual(actions, [["a", "page", 3], ["b", "page", 5]]);
  assert.equal(asks.length, 1);
  assert.deepEqual(asks[0][3], [{ page_id: "a", page: 3, number: 1 }, { page_id: "b", page: 5, number: 2 }]);
  c.dispose();
});
