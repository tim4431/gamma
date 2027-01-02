// Named one-time decisions must agree with the exact waiting tool, even
// when two tools such as editing and deleting share one permission.
const namedActions = {
  edit_block: /^(?:编辑笔记|修改笔记|笔记修改|笔记编辑|note edit)$/,
  create_block: /^(?:新增笔记|添加笔记|创建笔记|新建笔记|new note)$/,
  delete_block: /^(?:删除笔记|笔记删除|note deletion)$/,
  draw: /^(?:绘图|画图|画画|drawing)$/,
  highlight: /^(?:高亮|标注|highlight)$/,
  comment: /^(?:评论|批注|comment)$/,
};

// Only classify complete caller speech. Questions, quotes, acknowledgements,
// compound commands and requests for lasting permissions are not decisions.
export function voiceDecision(text, card) {
  if (typeof text !== "string") return "";
  const phrase = text.normalize("NFKC").toLowerCase().trim().replace(/[.!。]+$/, "").trimEnd().replace(/\s+/g, " ");
  const zh = phrase.replaceAll(" ", "").replace(/^(?:好[的吧]?,?|那就|请你?|我)/, "");
  const en = phrase.replace(/^(?:ok(?:ay)?,? |please )/, "");
  if (card?.id && Object.hasOwn(namedActions, card.tool)) {
    const named = /^(?:只|就)?(批准|允许|同意|拒绝|不批准)(?:当前)?这(?:一)?(?:项|次|条|个)的?(.+)$/.exec(zh)
      || /^(approve|allow|deny|reject) (?:just )?this (.+)$/.exec(en);
    if (named && namedActions[card.tool].test(named[2])) {
      return /^(?:拒绝|不批准|deny|reject)$/.test(named[1]) ? "deny" : "once";
    }
  }
  if (/^(?:拒绝|不允许|不同意|不批准|不要批准|别批准)(?:它|这一?[个次条项](?:操作|请求|任务|命令|修改|改动)?)?$/.test(zh)
    || /^(?:这|当前这?)一?[个次条项](?:操作|请求|任务|命令|修改|改动)?(?:拒绝|不允许|不同意|不批准)$/.test(zh)
    || /^(?:deny|reject|decline|do not (?:allow|approve)|don['’]t (?:allow|approve))(?: it| this(?: (?:request|action|command|task|change))?)?$/.test(en)) return "deny";
  if (/^(?:只|就)?(?:批准|允许|同意)(?:它|一次|(?:当前)?这一?[个次条项](?:操作|请求|任务|命令|修改|改动)?)?$/.test(zh)
    || /^(?:只|就)批这一?[个次条项]$/.test(zh)
    || /^(?:这|当前这?)一?[个次条项](?:操作|请求|任务|命令|修改|改动)?(?:我|可以)?(?:批准|允许|同意|通过)$/.test(zh)
    || /^(?:approve|i approve|allow)(?: once| it| (?:just )?this(?: (?:request|action|command|task|time|change))?)?$/.test(en)) return "once";
  return "";
}

// A decision belongs to the specific card that was waiting when the caller
// started speaking. Never keep an early "approve" for the next operation.
export function voiceApprovals(decideApproval) {
  const seen = new Set();
  // An idle card slot has one stable identity before and after a reply.
  let chat = null, reader = null;
  return {
    progress({ approval, action }, at) {
      if (action) chat = null;
      if (typeof approval?.id !== "string" || !approval.id || seen.has(approval.id)) return;
      seen.add(approval.id);
      const until = Number.isFinite(approval.timeout) ? at + approval.timeout * 1000 : Infinity;
      const { id, perm, tool } = approval;
      chat = { at, until, id, perm, tool, addition: approval.addition === true, decide: (decision) => decideApproval(id, decision) };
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
