import { parseVoiceCommand, readerCall } from "./voiceCommands.js";
import { translationCall } from "./voiceTranslation.js";
import { capturePanes, paneReference, uniquePanes } from "./voicePanes.js";
import { readerResult } from "./liveContext.js";
import { checkVoiceTool, runVoiceTool } from "./voiceTools.js";
import { runVoiceReader } from "../pdf/voiceReader.js";

const paneTools = new Set(["get_reader_state", "read_pdf_page", "find_in_pdf", "go_to_pdf_page",
  "turn_pdf_pages", "scroll_pdf", "zoom_pdf", "translate_pdf"]);
const workspaceCall = (name, options) => ({ name, workspace: options });
// A follow-up supplies only the missing window number(s). Keep the original
// request and the original mounts locally, never reconstruct it in Chat.
const question = (options, resume, count = 1) => workspaceCall("choose_window", { options, resume, count });

function answerChoice(words, choice) {
  const names = words.replace(/^(?:选|就选|选择)/, "").split(/\s*(?:和|跟|、|,| and )\s*/);
  if (!names.every((s) => /^(?:第|窗口|窗格|(?:window|pane) (?:number )?)?(?:[零一二两三四五六七八九十\d]+|one|two|three|four|five|six|seven|eight|nine)(?:个|号)?(?:窗口|窗格)?$/.test(s))) return null;
  const selected = names.map((name) => paneReference(name, choice.options)?.matches[0]);
  if (selected.includes(undefined) || selected.length !== choice.count || new Set(selected).size !== choice.count) {
    return { call: question(choice.options, choice.resume, choice.count) };
  }
  return choice.resume(selected);
}
const panels = new Map([
  ["目录", "outline"], ["大纲", "outline"], ["outline", "outline"], ["table of contents", "outline"],
  ["高亮", "highlights"], ["highlights", "highlights"], ["评论", "comments"], ["comments", "comments"],
  ["文件", "files"], ["files", "files"], ["笔记", "notes"], ["notes", "notes"],
  ["聊天", "chat"], ["ai聊天", "chat"], ["chat", "chat"], ["ai chat", "chat"],
]);

function uiCommand(words) {
  if (/^(?:显示|看看|查看|标出)(?:所有)?(?:窗口|分屏|窗格)(?:的)?(?:编号|号码|序号)$|^(?:show (?:the )?(?:window|pane) numbers|number the (?:panes|windows))$/.test(words)) return { action: "numbers" };
  if (/^(?:打开设置|显示设置|open settings)$/.test(words)) return { action: "settings" };
  if (/^(?:打开全局搜索|全局搜索|open (?:global )?search)$/.test(words)) return { action: "search" };
  if (/^(?:合并(?:所有)?(?:窗口|分屏|窗格)|取消分屏|join (?:all )?panes)$/.test(words)) return { action: "join" };
  const split = /^(?:向|往)?([左右上下])(?:分屏|拆分窗口)$/.exec(words)
    || /^split (?:the current tab )?(left|right|up|down)$/.exec(words);
  if (split) return { action: "split", side: { 左: "left", 右: "right", 上: "top", 下: "bottom", up: "top", down: "bottom" }[split[1]] || split[1] };
  const match = /^(打开|显示|展开|隐藏|收起|关闭)(.+?)(?:面板|窗口|栏)?$/.exec(words)
    || /^(show|open|hide|close) (?:the )?(.+?)(?: panel| window)?$/.exec(words);
  const panel = match && panels.get(match[2]);
  if (panel) return { action: "panel", panel, show: !/^(?:隐藏|收起|关闭|hide|close)$/.test(match[1]) };
}

function normalize(text) {
  return text.normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ")
    .replace(/(?<=\p{Script=Han}) | (?=\p{Script=Han})/gu, "").replace(/\s+%/g, "%")
    .replace(/^(?:请你?|麻烦你?)?(?:帮我|给我)?(?:把|让)?/, "").replace(/^please /, "")
    .replace(/[.!。]+$/, "").trim();
}

function readerCommand(words, page) {
  const command = parseVoiceCommand(words);
  if (command.type === "ask" && command.text !== words) return null;
  const call = readerCall(command, page) || translationCall(words, page);
  return paneTools.has(call?.name) ? call : null;
}

// Split only at the boundary of a complete reader command. In particular
// "don't scroll the right paper" and "read it and delete it" match nothing.
function directed(words, panes, previous) {
  const middle = /^(zoom|scroll|turn|move) (?:the )?((?:(?:top|bottom) )?(?:left|right|both|all)(?: panes?| windows?| papers?)?) (.+)$/.exec(words);
  if (middle) {
    const ref = paneReference(middle[2].replace(/s$/, ""), panes, previous);
    const command = middle[1] + " " + middle[3];
    if (ref && readerCommand(command)) return { ref, command };
  }
  const suffix = /^(.+?) (?:in|on|for) (?:the )?(.+)$/.exec(words);
  if (suffix && readerCommand(suffix[1])) {
    const ref = paneReference(suffix[2], panes, previous);
    if (ref) return { ref, command: suffix[1] };
  }
  for (const match of words.matchAll(/(?:翻到|跳到|转到|第|下一页|上一页|往|向|上滑|下滑|适应|缩放|放大|缩小|查找|搜索|朗读|读一下|启用|启动|关闭|显示|隐藏|翻译|开启|打开|现在是|下一个|上一个|\b(?:zoom|scroll|turn|go|read|fit|next|previous|find|enable|translate|jump|what page)\b)/g)) {
    if (!match.index) continue;
    const command = words.slice(match.index);
    if (!readerCommand(command)) continue;
    const name = words.slice(0, match.index).replace(/(?:都|分别|再|一起|同时|,|\s)+$/, "").replace(/^在/, "");
    const ref = paneReference(name, panes, previous);
    if (ref) return { ref, command };
  }
}

function stepsFor(panes, command) {
  return panes.map((pane) => ({ pane, call: readerCommand(command) }));
}

function readers(steps, compare) {
  return workspaceCall(steps.length === 1 ? steps[0].call.name : "control_readers", { steps, compare });
}

// Only explicit references add sources to Chat. Standing next to a
// private paper in the layout never attaches it to an unrelated question.
function questionSources(words, panes, previous, text) {
  if (!/(?:比较|对比|区别|异同|不同|关系|解释|概括|总结|分析|出处|结论|结果|讲|怎么|什么|哪一?页|为什么|compare|differ|explain|summari[sz]e|what |why )/.test(words)) return null;
  if (/(?:这两篇|两篇(?:论文|文章)|这两份|这两页|两个窗口|左右两边|两边的?(?:论文|文章|窗口)|both (?:papers|pages|windows|panes)|(?:these |the )?two (?:papers|pages|windows|panes))/.test(words)) {
    return panes.length === 2 ? { sources: panes }
      : { call: question(panes, (sources) => ({ sources, text }), 2) };
  }
  // "The right side of Fig. 2" is a location within this paper.
  if (panes.length < 2 || /(?:图|表|公式|段落|页面).{0,8}[左右](?:边|侧|上|下)/.test(words)) return null;
  const refs = [];
  const names = words.matchAll(/(?:左|右)(?:边|面|侧|上角?|下角?)|中间(?:上面|下面)?|(?:第?[零一二两三四五六七八九十\d]+(?:号|个)窗口)|刚才那篇|《[^》]+》|\b(?:top |bottom )?(?:left|right) (?:paper|pane|window)\b|\b(?:window|pane) (?:\d+|one|two|three|four|five|six|seven|eight|nine)\b/g);
  let missing;
  for (const [name] of names) {
    const ref = paneReference(name, panes, previous);
    if (!ref) continue;
    if (!uniquePanes(ref)) {
      if (missing || !ref.matches.length) return { call: question(panes) };
      missing = ref.matches;
      continue;
    }
    if (!refs.includes(ref.matches[0])) refs.push(ref.matches[0]);
  }
  if (missing) return { call: question(missing.filter((p) => !refs.includes(p)),
    ([pane]) => ({ sources: [...refs, pane], text })) };
  return refs.length ? { sources: refs } : null;
}

function openInPane(words, panes, context, library) {
  const before = /^(?:在)?(左边|右边|左侧|右侧|左上角?|左下角?|右上角?|右下角?|[一二三四五六七八九十\d]+号窗口)(?:的?窗口)?打开(.+)$/.exec(words);
  const after = /^(?:打开)?(.+?)打开在(左边|右边|左侧|右侧|左上角?|左下角?|右上角?|右下角?)$/.exec(words)
    || /^打开(.+?)(?:到|在)(左边|右边|左侧|右侧)$/.exec(words)
    || /^open (.+?) (?:on|in) (?:the )?((?:top |bottom )?(?:left|right))(?: pane| window)?$/.exec(words);
  if (!before && !after) return null;
  const name = before?.[1] || after[2], title = before?.[2] || after[1];
  if (/笔记|翻译|聊天|评论|^(?:notes|translation|chat)$/.test(title)) return null;
  const query = title.replace(/^(?:(?:the |a |my )?(?:paper|pdf|article) |(?:文库里?的?|资料库里?的?|library里?的?)?(?:论文|文章))/, "");
  const call = library.command("open paper " + query, context);
  if (!call) return null;
  const { layout, allowBeside } = context.workspace;
  if (!allowBeside) return question([]);
  if (layout.root.type === "group" && /^(?:[左右][边侧]|left|right)$/.test(name)) {
    return { ...call, placement: { layout, side: /左|left/.test(name) ? "left" : "right" } };
  }
  const ref = paneReference(name, panes);
  const place = ([pane]) => ({ ...call, placement: { layout, group: pane.group, mount: pane.mount } });
  if (!uniquePanes(ref)) return question(ref?.matches || [], (picked) => ({ call: place(picked) }));
  return place(ref.matches);
}

export function workspaceRoute(text, panes, { previous, choice, last, context, library } = {}) {
  const words = normalize(text);
  if (!words || words.length > 600 || /(?:不要|不用|别再|别把|不许|不需要|拒绝|禁止|\b(?:don't|not|never|instead of)\b)/.test(words)) return null;
  const ui = uiCommand(words);
  if (ui) return { call: workspaceCall("workspace_ui", { ...ui, layout: context?.workspace?.layout }) };
  const open = library && openInPane(words, panes, context, library);
  if (open) return { call: open };
  const answer = choice?.resume && answerChoice(words, choice);
  if (answer) return answer;
  const select = /^(?:切换到|切到|激活|聚焦|选中|focus |activate |switch to )(.+)$/.exec(words);
  if (select) {
    const ref = paneReference(select[1], panes, previous);
    const focus = ([pane]) => ({ call: workspaceCall("focus_window", { focus: pane }) });
    if (ref) return uniquePanes(ref) && !ref.many ? focus(ref.matches) : { call: question(ref.matches, focus) };
  }
  if (last?.workspace?.steps?.every((s) => s.call.name === "scroll_pdf")) {
    if (/^(?:继续|接着滑|继续滑|再滑一下|再来一次|continue|again|keep scrolling)$/.test(words)) return { call: last };
    const scroll = readerCommand(words);
    if (scroll?.name === "scroll_pdf" && !/(?:pdf|document|文档|论文|文章)/.test(words)) {
      return { call: readers(last.workspace.steps.map(({ pane }) => ({ pane, call: scroll }))) };
    }
  }
  const compound = /^(.+?)(?:,?然后|,?再|,|。| (?:and )?then )(?:比较|对比|compare )(.+)$/.exec(words);
  const body = (compound?.[1] || words).replace(/^(((?:window|pane) \w+|[一二三四五六七八九十\d]+号窗口|[左右]边)),\s*/, "$1 ");
  const clauses = body.split(/\s*(?:[,;。]|然后|并且| and (?:then )?)\s*/).filter(Boolean);
  const steps = [];
  for (const clause of clauses) {
    const part = directed(clause, panes, previous);
    if (!part) { steps.length = 0; break; }
    if (!uniquePanes(part.ref)) {
      const resume = clauses.length === 1 && !compound ? (picked) => ({ call: readers(stepsFor(picked, part.command)) }) : null;
      return { call: question(part.ref.matches, resume, part.ref.count) };
    }
    steps.push(...stepsFor(part.ref.matches, part.command));
  }
  if (steps.length && (!compound || new Set(steps.map((s) => s.pane)).size === 2)) {
    return { call: readers(steps, !!compound) };
  }
  return questionSources(words, panes, previous, text);
}

function validMount(pane, current) {
  return current.some((p) => p.mount === pane.mount && p.group === pane.group);
}

async function runUi(plan, context, signal) {
  const before = context();
  const show = () => context().permission("show");
  if (show() === "off" || (show() === "ask" && !await context().confirm("show", signal, "workspace_ui"))) return { error: "denied" };
  const { workspace, markPanes, policy, scope } = context();
  if (!workspace || signal.aborted || show() === "off" || scope !== before.scope
    || before.policy?.id !== policy?.id || before.policy?.revision !== policy?.revision) return { error: "unavailable" };
  const current = capturePanes(workspace);
  if (plan.focus) {
    if (!validMount(plan.focus, current) || !workspace.select(plan.focus.group, plan.focus.mount.pageId)) return { error: "unavailable" };
    return { summary: "Focused PDF window " + plan.focus.number + "." };
  }
  if (plan.action === "numbers" || plan.options) {
    const options = plan.options || current;
    if (!options.length || options.length < plan.count || options.some((p) => !validMount(p, current))) {
      return { error: "unavailable", summary: "No action taken. The requested PDF windows are not visible. Ask which open paper to use." };
    }
    markPanes?.(options, true);
    const prompt = !plan.options ? "Showing PDF window numbers: " : !plan.resume
      ? "No action taken. Ask the caller to repeat the request using window numbers: "
      : plan.count === 2 ? "No action taken. Ask which two numbered PDF windows: "
        : "No action taken. Ask which numbered PDF window: ";
    return { summary: prompt + options.map((p) => p.number).join(", ") + "." };
  }
  if (plan.action === "panel" && workspace.panel(plan.panel, plan.show)) return { summary: (plan.show ? "Showing " : "Closed ") + plan.panel + "." };
  if (plan.action === "split" && workspace.allowBeside && plan.layout === workspace.layout && current.some((p) => p.mount.primary)) {
    workspace.split(plan.side);
    return { summary: "Split the current tab " + plan.side + "." };
  }
  if (plan.action === "join" && workspace.allowBeside && plan.layout === workspace.layout && workspace.layout.root.type !== "group") {
    workspace.join();
    return { summary: "Joined the split panes." };
  }
  if (plan.action === "settings" || plan.action === "search") {
    workspace[plan.action]();
    return { summary: "Opened " + plan.action + "." };
  }
  return { error: "unavailable" };
}

// Bind every operation to the original viewer. The existing dispatcher
// still checks the schema, tool availability and consent after any await.
export async function runWorkspaceCall(plan, context, signal) {
  if (!plan.steps) return runUi(plan, context, signal);
  const c = context(), panes = capturePanes(c.workspace);
  const targets = [...new Set(plan.steps.map((s) => s.pane))];
  const queues = new Map();
  for (const { pane, call } of plan.steps) {
    if (!validMount(pane, panes) || !paneTools.has(call.name)) return { error: "unavailable" };
    const { args, error } = checkVoiceTool({ ...c, pdf: true }, call);
    if (error) return { error };
    const queue = queues.get(pane) || { page: pane.page, tasks: [] };
    if (call.name === "turn_pdf_pages") queue.page += args.delta;
    else if (call.name === "go_to_pdf_page") queue.page = args.page;
    if (queue.page < 1 || queue.page > pane.pages || args.page > pane.pages) {
      return { error: "invalid", summary: "No action taken. PDF window " + pane.number + " has " + pane.pages + " pages." };
    }
    if (call.name === "turn_pdf_pages") queue.tasks.push({ name: "go_to_pdf_page", arguments: JSON.stringify({ page: queue.page }) });
    else if ((call.name === "translate_pdf" && args.mode === "page") || (call.name === "read_pdf_page" && !args.page)) {
      queue.tasks.push({ ...call, arguments: JSON.stringify({ ...args, page: queue.page }) });
    } else queue.tasks.push(call);
    queues.set(pane, queue);
  }
  const fresh = (pane) => {
    const now = context();
    return !signal.aborted && c.scope === now.scope && now.policy?.id === c.policy?.id && now.policy?.revision === c.policy?.revision
      && validMount(pane, capturePanes(now.workspace));
  };
  const run = async (pane) => {
    const pdf = (command) => fresh(pane) ? runVoiceReader(pane.mount.handle, command) : { error: "unavailable" };
    const bound = () => ({ ...context(), pdf });
    let result;
    for (const call of queues.get(pane).tasks) {
      if (!fresh(pane)) return { error: "unavailable" };
      result = await runVoiceTool(bound(), call, signal, bound);
      if (result.error) return result;
      if (call.name === "go_to_pdf_page" && result.page !== JSON.parse(call.arguments).page) return { error: "invalid" };
    }
    return result;
  };
  c.markPanes?.(targets);
  // A modal confirmation has a single owner. Keep such commands serial.
  const parallel = plan.steps.every(({ call }) => ["go_to_pdf_page", "turn_pdf_pages", "scroll_pdf", "zoom_pdf"].includes(call.name))
    && c.permission("show") === "allow";
  const results = parallel ? await Promise.all(targets.map(run)) : [];
  if (!parallel) for (const pane of targets) results.push(await run(pane));
  const error = results.find((r) => r.error)?.error;
  const summary = results.map((r, i) => "Window " + targets[i].number + ": " + readerResult(r)).join(" ");
  if (plan.compare && !error) {
    const mounted = capturePanes(context().workspace);
    const verified = targets.map((p) => mounted.find((item) => item.mount === p.mount && item.group === p.group));
    if (verified.some((p, i) => !p || (results[i].page && p.page !== results[i].page))) {
      return { error: "unavailable", summary: "The requested PDF pages were not both visible. No comparison was sent." };
    }
    return { summary, verified };
  }
  return { error, summary, excerpt: results.some((r) => r.text) };
}
