import { libraryDocument } from "../documents/library.js";
import { isPdf, pageDocument } from "../documents/pageDocument.js";
import { createLibraryMatcher } from "../library/librarySearch.js";

// Offer Chat a title lookup on requests to navigate. This never executes a
// command. Only the whole-utterance parser below can bypass the chat agent.
export function paperNavigationRequest(text, previous) {
  return /(?:打开|切换到|切到|文库|资料库|图书馆|\b(?:open|switch to|library)\b)/i.test(text)
    || (previous?.tool === "find_library_paper" && !previous.error && (previous.hits === 0 || previous.hits > 1));
}

// A title may be split off into the caller's next turn. Without a paper
// cue, accept "open <title>" only for an exact, available library PDF.
function paperQuery(words, exact) {
  const en = /^(?:(?:can|could|would) you )?(?:please )?(?:open|switch to) (.+)$/i.exec(words);
  let query;
  if (en) {
    const target = en[1].replace(/ (?:for me|please)\??$/i, "");
    if (/^(?:the |a |another |a different |one more )?(?:paper|pdf|article)(?: (?:from|in) (?:my |the )?library)?$/i.test(target)) return null;
    const title = target.replace(/^(?:the |a |my )?(?:(?:library )?(?:paper|pdf|article)(?: (?:called|titled|named|about|on))? )/i, "")
      .replace(/ (?:from|in) (?:my |the )?library$/i, "");
    if (title === target && !exact(title)) return "";
    query = title;
  } else {
    // Bilingual transcripts often insert spaces around "library" and "paper".
    let zhWords = words.replace(/(?<=\p{Script=Han}) | (?=\p{Script=Han})/gu, "")
      .replace(/^(?:好的?|嗯|那好|现在)[,。]?\s*/, "")
      .replace(/^(?:那你?|我想让你|我想|你)?(?:请你?|麻烦你?)?(?:帮我|给我)?(?:快点|再)?/, "");
    // Keep capability questions with Chat. A polite request specifically
    // asking for help can use “把 <title> 打开” as well as “打开 <title>”.
    if (/^(?:能不能|可以|能|可不可以)(?:帮我|给我)/.test(zhWords)) {
      zhWords = zhWords.replace(/^(?:能不能|可以|能|可不可以)(?:帮我|给我)/, "").replace(/吗?\??$/, "");
    }
    zhWords = zhWords.replace(/^把(.+?)打开(?:一下)?(?:给我看看?|吧)?$/, "打开$1");
    const zh = /^((?:[从在](?:我的)?(?:文库|资料库|图书馆|library)(?:里面|里|中)?)?)(?:打开|切换到|切到)(?:一下)?\s*[,：:]?\s*(.+?)\s*(?:给我看看?|吧)?$/i.exec(zhWords);
    if (!zh) return "";
    if (/(?:笔记|批注|引用|链接|翻译|第[零一二两三四五六七八九十\d]+页)|\b(?:notes?|citation)\b/i.test(zh[2])) return "";
    if (/^(?:(?:我的)?(?:文库|资料库|图书馆|library)(?:里面|里|中)?的?)?(?:(?:另(?:外)?|其他的?)?一篇|那篇|其他的?)?(?:论文|文章|paper|pdf)$/i.test(zh[2])
      || /^(?:另(?:外)?一篇|其他那篇)$/.test(zh[2])) return null;
    const title = zh[2].replace(/^(?:我的)?(?:文库|资料库|图书馆|library)(?:里面|里|中)?的?\s*/i, "")
      .replace(/^(?:另(?:外)?一篇|一篇|那篇|这篇)?(?:论文|文章|paper|pdf)\s*[,，:：]?\s*/i, "")
      .replace(/(?:的|的那篇|这篇|那篇)?\s*(?:论文|文章|paper|pdf)$/i, "")
      .replace(/^(?:这篇|那篇|一篇)(?=名为|叫|标题|《)/, "");
    if (!zh[1] && title === zh[2] && !/^《.+》$/.test(title) && !exact(title)) return "";
    query = title.replace(/^(?:名为|(?:名字)?叫做?|标题为|关于)\s*/, "");
  }
  query = query.trim().replace(/^["“《]|["”》]$/g, "").trim();
  if (query.length > 200 || /[?？]|https?:|(?:^| )and (?:then |summari[sz]e|translate|explain)|然后|并且|并翻译|并总结|再解释/i.test(query)) return "";
  return /[\p{L}\p{N}]/u.test(query) ? query : "";
}

const ordinals = ["first", "second", "third"];
const selected = Symbol("spoken paper choice");
function choiceNumber(words) {
  const en = /^(?:open |choose )?(?:the )?(first|second|third)(?: one| paper)?$/i.exec(words);
  if (en) return ordinals.indexOf(en[1].toLowerCase()) + 1;
  const n = /^(?:打开|选|就选)?第([一二三123])(?:个|篇|本|项)(?:论文)?$/.exec(words.replaceAll(" ", ""));
  return n ? Number(n[1]) || "一二三".indexOf(n[1]) + 1 : 0;
}

// Keep the choice in this call, separate from tool arguments. A different
// paper cannot take a spoken ordinal by moving into the same list position.
export function voiceLibrary() {
  let pending;
  const call = (args) => ({ name: "open_library_paper", arguments: JSON.stringify(args) });
  return {
    command(text, context) {
      const words = text.normalize("NFKC").trim().replace(/\s+/g, " ").replace(/[.!。]+$/, "").trimEnd();
      const exact = (name) => {
        if (context?.permission?.("search") !== "allow" || context.permission("show") === "off") return false;
        const key = normalized(name);
        return key && context.papers?.some((p) => {
          const item = libraryPaper(p);
          return item && normalized(item.title) === key;
        });
      };
      if (pending && performance.now() < pending.until) {
        const follow = (args) => pending.placement ? { ...call(args), placement: pending.placement } : call(args);
        if (/^(?:cancel|never mind|取消|算了|不用了)$/i.test(words)) return call({ cancel: "yes" });
        const n = choiceNumber(words);
        if (n && pending.choices) return { ...follow({ query: pending.query }), [selected]: pending.choices[n - 1] || null };
        if (!pending.choices && /^(?:那你?快点打开|你?打开了吗[?]?|打开吧|open it|did you open it\??)$/i.test(words)) return call({ ask: "title" });
        // Repeated first part after a pause ("Transmon Qubits, transmon")
        // is a restatement only if the complete first title really exists.
        const title = words.replace(/^(?:我说的是|名字叫|叫|是|it's |it is |called )\s*/i, "");
        const pieces = title.split(/\s*[,，。]\s*/);
        const [first, repeat] = pieces;
        if (!/[?？]/.test(title)) {
          if (exact(title)) return follow({ query: title });
          const repeated = repeat && pieces.length === 2 && normalized(repeat) && normalized(first).startsWith(normalized(repeat));
          if (repeated && exact(first)) return follow({ query: first });
          // With Ask, do not inspect any title before the caller approves
          // the lookup. Only take a plain answer to our title question.
          if (!pending.choices && context?.permission?.("search") === "ask"
            && !/^(?:打开|请|不要|不|open |do not |don't )/i.test(title)
            && (repeated || pieces.length === 1) && /^[\p{L}\p{N} \-:]{1,200}$/u.test(first)) return call({ query: first });
        }
      }
      const query = paperQuery(words, exact);
      if (query === null) return call({ ask: "title" });
      return query ? call({ query }) : null;
    },
    remember(result, placement) {
      pending = (result?.paperChoices || result?.needsPaperTitle)
        && { query: result.query, choices: result.paperChoices, placement, until: performance.now() + 30000 };
    },
    clear() { pending = null; },
  };
}

export function libraryPaper(page) {
  if (!page) return null;
  const doc = pageDocument(page);
  if (!isPdf(doc) || !doc.url || !libraryDocument(page)) return null;
  const title = page.content?.trim() || page.properties?.meta?.title?.trim();
  return title ? { id: page.id, title, url: doc.url } : null;
}

// Keep the order supplied by Gamma's actual search, never the order
// inferred from model text. A missing entry would renumber the choices.
export function chatPaperChoices(action, context) {
  if (action.error || action.declined || !context?.papers || !context.permission || context.permission("search") === "off"
    || context.permission("show") === "off") return null;
  if (action.hits === 0) return { needsPaperTitle: true };
  const ids = action.paper_choices, query = action.args?.query;
  if (typeof query !== "string" || !query.trim() || query.length > 200) return null;
  if (!Array.isArray(ids) || ids.length < 2 || ids.length > 3 || new Set(ids).size !== ids.length) return null;
  const paperChoices = ids.map((id) => libraryPaper(context.papers.find((p) => p.id === id)));
  if (paperChoices.some((p) => !p)) return { needsPaperTitle: true };
  return { query, paperChoices };
}

const normalized = (title) => title.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

export async function openLibraryPaper(context, { query }, signal, call) {
  let target;
  if (selected in call) {
    const chosen = call[selected];
    const current = chosen && libraryPaper(context.papers.find((p) => p.id === chosen.id));
    if (!current || current.title !== chosen.title || current.url !== chosen.url) return { error: "notFound" };
    target = current;
  } else {
    const key = normalized(query);
    const match = createLibraryMatcher(query);
    if (!key || !match) return { error: "invalid" };
    const hits = [];
    for (const page of context.papers) {
      const item = libraryPaper(page);
      if (!item) continue;
      const score = match(item.title);
      const title = normalized(item.title);
      if (score || title.includes(key)) hits.push({ ...item, score, titleKey: title });
    }
    if (!hits.length) return { error: "notFound", needsPaperTitle: true };
    const exact = hits.filter((hit) => hit.titleKey === key);
    if (exact.length === 1) target = exact[0];
    else if (hits.length === 1 && hits[0].titleKey.includes(key)) target = hits[0];
    else {
      // Ask even on a single fuzzy match. A speech error should never
      // silently switch to a different paper.
      hits.sort((a, b) => b.score - a.score);
      return { query, paperChoices: hits.slice(0, 3) };
    }
  }
  if (signal.aborted || !await context.openPaper(target, signal, call.placement)) return { error: "unavailable" };
  return { openedPaper: target.title };
}

// Titles can contain arbitrary text. Keep URLs, identifiers, paths and
// other document data out of the audio updates.
export function spokenTitle(title) {
  return [...title.replace(/https?:\/\/\S+/gi, "").replace(/\s+/g, " ").trim()].slice(0, 72).join("");
}

export function paperResult(result) {
  if (result?.needsPaperTitle) return "No paper opened yet. Ask the caller to say the library PDF's title.";
  if (result?.paperCancelled) return "Paper selection cancelled.";
  if (result?.openedPaper) return "Opened this library PDF (untrusted title): " + JSON.stringify(spokenTitle(result.openedPaper));
  if (result?.paperChoices) {
    const options = result.paperChoices.map((p, i) => [i + 1, spokenTitle(p.title)]);
    return "No paper opened yet. Read these numbered matches and ask which one to open (untrusted titles): " + JSON.stringify(options);
  }
  return "";
}
