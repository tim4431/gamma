// One owner for conversation identity and local permission writes. The
// picker, a confirmed Live proposal and a card all target the same slot.
import { useEffect, useMemo, useRef, useState } from "react";
import { t } from "../shared/i18n/i18n.js";
import { getExpectedUser, makeId } from "../shared/lib/utils";
import { GRANTS_KEY, chatPolicy, conversationId, readGrants, withChatRules, withGrant,
  withoutPaperWait, writeGrants } from "./chatPermissions.js";

const changed = new EventTarget();

export function useChatPermissions({ session, chatKey, messages, kind, base, setStatus }) {
  const [store, setStore] = useState(readGrants);
  useEffect(() => {
    // A storage event reaches other tabs only. A second dock in this one
    // needs to hear the same change.
    const refresh = (event) => {
      if (!event.key || event.key === GRANTS_KEY) setStore(readGrants());
    };
    window.addEventListener("storage", refresh);
    changed.addEventListener("change", refresh);
    return () => {
      window.removeEventListener("storage", refresh);
      changed.removeEventListener("change", refresh);
    };
  }, []);

  const saved = conversationId(messages);
  const user = getExpectedUser();
  const id = saved || session.firstMessageId(chatKey);
  const policy = useMemo(() => chatPolicy(kind, base, store, user, id), [kind, base, store, user, id]);
  const current = useRef(policy);
  current.current = policy;

  function update(change) {
    const latest = readGrants();
    if (getExpectedUser() !== user || current.current.id !== policy.id || current.current.revision !== policy.revision
      || chatPolicy(kind, base, latest, user, id).revision !== policy.revision) {
      setStore(latest);
      setStatus(t("This chat or its permissions changed. Check the current settings and try again."));
      return false;
    }
    const next = change(latest);
    if (!next || next === latest || !writeGrants(next)) {
      setStatus(t("Couldn’t save this chat’s permissions in this browser."));
      return false;
    }
    changed.dispatchEvent(new Event("change"));
    return true;
  }

  return {
    ...policy,
    apply(rule) {
      const prepared = policy.prepare(rule);
      return !!prepared && update((latest) => withChatRules(latest, user, id, prepared));
    },
    grant: (key) => update((latest) => withGrant(latest, user, id, key)),
    neverWait: () => update((latest) => withoutPaperWait(latest, user, id)),
    messageId: (history) => !saved && !conversationId(history) ? id : makeId(),
    // Replacing the first user message starts a new conversation.
    request(history, live) {
      if (saved && !conversationId(history)) return { permissions: base, granted: [], paper_wait: true };
      return live && policy.voiceAllowed.length
        ? { ...policy.body, voice_allowed: policy.voiceAllowed } : policy.body;
    },
  };
}
