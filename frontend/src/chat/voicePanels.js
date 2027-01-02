const panels = new Map([
  ["目录", "outline"], ["大纲", "outline"], ["outline", "outline"], ["table of contents", "outline"],
  ["高亮", "highlights"], ["highlights", "highlights"], ["评论", "comments"], ["comments", "comments"],
  ["文件", "files"], ["files", "files"], ["笔记", "notes"], ["notes", "notes"],
  ["聊天", "chat"], ["ai聊天", "chat"], ["chat", "chat"], ["ai chat", "chat"],
]);

// Only whole commands can control a panel. "Open the note about X" still
// needs a lookup, and "highlight the selection" isn't a panel operation.
function panelCommand(zh, en, menusOnly = false) {
  const call = (panel, action = "show") => ({ name: "control_panel", arguments: JSON.stringify({ panel, action }) });
  if (/^(?:打开|显示)设置$/.test(zh) || en === "open settings") return call("settings");
  if (/^(?:打开)?全局搜索$/.test(zh) || /^open (?:global )?search$/.test(en)) return call("search");
  if (menusOnly) return null;
  const match = /^(打开|显示|展开|隐藏|收起|关闭)(.+?)(?:面板|窗口|栏)?$/.exec(zh)
    || /^(show|open|hide|close) (?:the )?(.+?)(?: panel| window)?$/.exec(en);
  const panel = match && panels.get(match[2]);
  if (!panel) return null;
  return call(panel, /^(?:隐藏|收起|关闭|hide|close)$/.test(match[1]) ? "hide" : "show");
}

// Keep the transcript, note contents and block IDs out of Live.
export function panelCall(text, recent, { menusOnly = false } = {}) {
  const words = text.normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ").replace(/[.!。]+$/, "").trimEnd();
  const zh = words.replaceAll(" ", "").replace(/^(?:请你?|麻烦你?)?(?:帮我|给我)?/, "");
  const en = words.replace(/^(?:(?:can|could|would) you )?(?:please )?/, "");
  if (menusOnly) return panelCommand(zh, en, true);
  const call = (panel, focus) => ({ name: "show_panel", arguments: JSON.stringify({ panel, focus }) });
  if (/^(?:打开|显示|展开|回到|返回|切回|切换到)(?:ai)?(?:聊天|对话|chat)(?:面板|记录|窗口|框|栏)?$/.test(zh)
      || /^(?:show|open|go back to|switch to) (?:the )?(?:ai )?chat(?: panel| window| history)?$/.test(en)) return call("chat");
  if (/^(?:打开|显示|展开|回到|返回|切回|切换到)笔记(?:面板|窗口|栏|列表)$/.test(zh)
      || /^(?:open|show|expand|switch to) (?:the |my )?notes(?: panel| window)?$/.test(en)) return call("notes");
  const note = /^(?:打开|展开|显示|查看|看看)(?:一下)?((?:你)?(?:刚才|刚刚|刚)(?:你)?(?:写|保存|加|做|创建)?的?|[那这]条)?笔记(?:给我看[看下]?|让我看看|吧)?$/.exec(zh)
    || /^(?:open|show)(?: me)? (?:the |my )?(last |latest |that |this )?note$/.exec(en);
  // A particular note with no known target still needs Chat to locate it.
  if (!note) return panelCommand(zh, en);
  if (note[1] && !recent) return null;
  return call("notes", recent ? "recent" : undefined);
}

// Only an unambiguous, successful action of the last completed reply.
// Generated links and model-proposed IDs cannot select a block.
export function recentNote(messages, pageId) {
  const reply = messages.findLast((m) => m.role === "ai" && !m.partial && !m.error);
  const ids = new Set();
  for (const a of reply?.actions || []) {
    if (a.page_id !== pageId || a.error || a.declined || a.noop || a.reverted || a.change_state === "undone") continue;
    if (a.tool === "create_block" && a.block_ids?.length > 1) return null;
    if (a.block_id && ["create_block", "edit_block", "highlight"].includes(a.tool)) ids.add(a.block_id);
  }
  return ids.size === 1 ? [...ids][0] : null;
}

// Use the same bottom-follow state as wheel and touch. Disengage it
// synchronously, before another streamed delta can pull the view back.
export function scrollTranscript(box, stick, { direction, screens = 1 }) {
  if (!box?.clientHeight || box.closest("[inert]")) return { error: "unavailable" };
  const up = direction === "up" || direction === "top";
  const start = box.scrollTop, end = Math.max(0, box.scrollHeight - box.clientHeight);
  const delta = (up ? -1 : 1) * Math.round(screens * box.clientHeight);
  const to = direction === "top" ? 0 : direction === "bottom" ? end : Math.min(end, Math.max(0, start + delta));
  stick.current = !up && end - to < 2;
  box.scrollTop = to;
  return { chatScroll: up ? "up" : "down", boundary: Math.abs(start - box.scrollTop) < 1 };
}
