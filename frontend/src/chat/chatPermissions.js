import { T } from "../shared/i18n/i18n.js";
import { PERMISSION_KEYS, forExtensions, permGroup, permState, permStates, toolsForKind } from "./chatSettings.js";

// What a conversation decided for itself, kept in this browser per account
// and conversation (named by its first message's id) and sent with each of
// its requests. A new chat, or another conversation opened from history,
// decides afresh. Three decisions live here:
//
// - "Allow in this chat" on an approval card: those permissions ride as
//   `granted` and run without asking again.
// - The mode picker, its individual settings and confirmed voice requests
//   all write the same explicit rules. Only these cover a Live edit.
// - "Don't wait in this chat" when skipping a blocked paper: `paper_wait`
//   goes false, so a later blocked fetch leaves its card under the reply
//   instead of holding the reply open (chat/FetchHandoffCards.jsx).
export const GRANTS_KEY = "gamma-ai-chat-grants";
const MAX_CONVERSATIONS = 100;

export const conversationId = (messages) => (messages || []).find((m) => m?.id)?.id || "";
const slot = (user, conversation) => `${user || ""}\n${conversation}`;

export function grantsIn(store, user, conversation) {
  const perms = conversation ? store?.[slot(user, conversation)]?.perms : null;
  return Array.isArray(perms) ? perms.filter((p) => typeof p === "string") : [];
}

// "auto" is a refinement of Ask. The server classifies an addition from
// the real tool and arguments, including for a Live card.
const reviewed = new Set(["block_edit", "comment", "draw"]);
export const chatStates = (key) => reviewed.has(key) ? ["allow", "auto", "ask", "off"] : permStates(key);
export const CHAT_MODES = {
  ask: { label: T("Ask"), hint: T("Ask before every change, even in Reviewing.") },
  auto: { label: T("Auto review"), hint: T("Allow new notes, additions to note text, highlights, drawings and text boxes. Ask before other changes.") },
  full: { label: T("Full access"), hint: T("Run enabled Gamma tools without asking, including edits and deletions.") },
};

export function chatRulesIn(store, user, conversation) {
  const rules = conversation && store?.[slot(user, conversation)]?.rules;
  return Object.fromEntries(PERMISSION_KEYS.filter((key) => chatStates(key).includes(rules?.[key]))
    .map((key) => [key, rules[key]]));
}

export function withChatRules(store, user, conversation, rule, now = Date.now()) {
  if (rule.mode === "reset") return withoutGrants(store, user, conversation);
  const rules = rule.preset ? {} : chatRulesIn(store, user, conversation);
  const changed = new Set();
  for (const { keys, mode } of rule.changes ?? [rule]) {
    if (!Array.isArray(keys) || !keys.length) return store;
    for (const key of keys) {
      if (changed.has(key) || !PERMISSION_KEYS.includes(key)) return store;
      if (mode === "inherit") delete rules[key];
      else if (chatStates(key).includes(mode)) rules[key] = mode;
      else return store;
      changed.add(key);
    }
  }
  if (!changed.size) return store;
  const perms = rule.preset ? [] : grantsIn(store, user, conversation).filter((key) => !changed.has(key));
  if (!perms.length && !Object.keys(rules).length) return withoutGrants(store, user, conversation);
  return decided(store, user, conversation, { rules, perms }, now);
}

export function chatPermissions(base, rules) {
  const effective = { ...base };
  for (const [key, state] of Object.entries(rules)) {
    if (permState(base, key) !== "off") effective[key] = state === "auto" ? "ask" : state;
  }
  return effective;
}

// The agent may request a title lookup. Search and Show still go through
// their own approval gates, and the match never expands the chat's scope.
export const canOpenLibraryPaper = (permissions) =>
  permState(permissions, "search") !== "off" && permState(permissions, "show") !== "off";

// Snapshot the enabled keys at the time of consent. A tool added later or
// switched on later in Settings does not inherit a previous Full access.
// Presets replace individual choices and grants. They cannot turn on an
// extension action, a journal sign-in or a globally disabled tool.
function modeRules(preset, keys) {
  const rules = {};
  // Without a reviewable tool, selecting Auto would silently select Ask.
  if (preset === "auto" && !keys.some((key) => reviewed.has(key))) return rules;
  for (const key of keys) {
    if (preset === "full") {
      if (!forExtensions(key) && key !== "publisher_cookies") rules[key] = "allow";
    } else if (permGroup(key) === "edit") {
      rules[key] = preset === "auto" && reviewed.has(key) ? "auto" : "ask";
    }
  }
  return rules;
}

// The UI, the request body and Live use one resolution of Settings, the
// approval card's grants and explicit overrides for this conversation.
export function chatPolicy(kind, base, store, user, conversation) {
  const keys = toolsForKind(kind);
  const enabled = keys.filter((key) => permState(base, key) !== "off");
  const rules = chatRulesIn(store, user, conversation);
  const permissions = chatPermissions(base, rules);
  const granted = grantsIn(store, user, conversation).filter((key) => enabled.includes(key)
    && !rules[key] && permState(permissions, key) === "ask");
  const overrides = Object.keys(rules);
  const review = Object.fromEntries(overrides.filter((key) => enabled.includes(key)
    && (rules[key] === "auto" || rules[key] === "ask")).map((key) => [key, rules[key]]));
  // A spoken request can outlive the call. Only explicit Allow decisions
  // on this conversation's enabled built-in edits travel with that request.
  const voiceAllowed = enabled.filter((key) => rules[key] === "allow" && permGroup(key) === "edit" && !forExtensions(key));
  const mode = granted.length ? "custom" : !overrides.length ? "default" : Object.keys(CHAT_MODES).find((preset) => {
    const expected = modeRules(preset, enabled);
    return Object.keys(expected).length === overrides.length && overrides.every((key) => expected[key] === rules[key]);
  }) || "custom";
  const accepts = (key, state) => enabled.includes(key) && chatStates(key).includes(state);
  function prepare(rule) {
    if (rule.mode === "reset") return rule;
    if (rule.preset) {
      if (!Object.hasOwn(CHAT_MODES, rule.preset)) return null;
      const changes = Object.entries(modeRules(rule.preset, enabled)).map(([key, mode]) => ({ keys: [key], mode }));
      return changes.length ? { ...rule, changes } : null;
    }
    return (rule.changes ?? [rule]).every(({ keys, mode }) => keys?.length && keys.every((key) =>
      mode === "inherit" ? keysForReset.includes(key) : accepts(key, mode))) ? rule : null;
  }
  const keysForReset = [...overrides, ...granted];
  return {
    id: slot(user, conversation), kind, mode, rules, granted, voiceAllowed, accepts, prepare,
    revision: JSON.stringify([kind, permissions, rules, granted]),
    state: (key) => granted.includes(key) ? "allow" : permState(permissions, key),
    body: { permissions, granted, ...(Object.keys(review).length && { chat_review: review }),
      paper_wait: waitsForPapers(store, user, conversation) },
  };
}

export function ruleDecision(mode, card) {
  if (mode === "off") return "deny";
  return mode === "allow" || (mode === "auto" && card.addition === true) ? "once" : "";
}

// Whether this conversation asked not to wait for blocked papers.
export function waitsForPapers(store, user, conversation) {
  return !(conversation && store?.[slot(user, conversation)]?.noWait);
}

// The store with one more decision recorded for the conversation, keeping
// only the most recently used ones.
function decided(store, user, conversation, change, now) {
  if (!conversation) return store || {};
  const key = slot(user, conversation);
  const entries = Object.entries({ ...(store || {}),
    [key]: { ...(store?.[key] || {}), ...change, at: now } })
    .sort(([, a], [, b]) => (b?.at || 0) - (a?.at || 0)).slice(0, MAX_CONVERSATIONS);
  return Object.fromEntries(entries);
}

export function withGrant(store, user, conversation, perm, now = Date.now()) {
  if (!perm) return store || {};
  const rules = chatRulesIn(store, user, conversation);
  const change = { perms: [...new Set([...grantsIn(store, user, conversation), perm])] };
  if (rules[perm] === "ask" || rules[perm] === "auto") {
    delete rules[perm];
    change.rules = rules;
  }
  return decided(store, user, conversation, change, now);
}

export function withoutPaperWait(store, user, conversation, now = Date.now()) {
  return decided(store, user, conversation, { noWait: true }, now);
}

export function withoutGrants(store, user, conversation) {
  const next = { ...(store || {}) };
  const key = slot(user, conversation);
  const { perms: _perms, rules: _rules, ...other } = next[key] || {};
  if (other.noWait) next[key] = other;
  else delete next[key];
  return next;
}

export function readGrants(storage = globalThis.localStorage) {
  try {
    const value = JSON.parse(storage?.getItem(GRANTS_KEY) || "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}

export function writeGrants(store, storage = globalThis.localStorage) {
  try {
    if (!storage) return false;
    storage.setItem(GRANTS_KEY, JSON.stringify(store));
    return true;
  } catch { return false; }
}
