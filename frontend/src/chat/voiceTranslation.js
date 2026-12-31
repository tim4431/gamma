// Only complete reader controls count. A translation question, a selected
// passage or a target language belongs to chat. Starting without a scope
// always means one page, using the reader's existing translation settings.
export function translationCall(text, page) {
  const words = text.normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ").replace(/[.!。]+$/, "").trimEnd();
  const en = words.replace(/^(?:(?:can|could|would) you )?(?:please )?/, "");
  const zh = words.replaceAll(" ", "").replace(/^(?:请你?|麻烦你?)?(?:帮我|给我)?/, "");
  const call = (mode) => ({ name: "translate_pdf", arguments: JSON.stringify(mode === "page" ? { mode, page } : { mode }) });

  if (/^(?:(?:enable|start|turn on|show) (?:the )?(?:pdf )?translation|translate (?:this|the current) page)$/.test(en)
    || /^(?:(?:启用|启动|开始|打开|开启|显示|恢复)(?:pdf)?(?:翻译|译文)(?:模式)?|翻译(?:一下)?(?:本页|这一?页|当前页|当前这一?页))$/.test(zh)) return call("page");
  if (/^translate (?:the |this )?(?:whole|entire) (?:document|paper|pdf)$/.test(en)
    || /^翻译(?:一下)?(?:全文|整篇(?:论文|文章|文档)?|整个(?:文档|pdf))$/.test(zh)) return call("document");
  if (/^(?:(?:disable|turn off) (?:the )?(?:pdf )?translation)$/.test(en)
    || /^(?:关闭|关掉|退出|禁用)(?:pdf)?翻译(?:模式)?$/.test(zh)) return call("off");
  if (/^(?:hide (?:the )?translation|show (?:the )?original)$/.test(en)
    || /^(?:隐藏(?:译文|翻译)|(?:显示|查看|切换到|切回)原文)$/.test(zh)) return call("hide");
  if (/^(?:stop|cancel) (?:translating|(?:the )?translation)$/.test(en)
    || /^(?:停止|中止|终止|取消)(?:pdf)?翻译$/.test(zh)) return call("stop");
  return null;
}
