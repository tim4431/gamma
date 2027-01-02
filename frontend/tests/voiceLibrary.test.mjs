import assert from "node:assert/strict";
import { test } from "node:test";
import { chatPaperChoices, paperResult, voiceLibrary } from "../src/chat/voiceLibrary.js";
import { runVoiceTool, voiceTools } from "../src/chat/voiceTools.js";

const paper = (id, content) => ({ id, content, properties: { doc: { hash: id + "-file", format: "pdf" } } });
const a = paper("id-a", "Neutral atom readout in lattices");
const b = paper("id-b", "Neutral atom readout in tweezers");

function session(props = {}) {
  const opened = [];
  const library = voiceLibrary();
  const context = { live: true, links: [], papers: [a, b], permission: () => "allow",
    openPaper: async ({ id, url }) => { opened.push({ id, url }); return true; }, ...props };
  async function request(text) {
    const call = library.command(text, context);
    assert.ok(call, text);
    const result = await runVoiceTool(context, call, new AbortController().signal);
    library.remember(result);
    return result;
  }
  return { library, context, opened, request };
}

test("opening a library paper requires an explicit command and a PDF in the current library", async () => {
  const other = paper("work", "Secret title");
  other.properties.work_folder = "not-in-library";
  const c = session({ papers: [a, b, other, { id: "note", content: "Secret title" }] });
  for (const text of ["第二篇", "打开第二页", "打开翻译", "打开第二条引用", "打开这个链接", "打开文库里的论文然后翻译",
    "请解释这篇论文", "Open the first citation", "Open the paper and summarize it", "Open the paper https://example.com"]) {
    assert.equal(c.library.command(text), null, text);
  }
  assert.deepEqual(JSON.parse(c.library.command("帮我打开 library 里的一篇 paper，叫 Neutral atom readout。").arguments),
    { query: "Neutral atom readout" });
  assert.equal((await c.request("打开文库里的 Secret title")).error, "notFound");
  assert.equal((await c.request("打开论文《Neutral atom readout in tweezers》")).openedPaper, b.content);
  assert.equal((await c.request("Please open the paper Neutral atom readout in lattices")).openedPaper, a.content);
  assert.deepEqual(c.opened, [{ id: b.id, url: "/api/uploads/id-b-file.pdf" }, { id: a.id, url: "/api/uploads/id-a-file.pdf" }]);
});

test("a PDF title can arrive after a separate request and a repeated fragment", async () => {
  const other = paper("transmon", "Transmon Qubits");
  const c = session({ papers: [a, other] });
  assert.equal(c.library.command(other.content, c.context), null);
  assert.equal((await c.request("打开 Transmon Qubits")).openedPaper, other.content);
  assert.ok((await c.request("打开 Library 中的另一篇 paper")).needsPaperTitle);
  assert.ok((await c.request("那你快点打开")).needsPaperTitle);
  assert.ok((await c.request("你打开了吗？")).needsPaperTitle);
  assert.equal((await c.request("Transmon qubits ,transmon")).openedPaper, other.content);
  assert.equal(c.library.command(other.content, c.context), null);
  assert.equal(c.library.command("打开这篇论文第 2 页图 2(a) 的横纵坐标笔记", c.context), null);
  assert.equal(c.library.command("打开一个没提到过的名字", c.context), null);
  assert.equal(c.opened.length, 2);
  const prompts = [];
  c.context.permission = (p) => p === "search" ? "ask" : "allow";
  c.context.confirm = (...args) => { prompts.push(args[2]); return true; };
  assert.ok((await c.request("打开另一篇论文")).needsPaperTitle);
  assert.equal(c.opened.length, 2);
  assert.equal((await c.request("Transmon Qubits")).openedPaper, other.content);
  assert.deepEqual(prompts, ["open_library_paper"]);
  assert.equal(c.opened.length, 3);
});

test("a named PDF can switch directly from another page in natural Chinese, including 把 and bilingual titles", async () => {
  const transmon = paper("q", "Transmon Qubits");
  const c = session({ papers: [a, transmon] });
  const requests = [
    "请打开《Transmon Qubits》这篇论文。",
    "你能不能帮我把 Library 里的 Transmon Qubits 这篇 paper 打开一下吗？",
    "麻烦你帮我打开那篇叫 Transmon Qubits 的论文。",
    "好的，帮我把《Transmon Qubits》打开给我看看。",
    "帮我切到 Transmon Qubits 吧",
    "Open Transmon Qubits for me",
  ];
  for (const text of requests) {
    assert.equal((await c.request(text)).openedPaper, transmon.content, text);
  }
  for (const text of ["不要帮我打开这篇论文", "你能打开 Transmon Qubits 吗？", "把 Transmon Qubits 打开然后总结",
    "打开《Transmon Qubits》并翻译", "你刚才打开的是哪篇论文？", "把我的笔记打开", "Transmon Qubits 的出处在哪儿？"]) {
    assert.equal(c.library.command(text, c.context), null, text);
  }
  assert.equal(c.opened.length, requests.length);
});

test("a model ordinal cannot be reused after the spoken shortlist changes or is cleared", async () => {
  const c = session();
  const first = await c.request("打开文库里的 Neutral atom readout");
  const original = c.library.current();
  assert.ok(c.library.choose(1, original));
  for (const invalid of [0, "1", 1.5, 3]) assert.equal(c.library.choose(invalid, original), null);
  c.library.remember({ ...first, paperChoices: [...first.paperChoices].reverse() });
  assert.equal(c.library.choose(1, original), null);
  const reversed = c.library.current();
  assert.ok(c.library.choose(1, reversed));
  c.library.clear();
  assert.equal(c.library.choose(1, reversed), null);
  assert.deepEqual(c.opened, []);
});

test("a spoken ordinal opens the original match after reorder and cannot select a replacement", async () => {
  const c = session();
  const choose = "打开文库里的 Neutral atom readout";
  const result = await c.request(choose);
  assert.equal(result.paperChoices.length, 2);
  assert.equal(c.opened.length, 0);
  const message = paperResult(result);
  assert.match(message, /in lattices/);
  assert.match(message, /in tweezers/);
  assert.doesNotMatch(message, /id-a|id-b|uploads|\.pdf/);
  assert.equal(c.library.command("第2页"), null);
  c.context.papers.reverse();
  const second = await c.request("第二篇");
  assert.equal(second.openedPaper, result.paperChoices[1].title);
  assert.equal(c.library.command("第二篇"), null);
  const again = await c.request(choose);
  const first = again.paperChoices[0];
  c.context.papers = [paper("new", first.title)];
  assert.equal((await c.request("the first one")).error, "notFound");
  assert.equal(c.opened.length, 1);
});

test("an ambiguous Chat lookup can be clarified without accepting stale, disabled or repeated choices", () => {
  const c = session();
  const action = { tool: "find_library_paper", hits: 2, args: { query: "readout" }, paper_choices: [b.id, a.id] };
  assert.deepEqual(chatPaperChoices(action, c.context).paperChoices.map((p) => p.id), [b.id, a.id]);
  assert.equal(chatPaperChoices({ ...action, error: true }, c.context), null);
  assert.equal(chatPaperChoices({ ...action, paper_choices: [b.id, b.id] }, c.context), null);
  c.context.papers.pop();
  assert.deepEqual(chatPaperChoices(action, c.context), { needsPaperTitle: true });
  c.context.permission = () => "off";
  assert.equal(chatPaperChoices(action, c.context), null);
});

test("cancel, expiry, mute or a different document releases a pending selection", async (t) => {
  let now = 100;
  t.mock.method(performance, "now", () => now);
  const c = session();
  const choose = "Open neutral atom readout from my library";
  await c.request(choose);
  assert.ok((await c.request("取消")).paperCancelled);
  assert.equal(c.library.command("第二篇"), null);
  await c.request(choose);
  now += 30001;
  assert.equal(c.library.command("the first paper"), null);
  await c.request(choose);
  c.library.clear();
  assert.equal(c.library.command("第二篇"), null);
  assert.deepEqual(c.opened, []);
});

test("a single fuzzy result needs spoken confirmation and a failed navigation never claims success", async () => {
  const c = session({ openPaper: async () => false });
  const lookup = await c.request("打开文库里 Neutral atom readout in tweezres 的论文");
  assert.equal(lookup.paperChoices.length, 1);
  assert.equal((await c.request("第一篇")).error, "unavailable");
});

test("the Live paper tool validates arguments, combines permissions and rechecks on confirmation", async () => {
  const c = session();
  const offered = () => voiceTools(c.context).some(({ name }) => name === "open_library_paper");
  assert.ok(offered());
  c.context.live = false;
  assert.ok(!offered());
  c.context.live = true;
  for (const key of ["show", "search"]) {
    c.context.permission = (p) => p === key ? "off" : "allow";
    assert.ok(!offered());
  }
  c.context.permission = () => "ask";
  const prompts = [];
  c.context.confirm = async (permission, signal, tool) => {
    prompts.push(tool);
    c.context.openPaper = null;
    return true;
  };
  for (const args of [{}, { query: a.content, id: a.id }, { query: a.content, cancel: "yes" }]) {
    const call = { name: "open_library_paper", arguments: JSON.stringify(args) };
    assert.equal((await runVoiceTool(c.context, call, new AbortController().signal)).error, "invalid");
  }
  assert.equal((await c.request("Open the paper neutral atom readout in lattices")).error, "unavailable");
  assert.deepEqual(prompts, ["open_library_paper"]);
  assert.deepEqual(c.opened, []);
});
