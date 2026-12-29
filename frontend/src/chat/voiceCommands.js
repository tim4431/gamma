const numbers = ("zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen"
  + " fifteen sixteen seventeen eighteen nineteen twenty").split(" ");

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
