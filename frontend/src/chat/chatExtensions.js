// Extensions in the chat (docs/dev/ai_tools.md): one attached from the "@"
// picker stays in the composer for the messages after it, and the assistant
// may use its chat actions. These are the pure pieces. An extension is
// {id, name, icon, actions: [{id, title, changes}]} (extensions/
// useExtensions.js chatExtensions); an attached one, in the composer and as
// a sent message records it (`contextExtensions`), {id, title, icon}.
import { permState } from "./chatSettings.js";

// How many the API takes with a message (AIChatRequest.extensions).
export const MAX_CHAT_EXTENSIONS = 3;

export const attachmentOf = ({ id, name, icon }) => ({ id, title: name, icon });

// Whether a chat with these tool permissions offers any of its actions.
export const canUse = (extension, permissions) => extension.actions
  .some((action) => permState(permissions, action.changes ? "extension_act" : "extension_read") !== "off");

// The extensions a word of whose name begins with the picker's query, the
// ones whose whole name does first. A script written without spaces matches
// anywhere, since it has no word starts to go by.
const inWord = /[\p{Script=Latin}\p{N}]/u;
export function rankExtensions(extensions, query = "") {
  const q = query.trim().toLowerCase();
  if (!q) return extensions;
  const found = extensions.filter(({ name }) => {
    const text = name.toLowerCase();
    for (let at = text.indexOf(q); at >= 0; at = text.indexOf(q, at + 1)) {
      if (!at || !inWord.test(text[at - 1])) return true;
    }
    return false;
  });
  const first = ({ name }) => name.toLowerCase().startsWith(q);
  return [...found.filter(first), ...found.filter((extension) => !first(extension))];
}

// `attached` with the extensions picked for a message not sent yet, which
// a conversation read meanwhile must not drop: the draft names them.
export function withPicked(attached, picked) {
  const others = attached.filter(({ id }) => !picked.some((own) => own.id === id));
  return [...others.slice(0, MAX_CHAT_EXTENSIONS - picked.length), ...picked];
}

// What a saved question brings back to the composer: its own extensions in
// a personal workspace. A shared one's messages don't say who wrote them,
// and another member's must not attach an extension of this account, so
// there only what is attached already (`attached`) stays.
export function savedExtensions(message, { personal, attached = [] }) {
  const saved = (message?.contextExtensions || []).slice(0, MAX_CHAT_EXTENSIONS);
  return personal ? saved : saved.filter(({ id }) => attached.some((own) => own.id === id));
}
