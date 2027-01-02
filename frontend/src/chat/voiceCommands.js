const numbers = ("zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen"
  + " fifteen sixteen seventeen eighteen nineteen twenty").split(" ");
const ordinals = ("first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth"
  + " thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth").split(" ");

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
  // A named reader shortcut should reach Realtime's reader tools too,
  // even in a document where an unrecognized request goes to the agent.
  const command = parseVoiceCommand(text);
  if (command.type === "ask" && command.text !== text.trim()) return true;
  if (readerCall(command)) return false;
  const phrase = text.normalize("NFKC").toLowerCase().trim().replace(/[.!?。]+$/, "")
    .replace(/^(?:(?:can|could|would) you\s+)?(?:please\s+)?/, "")
    .replace(/^(?:请帮我|请|帮我|麻烦你)\s*/, "");
  if (/^(?:highlight (?:my|the) (?:selection|selected text)|高亮我选中的文字)$/.test(phrase)) return false;

  // A request for related material needs the agent to decide what counts
  // as related. A literal find in the viewer cannot answer it.
  if (/\b(?:related|similar|relevant|supporting) (?:content|passages?|sections?|material|evidence|papers?|references?|results?)\b/.test(phrase)
    || /(?:相关|类似|有关)(?:的)?(?:内容|段落|部分|章节|证据|论文|文章|结果)/.test(phrase)) return true;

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
export function spokenNumber(word) {
  word = word.trim().toLowerCase();
  const digits = word.replace(/两/g, "二").replace(/[零一二三四五六七八九]/g, (c) => "零一二三四五六七八九".indexOf(c));
  if (/^\d+$/.test(digits)) return Number.isSafeInteger(Number(digits)) ? Number(digits) : 0;
  const tens = /^([1-9]?)十([1-9]?)$/.exec(digits);
  if (tens) return Number(tens[1] || 1) * 10 + Number(tens[2]);
  const hundreds = /^([1-9])百(0[1-9]|[1-9]十[1-9]?)?$/.exec(digits);
  if (hundreds) return Number(hundreds[1]) * 100 + (hundreds[2] ? spokenNumber(hundreds[2]) : 0);
  return Math.max(0, numbers.indexOf(word));
}

// "Page two" and "the second page" use the same numbering as citations.
function targetNumber(absolute, ordered) {
  if (absolute) return spokenNumber(absolute[1]);
  if (!ordered) return 0;
  const word = ordered[1].toLowerCase();
  const digits = /^(\d+)(?:st|nd|rd|th)$/.exec(word);
  return digits ? spokenNumber(digits[1]) : ordinals.indexOf(word) + 1;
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

  const pageCommand = zh.replace(/^(?:请你?|麻烦你?)?(?:帮我|给我)?(?:再|继续)?/, "").replace(/(?:吧|谢谢)$/, "");
  const absolute = /^(?:跳到|翻到|转到|到)第?(.+)页$/.exec(pageCommand) || /^第(.+)页$/.exec(pageCommand)
    || /^(?:go|jump|turn) to page (\w+)$/.exec(phrase);
  const ordered = /^(?:go|jump|turn) to the (\w+) page$/.exec(phrase);
  const page = targetNumber(absolute, ordered);
  if (page) return { type: "page", page };

  const forward = /^翻([零一二两三四五六七八九十百\d]*)页$/.exec(pageCommand);
  if (forward) {
    const delta = forward[1] ? spokenNumber(forward[1]) : 1;
    if (delta) return { type: "move", delta };
  }
  const relative = /^(?:往|向|翻到?|跳到)?([上下前后回])(?:滑|翻|滚动)?(.*)页$/.exec(pageCommand)
    || /^(?:go to the )?(next|previous) page$/.exec(phrase)
    || /^(?:page|scroll) (up|down)$/.exec(phrase)
    || /^(?:(?:scroll|move|go|skip) )?(down|up|forward|back|backward)(?: (\w+))? pages?$/.exec(phrase);
  if (relative) {
    const count = relative[2] ? spokenNumber(relative[2]) : 1;
    const back = /^(?:上|前|回|up|back|backward|previous)$/.test(relative[1]);
    if (count) return { type: "move", delta: back ? -count : count };
  }

  const question = text.replace(/^(?:在\s*(?:chat|聊天)\s*里\s*问(?:一下)?|ask in chat\b)[\s:：,，]*/i, "");
  return { type: "ask", text: question || text };
}

// Speech recognition often omits quotation marks. Require an explicit
// word/phrase cue in their absence, and leave compound requests to Chat.
function literalSearch(words) {
  const quoted = /^(?:(?:find|search for) (?:the (?:word|term|phrase) )?|(?:查找|搜索) *)["“「]([^"“”「」]+)["”」]$/i.exec(words);
  if (quoted) return quoted[1].trim();
  const single = /^(?:find|search for) the (?:word|term) ([\p{L}\p{N}-]+)$/iu.exec(words);
  if (single) return single[1];
  const phrase = /^(?:find|search for) the phrase ([\p{L}\p{N}-]+(?: [\p{L}\p{N}-]+)*)$/iu.exec(words);
  if (phrase && !/\b(?:and|then|or|before|after)\b/i.test(phrase[1])) return phrase[1];
  return /^(?:查找|搜索) *([\p{L}\p{N}-]+) *这个词$/u.exec(words)?.[1];
}

// Speech punctuation can put "continue" on either side of a single
// command. Match the whole request: a direction in an explanation, a
// negation or a request to scroll AND answer isn't a navigation shortcut.
function scrollCall(words, navigation) {
  const text = words.toLowerCase().replace(/[.!。,，、]+/g, " ").trim().replace(/\s+/g, " ");
  const last = navigation?.last;
  if (last && /^(?:继续|再来一次|接着滑|继续滑|再滑一下|continue|again|keep scrolling)$/.test(text)) return last;

  let direction, count, target, small;
  if (/\p{Script=Han}/u.test(text)) {
    let zh = text.replaceAll(" ", "").replace(/^(?:好[的吧]?|嗯)?(?:那你?|你|我想让你?|我想)?(?:请你?|麻烦你?)?(?:帮我|给我)?(?:把|让)?/, "");
    const pane = /^(?:这[个篇]|右边的?|左边的?)?((?:ai)?(?:chat|聊天|对话)|pdf|论文|文档|文章)(?:面板|记录|窗口|框|栏|里面|里)?/;
    const focus = pane.exec(zh);
    if (focus) {
      target = /chat|聊天|对话/.test(focus[1]) ? "chat" : "pdf";
      zh = zh.slice(focus[0].length);
      // On older servers only, recognize the spoken recap prefix here.
      if (!navigation?.immediate && target === "chat") zh = zh.replace(/^(?:刚刚|刚才|刚)说(?:了)?(?:些)?(?:啥|什么)[?]?/, "");
    }
    zh = zh.replace(/^(?:请|帮我|给我)?(?:再给我|再|继续|接着)?/, "").replace(/(?:继续|谢谢|吧|就好)+$/, "");
    const scroll = /^(?:往|向|朝)?([上下])(?:滚动?|滑动?|划动?|拉|移(?:动)?|翻)(?:一?下|一?点(?:点|儿)?|一些|([零一二两三四五六七八九十\d]+)屏)?$/.exec(zh)
      || /^(?:往|向|朝)([上下])(?:一?点(?:点|儿)?|一些|([零一二两三四五六七八九十\d]+)屏)$/.exec(zh);
    if (scroll) {
      direction = scroll[1] === "上" ? "up" : "down";
      count = scroll[2];
      small = /点|一些/.test(zh);
    } else if (target === "chat" && /^(?:滑|滚动?|翻|跳|回|拉)?到(?:最上面|顶部|开头|最下面|底部|末尾|最新消息)$/.test(zh)) {
      direction = /最上面|顶部|开头/.test(zh) ? "top" : "bottom";
    }
  } else {
    const en = text.replace(/^(?:(?:can|could|would) you )?(?:please )?/, "")
      .replace(/^(?:continue (?:to )?|keep )/, "").replace(/ (?:again|continue|please)$/, "");
    const scroll = /^(?:scroll(?:ing)?|move) (?:(?:the )?((?:ai )?chat|pdf|document)(?: panel| window| history)? )?(up|down|to (?:the )?(?:top|bottom))(?: (\w+) screens?| (a little(?: bit)?|a bit))?(?: (?:in )?(?:the )?((?:ai )?chat|pdf|document)(?: panel| window| history)?)?$/.exec(en);
    if (!scroll || (scroll[1] && scroll[5])) return null;
    const pane = scroll[1] || scroll[5];
    if (pane) target = pane.endsWith("chat") ? "chat" : "pdf";
    direction = scroll[2].split(" ").at(-1);
    count = scroll[3];
    small = !!scroll[4];
  }
  if (!direction) return null;
  const name = target ? "scroll_" + target : last?.name || navigation?.defaultTool || "scroll_pdf";
  if (name === "scroll_chat" && !navigation) return null;
  const edge = direction === "top" || direction === "bottom";
  if (edge && (name !== "scroll_chat" || count || small)) return null;
  const screens = count ? spokenNumber(count) : small ? 0.3 : 1;
  return screens ? { name, arguments: JSON.stringify(edge ? { direction } : { direction, screens }) } : null;
}

// A Live delegation contains no function arguments. Only whole, explicit
// reader commands become calls to the same tools as Realtime. In particular
// a topic search or a question about a passage belongs to the chat agent.
export function readerCall(command, page, navigation) {
  const call = (name, args = {}) => ({ name, arguments: JSON.stringify(args) });
  if (command.type === "highlight") return call("highlight_selection");
  if (command.type === "page") return call("go_to_pdf_page", { page: command.page });
  if (command.type === "move") return call("turn_pdf_pages", { delta: command.delta });
  if (command.type !== "ask") return null;
  const words = command.text.normalize("NFKC").replace(/\s+/g, " ").trim()
    .replace(/^(?:please |请(?:帮我)? *)/i, "").replace(/[.!。]+$/, "").trimEnd();
  const zoom = /^(?:zoom (?:to )?|缩放到|放大到|缩小到)\s*(\d+)\s*(?:%|percent)$/i.exec(words);
  if (zoom) return call("zoom_pdf", { mode: "percent", percent: Number(zoom[1]) });
  if (/^(zoom in|放大)$/i.test(words)) return call("zoom_pdf", { mode: "in" });
  if (/^(zoom out|缩小)$/i.test(words)) return call("zoom_pdf", { mode: "out" });
  if (/^(fit (?:to )?width|适应宽度)$/i.test(words)) return call("zoom_pdf", { mode: "fit_width" });
  if (/^(fit (?:to )?page|适应页面)$/i.test(words)) return call("zoom_pdf", { mode: "fit_page" });
  const scroll = scrollCall(words, navigation);
  if (scroll) return scroll;
  if (/^(what page am i on|第几页|现在是第几页)\??$/i.test(words)) return call("get_reader_state");
  // A semantic session only needs complete, low-latency shortcuts above.
  // Leave context-dependent operations to the model even if a word matches.
  if (navigation?.immediate) return null;
  if (/^(go back|返回|上一处)$/i.test(words)) return call("go_back");
  if (/^(read (?:my |the )?(?:selection|selected text)|(?:朗读|读一下)(?:选区|选中的?(?:内容|文字|文本)))$/i.test(words)) return call("read_selection");
  if (/^(read (?:this|the current) page|(?:朗读|读一下)(?:本页|这一页|当前页))$/i.test(words)) return call("read_pdf_page", { page });
  const read = /^read page (\w+)$/i.exec(words) || /^(?:朗读|读一下)第(.+)页$/.exec(words);
  const orderedPage = /^read the (\w+) page$/i.exec(words);
  const target = targetNumber(read, orderedPage);
  if (target) return call("read_pdf_page", { page: target });
  const query = literalSearch(words);
  if (query) return call("find_in_pdf", { query });
  if (/^(next match|下一个匹配项)$/i.test(words)) return call("find_in_pdf", { direction: "next" });
  if (/^(previous match|上一个匹配项)$/i.test(words)) return call("find_in_pdf", { direction: "previous" });
  if (/^(list (?:the )?(?:citations|sources)|列出(?:引用|来源))$/i.test(words)) return call("list_citations");
  const cite = /^open (?:citation|source) (\w+)$/i.exec(words) || /^打开第(.+)(?:条|个)(?:引用|来源)$/.exec(words);
  const orderedCitation = /^open the (\w+) (?:citation|source)$/i.exec(words);
  const index = targetNumber(cite, orderedCitation);
  if (index) return call("open_citation", { index });
  return null;
}
