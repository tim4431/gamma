// Only classify complete caller speech. Questions, quotes, acknowledgements,
// compound commands and requests for lasting permissions are not decisions.
export function voiceDecision(text) {
  if (typeof text !== "string") return "";
  const phrase = text.normalize("NFKC").toLowerCase().trim().replace(/[.!。]+$/, "").trimEnd().replace(/\s+/g, " ");
  const zh = phrase.replaceAll(" ", "");
  if (/^(?:请|我)?(?:拒绝|不允许|不同意|不批准|不要批准|别批准)(?:它|这一?[个次条项](?:操作|请求|任务|命令)?)?$/.test(zh)
    || /^(?:deny|reject|decline|do not (?:allow|approve)|don['’]t (?:allow|approve))(?: it| this(?: (?:request|action|command|task))?)?$/.test(phrase)) return "deny";
  if (/^(?:请|我)?(?:批准|允许|同意)(?:它|一次|这一?[个次条项](?:操作|请求|任务|命令)?)?$/.test(zh)
    || /^(?:approve|i approve|allow)(?: once| it| this(?: (?:request|action|command|task|time))?)?$/.test(phrase)) return "once";
  return "";
}

// A decision belongs to the specific card that was waiting when the caller
// started speaking. Never keep an early "approve" for the next operation.
export function voiceApprovals(decideApproval) {
  const seen = new Set();
  let chat, reader;
  return {
    progress({ approval, action }, at) {
      if (action) chat = null;
      if (typeof approval?.id !== "string" || !approval.id || seen.has(approval.id)) return;
      seen.add(approval.id);
      const until = Number.isFinite(approval.timeout) ? at + approval.timeout * 1000 : Infinity;
      chat = { at, until, decide: (decision) => decideApproval(approval.id, decision) };
    },
    finish() { chat = null; },
    reader(card, at) {
      const current = { at, until: Infinity, decide: card.decide };
      reader = current;
      return () => { if (reader === current) reader = null; };
    },
    pending: () => !!(reader || chat),
    target: () => reader && chat ? null : reader || chat,
    async answer(decision, start) {
      if ((decision !== "once" && decision !== "deny") || (reader && chat)) return false;
      const current = reader || chat;
      if (!current || current.busy || !Number.isFinite(start) || !Number.isFinite(current.at)
        || start < current.at || start >= current.until) return false;
      current.busy = true;
      try {
        if (!await current.decide(decision)) return false;
        // The action or next prompt can arrive before the HTTP response.
        if (chat === current) chat = null;
        if (reader === current) reader = null;
        return true;
      } finally {
        current.busy = false;
      }
    },
  };
}
