import { groupsOf } from "../workspace/tabLayout.js";
import { runVoiceReader } from "../pdf/voiceReader.js";
import { spokenNumber } from "./voiceCommands.js";

// Only visible, loaded PDF viewers participate. A mount is a capability
// local to this tab. It is never serialized into a tool call or model input.
export function capturePanes(workspace) {
  if (!workspace) return [];
  const { readers, layout, pages } = workspace;
  const groups = groupsOf(layout);
  const panes = [];
  for (const mount of readers.mounted.values()) {
    const node = mount.viewerRef.current;
    if (!node?.isConnected || node.closest("[inert], [hidden]")) continue;
    const group = groups.find((g) => g.active === mount.pageId);
    if (!group || (layout.maximized && group.id !== layout.active)) continue;
    const { left, right, top, bottom } = node.getBoundingClientRect();
    if (left >= right || top >= bottom) continue;
    const state = runVoiceReader(mount.handle, { type: "status" });
    if (!state?.page) continue;
    panes.push({ mount, page: state.page, pages: state.pages, group: group.id,
      title: pages.get(mount.pageId)?.content || "", left, right, top, bottom, order: groups.indexOf(group) });
  }
  panes.sort((a, b) => a.order - b.order);
  return panes.map((pane, i) => ({ ...pane, number: i + 1 }));
}

export function samePanes(before, after) {
  return before?.length === after.length && after.every((p, i) => {
    const b = before[i];
    return b.mount === p.mount && b.group === p.group && b.page === p.page
      && b.left === p.left && b.right === p.right && b.top === p.top && b.bottom === p.bottom;
  });
}

// A tall pane beside a stack shares a row with both panes in the stack.
// Comparing centres alone would arbitrarily pick one of those two.
function spatial(panes, x, y) {
  const overlap = (a, b, lo, hi) => Math.min(a[hi], b[hi]) > Math.max(a[lo], b[lo]);
  const edge = (pane, axis, dir) => {
    if (!dir) return true;
    const [lo, hi, start, end] = axis === "x" ? ["left", "right", "top", "bottom"] : ["top", "bottom", "left", "right"];
    const row = panes.filter((p) => p !== pane && overlap(pane, p, start, end));
    const earlier = row.some((p) => p[hi] <= pane[lo]);
    const later = row.some((p) => pane[hi] <= p[lo]);
    if (dir === "middle") return earlier && later;
    return dir === lo ? !earlier && later : earlier && !later;
  };
  return panes.filter((p) => edge(p, "x", x) && edge(p, "y", y));
}

const key = (text) => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const directions = {
  左: "left", 左边: "left", 左侧: "left", 左面: "left", 右: "right", 右边: "right", 右侧: "right", 右面: "right",
  上: "top", 上边: "top", 上面: "top", 下: "bottom", 下边: "bottom", 下面: "bottom", 中间: "middle", 中央: "middle",
};

// Parse a reference, never an arbitrary substring of the caller's command.
// 'right' is meaningful only in this snapshot, never an execution address.
export function paneReference(words, panes, previous) {
  const text = words.trim().toLowerCase().replace(/^(?:the |第(?=\d+号))/, "")
    .replace(/(?:的?(?:这篇|那篇|那个|这个)?(?:窗口|窗格|分屏|论文|文章|文档|pdf)| (?:pane|window|paper|pdf))$/i, "").trim();
  if (/^(?:两边|左右两边|两篇|这两篇|两个|这两个|both)(?:都)?$/.test(text)) {
    return { matches: panes, many: true, count: 2 };
  }
  if (/^(?:全部|所有|所有的|all)(?:都)?$/.test(text)) return { matches: panes, many: true };
  if (/^(?:当前|这篇|这个|current|active)$/.test(text)) return { matches: panes.filter((p) => p.mount.primary) };
  if (/^(?:刚才(?:的|那篇)?|刚刚那篇|上一个|上一篇|那篇|previous|that)$/.test(text)) {
    // A fresh utterance can refer to a document that became a reference
    // pane during activation. Pending commands still require the old mount.
    return { matches: panes.filter(({ mount }) => mount.pageId === previous?.pageId
      && mount.fileId === previous.fileId && mount.url === previous.url) };
  }
  const numbered = /^(?:第|窗口|窗格|(?:window|pane) (?:number )?|#)?([零一二两三四五六七八九十\d]+|one|two|three|four|five|six|seven|eight|nine)(?:号|个|篇)?$/.exec(text);
  if (numbered) return { matches: panes.filter((p) => p.number === spokenNumber(numbered[1])) };
  const position = text.replace(/(?:角|方|的|那篇|这篇|那个|这个)+$/, "").replace(/[- ]/g, "");
  const axes = position.match(/(?:[左右上下](?:边|侧|面)?|中间|中央|left|right|middle|top|bottom)/g);
  if (axes && axes.join("") === position) {
    const parts = axes.map((p) => directions[p] || p);
    const horizontal = parts.filter((p) => ["left", "right", "middle"].includes(p));
    const vertical = parts.filter((p) => ["top", "bottom"].includes(p));
    if (horizontal.length <= 1 && vertical.length <= 1) return { matches: spatial(panes, horizontal[0], vertical[0]) };
  }
  const title = key(text.replace(/(?:那篇|这篇)$/, ""));
  if (!title) return null;
  const exact = panes.filter((p) => key(p.title) === title);
  if (exact.length) return { matches: exact };
  if (title.length >= 3) {
    const matches = panes.filter((p) => key(p.title).includes(title));
    if (matches.length) return { matches };
  }
  return null;
}

export function uniquePanes(ref) {
  return !!ref?.matches.length && (ref.many ? !ref.count || ref.matches.length === ref.count : ref.matches.length === 1);
}
