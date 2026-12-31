const numbers = ("zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen"
  + " fifteen sixteen seventeen eighteen nineteen twenty").split(" ");

// Keep short commands ("停", "上", "no") even when the room is quiet.
// Silence, punctuation and transcriber sound labels aren't interruptions.
export function hasWords(text, interrupting) {
  const phrase = text.normalize("NFKC").toLowerCase();
  if (!/[\p{L}\p{N}]/u.test(phrase)) return false;
  if (/^[[<(【]\s*(?:(?:background )?(?:noise|music|silence|breathing|inaudible)|背景音|底噪|噪音|噪声|杂音|音乐|静音|无声|听不清)\s*[\])>】][.。]*$/.test(phrase)) return false;
  return !interrupting || !/^(?:u+h+|u+m+|h+m+|[嗯呃唔]+)[\s\p{P}]*$/u.test(phrase);
}

// This chooses who answers, never an action to execute. In a document,
// leave questions (including "why?" and follow-ups) with the agent that
// has the page, tools and conversation. Keep short reader controls fast.
export function askVoiceAgent(text, context) {
  if (!context.chat) return false;
  const phrase = text.normalize("NFKC").toLowerCase().trim().replace(/[.!?。]+$/, "")
    .replace(/^(?:(?:can|could|would) you\s+)?(?:please\s+)?/, "")
    .replace(/^(?:请帮我|请|帮我|麻烦你)\s*/, "");
  if (/^(?:highlight (?:my|the) (?:selection|selected text)|高亮我选中的文字)$/.test(phrase)) return false;

  // Edits and analysis win over a navigation verb in a compound request.
  if (/\b(?:circle|draw|point out|frame|figure|diagram|annotate|highlight|underline|comment|edit|delete|remove|undo|redo|revert|summarize|derive|explain|compare|prove|translate|cite|research|library|notes?|bibliography)\b/.test(phrase)
    || /圈|画|框|指出|标出|标注|高亮|下划线|批注|评论|笔记|删|移除|撤[消销]|还原|文献|资料库|推导|解释|证明一下|总结|概括|对比|翻译|引用原文/.test(phrase)) return true;
  if (/^(?:hi|hello|thanks?|thank you|ok(?:ay)?|你好|谢谢你?|好的?|嗯)$/.test(phrase)) return false;
  if (/^(?:read|find|search|zoom|scroll|go (?:to|back)|take me|bring me|show me (?:page|the (?:next|previous))|jump|turn|open|next|previous|fit|what page)\b/.test(phrase)
    || /^(?:读一下|朗读|念一下|找|查找|搜索|翻|[上下]一页|[上下]滑|滚动|跳到|带我|返回|回到|打开|放大|缩小|缩放|适应|第几页|上一处|下一处)/.test(phrase)) return false;
  // A library chat has no focused document. Keep follow-ups with the chat
  // that can replay its tool results, even if the voice session restarted.
  return !!(context.document || context.pdf || context.selected || context.customPrompt || context.agentHistory);
}

// Recognizers produce both digits and number words. Reject fractions,
// signs and partial numbers.
function pageNumber(word) {
  const digits = word.replace(/两/g, "二").replace(/[零一二三四五六七八九]/g, (c) => "零一二三四五六七八九".indexOf(c));
  if (/^\d+$/.test(digits)) return Number.isSafeInteger(Number(digits)) ? Number(digits) : 0;
  const tens = /^([1-9]?)十([1-9]?)$/.exec(digits);
  if (tens) return Number(tens[1] || 1) * 10 + Number(tens[2]);
  const hundreds = /^([1-9])百(0[1-9]|[1-9]十[1-9]?)?$/.exec(digits);
  if (hundreds) return Number(hundreds[1]) * 100 + (hundreds[2] ? pageNumber(hundreds[2]) : 0);
  return Math.max(0, numbers.indexOf(word));
}

// Only a whole utterance can act on the reader. Preserve questions (including
// question marks), and never run the text after an explicit "ask in chat".
export function parseVoiceCommand(transcript) {
  const text = transcript.trim();
  const phrase = text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ")
    .replace(/^(?:please |请(?:帮我)? *)/, "").replace(/[.!。]+$/, "").trimEnd();
  const zh = phrase.replaceAll(" ", "");

  if (/^(?:stop(?: listening)?|(?:end|exit|stop) voice (?:chat|mode))$/.test(phrase)
    || /^(?:停止|(?:停止|结束|退出)语音(?:对话|模式|聊天|识别)?)$/.test(zh)) return { type: "stop" };

  if (/^highlight(?: (?:this|that)(?: (?:text|passage|paragraph))?| (?:the )?(?:selection|selected text))?$/.test(phrase)
    || /^(?:高亮|highlight)(?:这段(?:话|文字|文本)?|这句话|选区|选中的?(?:内容|文字|文本|部分))?$/.test(zh)
    || /^把这段(?:话|文字|文本)?高亮$/.test(zh)) return { type: "highlight" };

  const absolute = /^(?:跳到|翻到|转到|到)第?(.+)页$/.exec(zh) || /^第(.+)页$/.exec(zh)
    || /^(?:go|jump|turn) to page (\w+)$/.exec(phrase);
  if (absolute) {
    const page = pageNumber(absolute[1]);
    if (page) return { type: "page", page };
  }

  const relative = /^(?:往|向|翻到|跳到)?([上下前后回])(?:滑|翻|滚动)?(.*)页$/.exec(zh)
    || /^(?:go to the )?(next|previous) page$/.exec(phrase)
    || /^(?:page|scroll) (up|down)$/.exec(phrase)
    || /^(?:(?:scroll|move|go|skip) )?(down|up|forward|back|backward)(?: (\w+))? pages?$/.exec(phrase);
  if (relative) {
    const count = relative[2] ? pageNumber(relative[2]) : 1;
    const back = /^(?:上|前|回|up|back|backward|previous)$/.test(relative[1]);
    if (count) return { type: "move", delta: back ? -count : count };
  }

  const question = text.replace(/^(?:在\s*(?:chat|聊天)\s*里\s*问(?:一下)?|ask in chat\b)[\s:：,，]*/i, "");
  return { type: "ask", text: question || text };
}
