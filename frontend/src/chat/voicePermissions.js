// A draft can describe a change. Only a separate caller confirmation
// bound to that draft, conversation and pending card can apply it.
import { t, tn } from "../shared/i18n/i18n.js";
import { CHAT_MODES } from "./chatPermissions.js";
import { PERMISSION_KEYS, forExtensions, permStates } from "./chatSettings.js";
import { permissionText } from "./toolCatalog.js";
import { spokenNumber } from "./voiceCommands.js";

const groups = {
  block_edit: /^(?:(?:编辑|修改|写入?|增删改|改)笔记块?|笔记块?(?:编辑|修改)|note edits?|editing notes?|edit notes?|edit note blocks)$/,
  comment: /^(?:评论|批注|高亮|标注|comments?|commenting|highlights?|highlighting)$/,
  draw: /^(?:画图|画画|绘图|在页面上绘图|作图|draw|drawings?|draw on pages)$/,
  block_read: /^(?:读(?:取)?笔记块?|阅读笔记|read notes?|read note blocks)$/,
  read: /^(?:读(?:取)?(?:页面|pdf)|阅读页面|read pages?|read pdfs?)$/,
  view: /^(?:查看页面|查看图片|看图|view pages?)$/,
  show: /^(?:(?:打开|显示|跳转)页面|show pages?|open pages?)$/,
  search: /^(?:搜(?:索)?(?:文库|资料库|library)|文库搜索|search (?:the )?library|library search)$/,
  web_search: /^(?:联网搜索|网络搜索|网上搜索|搜索网络|联网检索|web search|search online|search the web)$/,
  web_read: /^(?:获取文档|读取网页|抓取网页|fetch documents|read web pages)$/,
  save: /^(?:保存论文|save papers?)$/,
  list: /^(?:列出页面|list pages)$/,
  create: /^(?:创建页面|新建页面|create pages)$/,
  rename: /^(?:重命名页面|修改页面标题|rename pages)$/,
  move: /^(?:移动页面|move pages)$/,
  restore: /^(?:恢复页面|restore pages)$/,
  delete: /^(?:删除页面|delete pages)$/,
  organize: /^(?:整理文件夹|整理标签|organize folders|organize labels)$/,
  organize_delete: /^(?:删除文件夹|删除标签|delete folders|delete labels)$/,
};

// Use the actual chat catalogue, independent of the offline vocabulary.
// Only built-in settings with an approval state can be named in a draft.
export const voicePermissionKeys = (policy) => PERMISSION_KEYS.filter((key) =>
  !forExtensions(key) && permStates(key).includes("ask") && policy?.accepts(key, "allow"));

// Convert a model suggestion to exactly the same proposal as the picker
// and offline parser. Do not copy model-supplied rule fields into policy.
export function permissionDraft(args, offered, card) {
  if (!args || typeof args !== "object" || Array.isArray(args)) return null;
  const { scope, preset, changes, count } = args;
  if (scope !== "chat" && scope !== "reply") return null;
  if (Object.hasOwn(args, "preset")) {
    if (scope !== "chat" || Object.keys(args).length !== 2 || typeof preset !== "string") return null;
    if (preset === "reset") return { scope, mode: "reset", keys: [] };
    return Object.hasOwn(CHAT_MODES, preset) ? { scope, preset } : null;
  }
  const counted = Object.hasOwn(args, "count");
  if (!Array.isArray(changes) || !changes.length || Object.keys(args).length !== (counted ? 3 : 2)
    || (counted && (scope !== "reply" || !Number.isSafeInteger(count) || count < 1))) return null;

  const keys = new Set(), rules = [];
  for (const change of changes) {
    if (!change || Object.keys(change).length !== 2) return null;
    const { key, mode } = change;
    if (mode !== "allow" && (scope === "reply" || !["ask", "auto", "off"].includes(mode))) return null;
    if (scope === "reply" && key === "current" && changes.length === 1 && card?.id && offered.includes(card.perm)) {
      return { scope, mode, keys: [card.perm], tool: card.tool, ...(counted && { count }) };
    }
    if (!offered.includes(key) || keys.has(key)) return null;
    keys.add(key);
    rules.push({ mode, keys: [key] });
  }
  return scope === "chat" ? { scope, changes: rules }
    : { scope, mode: "allow", keys: [...keys], ...(counted && { count }) };
}

function words(text) {
  return text.normalize("NFKC").toLowerCase().trim().replace(/[.!。]+$/, "").trimEnd()
    .replace(/\s+/g, " ").replace(/(?<=\p{Script=Han}) | (?=\p{Script=Han})/gu, "")
    .replace(/^(?:好[的吧]?,?)?(?:请你?|麻烦你?)?(?:帮我|给我)?(?:把|将)?/, "").replace(/^please /, "");
}

export function permissionResponse(text) {
  const phrase = words(text);
  if (/^(?:确认(?:设置|授权|权限|权限设置)|confirm (?:permissions|settings))$/.test(phrase)) return "confirm";
  if (/^(?:取消(?:设置|授权设置|权限设置)|cancel (?:permissions|settings))$/.test(phrase)) return "cancel";
  if (/^(?:(?:停止|取消|撤销)批量(?:批准|授权|审批)|(?:stop|cancel) batch approvals?)$/.test(phrase)) return "stopBatch";
  return "";
}

const chatScope = /(?:在|对|给|为)?(?:整个|仅限|只在)?(?:本次|这次|这个|当前(?:这个)?|这条|这场|该|本)(?:ai ?)?(?:chat|对话|聊天|会话)(?:窗口)?(?:中|里|内)?的?|\b(?:in|for) (?:this|the current) (?:ai )?(?:chat|conversation|session)\b/;
const replyScope = /(?:在|对|给|仅限|只在)?(?:本次|这次|这轮|本轮|这个|当前|该|本)(?:任务|回答|回复|操作)(?:中|里|内)?的?|\b(?:in|for) (?:this|the current) (?:task|reply|response)\b/;
const countScope = /(?:接下来|下面|后面|这|前|以下|之后)?(?:的)?([一二两三四五六七八九十\d]+)(?:次|个|条|项)(?:的)?|\b(?:the )?(?:next|these) (\w+)(?: actions?| operations?| requests?)?\b/;
const batch = /(?:批量|所有|全部|剩余|剩下|接下来|后面|之后|后续|这些|这几[项个条次])(?:的)?|\b(?:all|the rest|remaining)\b/;
const modes = {
  auto: /自动审核|自动审查|\bauto review\b/,
  ask: /(?:每次|逐次|逐项|先)?都?询问(?:我)?|每次都?问我|\bask (?:first|every time|each time)(?: for)?\b/,
  off: /禁用|关闭|禁止|\b(?:disable|turn off|off)\b/,
  allow: /我?(?:允许|批准|授权|同意|放行|通过审批)你?|\b(?:allow|approve)\b/,
};

// Each clause needs a single explicit state. When there is more than one
// clause, every clause must name its groups and each group occurs once.
function setting(phrase, card) {
  const mode = Object.keys(modes).find((key) => modes[key].test(phrase));
  if (!mode) return null;
  const names = phrase.replace(modes[mode], " ").replace(batch, " ")
    .replace(/(?:统一)?(?:设(?:置)?为|改成|调为|设置成)|\b(?:set|to)\b/g, " ")
    .replace(/(?:统一|都|自动|直接|权限|一律|一并|把|将)/g, "").replace(/^对/, "")
    .replace(/\s+/g, " ").replace(/(?<=\p{Script=Han}) | (?=\p{Script=Han})/gu, "").trim()
    .replace(/^[,、。]|[,、。]$/g, "").trim();
  if (!names || /^(?:这类(?:操作|修改|请求)?|同类(?:操作|修改|请求)|修改|改动|编辑|操作|请求|内容|changes?|edits?|this action)$/.test(names)) {
    if (!card?.id || !Object.hasOwn(groups, card.perm)) return null;
    if (/修改|改动|编辑|changes?|edits?/.test(names) && card.perm !== "block_edit") return null;
    return { mode, keys: [card.perm], tool: card.tool };
  }
  const keys = names.split(/\s*(?:以及|和|跟|与|还有|[,、]|\band\b)\s*/)
    .map((name) => Object.keys(groups).find((key) => groups[key].test(name)));
  return keys.every(Boolean) ? { mode, keys: [...new Set(keys)] } : null;
}

function mixedSettings(phrase) {
  const clauses = phrase.split(/\s*(?:[,。;]|并且|然后|\band\b)\s*/);
  const changes = [], used = new Set();
  const hasMode = (s) => Object.values(modes).some((pattern) => pattern.test(s));
  let pending = "";
  for (const clause of clauses) {
    if (!clause) return null;
    if (pending && hasMode(pending) && hasMode(clause)) {
      changes.push(setting(pending));
      pending = "";
    }
    pending = pending ? pending + "、" + clause : clause;
  }
  changes.push(setting(pending));
  if (changes.length < 2) return null;
  for (const change of changes) {
    if (!change || change.keys.some((key) => used.has(key))) return null;
    for (const key of change.keys) used.add(key);
  }
  return { scope: "chat", changes };
}

// Normalize "set this chat's permissions to …" and "set permissions for
// this chat to …" to the same explicit scope, including for failed parses.
function scopedWords(text) {
  return words(text).replace(/^(set|change|switch) (this|the current) ((?:ai )?(?:chat|session|conversation))(?:['’]s)? /, "$1 for $2 $3 ");
}

// A malformed permission instruction must not become a new chat edit.
export function permissionIntent(text) {
  const phrase = scopedWords(text);
  return (chatScope.test(phrase) || replyScope.test(phrase))
    && /允许|批准|权限|禁用|授权|询问|自动审核|完全访问|\b(?:allow|approve|permissions?|disable|ask first|auto review|full access)\b/.test(phrase)
    && !/[?？]|吗$|如何|怎么|能否|是否|什么|为什么|\b(?:can|how|what|why|whether)\b/.test(phrase);
}

// Only a complete, explicitly chat-scoped command can select a preset.
// The app expands it from the enabled tools and reads it back before use.
function chatMode(phrase) {
  // The subject can precede or follow the verb (权限改为 / 设置权限为).
  const name = phrase.replace(/^(?:权限(?:模式)?|模式|permissions?)\s*/, "")
    .replace(/^(?:切换|设置?|调整?|修改|更改|改|开启|打开|启用|使用|选择)(?:权限|模式|permissions?)?(?:到|为|成)?/, "")
    .replace(/^(?:set|switch|change|use|enable|turn on|select) (?:permissions? )?(?:to )?/, "")
    .replace(/(?:模式|权限| mode)$/, "").trim();
  if (/^(?:询问|每次询问|逐次询问|ask)$/.test(name)) return "ask";
  if (/^(?:自动审核|自动审查|auto review)$/.test(name)) return "auto";
  if (/^(?:完全访问|完整访问|full access)$/.test(name)) return "full";
  return "";
}

// A count includes the card on screen. If no category is named a batch
// applies only to the same tool in this reply. A conversation setting
// always uses the app's permission group, which we read back in full.
export function permissionRequest(text, card) {
  if (!text || text.length > 300) return null;
  let phrase = scopedWords(text);
  const chat = chatScope.test(phrase);
  if (chat) {
    phrase = phrase.replace(chatScope, " ").trim().replace(/\s+/g, " ").replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu, "");
    const preset = chatMode(phrase);
    if (preset) return { scope: "chat", preset };
    if (phrase.includes("权限")) phrase = phrase.replace(/打开(?!页面)|开启|启用/g, "允许");
    phrase = phrase.replace(/^(?:统一)?设置权限[,、:]?|^[:,]|,$/, "").trim();
  }
  if (chat && /^(?:(?:撤销|重置|取消|清除|恢复)(?:全部|所有|默认)?(?:权限|授权)(?:设置)?|恢复默认设置|(?:reset|revoke) (?:all )?permissions)$/.test(phrase)) {
    return { scope: "chat", mode: "reset", keys: [] };
  }
  const reply = replyScope.test(phrase);
  const number = countScope.exec(phrase);
  const count = number && spokenNumber(number[1] || number[2]);
  if ((chat && (reply || number)) || (number && !count)) return null;
  const many = batch.test(phrase) || /都(?:允许|批准|同意|放行)/.test(phrase);
  if (count === 1 && !reply && !many) return null;
  if (!chat && !reply && !number && !many && !card?.id) return null;
  phrase = phrase.replace(replyScope, " ").replace(countScope, " ").trim();
  const change = setting(phrase, card);
  if (!change) return chat ? mixedSettings(phrase) : null;
  const { mode, keys } = change;
  if (chat) return { scope: "chat", mode, keys };
  if (mode !== "allow" || (!reply && !number && !many && keys.length < 2)) return null;
  return { scope: "reply", ...change, ...(count && { count }) };
}

function describe(rule) {
  const names = rule.keys.map((key) => key === "block_edit" && rule.tool === "delete_block" ? t("Delete notes")
    : key === "block_edit" && !rule.tool
    ? t("Edit notes, including creating, moving and deleting them") : t(permissionText(key).label)).join(", ");
  return rule.mode === "reset" ? t("Reset this chat’s permissions to the defaults.")
    : rule.mode === "auto" ? t("Auto review additions only for {names}.", { names })
    : rule.mode === "ask" ? t("Ask each time for {names}.", { names })
    : rule.mode === "off" ? t("Turn off {names}.", { names })
    : rule.tool ? t("Allow the same action as the current one under {names}.", { names })
    : t("Allow {names}.", { names });
}

export function permissionSummary(rule, confirmed = false) {
  const scope = rule.scope === "chat" ? t("This chat, including typed and voice requests.")
    : t("This reply only, including any matching pending action.");
  const mode = CHAT_MODES[rule.preset];
  const change = mode ? [t("Switch to {mode}.", { mode: t(mode.label) }), t(mode.hint), t("This replaces individual settings in this chat.")].join(" ")
    : (rule.changes ?? [rule]).map(describe).join(" ");
  const limit = rule.count ? tn("At most {n} approval.", "At most {n} approvals.", rule.count) : "";
  return [scope, change, limit, !confirmed && t("Say “confirm settings” or “cancel settings”.")].filter(Boolean).join(" ");
}
