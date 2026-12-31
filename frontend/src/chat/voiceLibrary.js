import { libraryDocument } from "../documents/library.js";
import { isPdf, pageDocument } from "../documents/pageDocument.js";
import { createLibraryMatcher } from "../library/librarySearch.js";

// Require both a request to open and an explicit paper/library cue.
// A page number, citation, link or question belongs to another handler.
function paperQuery(words) {
  const en = /^(?:(?:can|could|would) you )?(?:please )?open (.+)$/i.exec(words);
  let query;
  if (en) {
    const title = en[1].replace(/^(?:the |a |my )?(?:(?:library )?(?:paper|pdf|article)(?: (?:called|titled|named|about|on))? )/i, "")
      .replace(/ (?:from|in) (?:my |the )?library$/i, "");
    if (title === en[1]) return "";
    query = title;
  } else {
    // Bilingual transcripts often insert spaces around "library" and "paper".
    const zh = /^(?:请你?|麻烦你?)?(?:帮我|给我)?((?:[从在](?:我的)?(?:文库|资料库|图书馆|library)(?:里面|里|中)?)?)打开(?:一下)?(.+)$/i
      .exec(words.replace(/(?<=\p{Script=Han}) | (?=\p{Script=Han})/gu, ""));
    if (!zh) return "";
    const title = zh[2].replace(/^(?:我的)?(?:文库|资料库|图书馆|library)(?:里面|里|中)?的?\s*/i, "")
      .replace(/^(?:一篇|那篇|这篇)?(?:论文|文章|paper|pdf)\s*[,，:：]?\s*/i, "")
      .replace(/(?:的|的那篇|这篇|那篇)?\s*(?:论文|文章|paper|pdf)$/i, "");
    if (!zh[1] && title === zh[2] && !/^《.+》$/.test(title)) return "";
    query = title.replace(/^(?:名为|(?:名字)?叫做?|标题为|关于)\s*/, "");
  }
  query = query.trim().replace(/^["“《]|["”》]$/g, "").trim();
  if (query.length > 200 || /[?？]|https?:|(?:^| )and (?:then |summari[sz]e|translate)|然后|并且|并翻译/i.test(query)) return "";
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
    command(text) {
      const words = text.normalize("NFKC").trim().replace(/\s+/g, " ").replace(/[.!。]+$/, "").trimEnd();
      if (pending && performance.now() < pending.until) {
        if (/^(?:cancel|never mind|取消|算了|不用了)$/i.test(words)) return call({ cancel: "yes" });
        const n = choiceNumber(words);
        if (n) return { ...call({ query: pending.query }), [selected]: pending.choices[n - 1] || null };
      }
      const query = paperQuery(words);
      return query ? call({ query }) : null;
    },
    remember(result) {
      pending = result?.paperChoices && { query: result.query, choices: result.paperChoices, until: performance.now() + 30000 };
    },
    clear() { pending = null; },
  };
}

function paper(page) {
  const doc = pageDocument(page);
  if (!isPdf(doc) || !doc.url || !libraryDocument(page)) return null;
  const title = page.content?.trim() || page.properties?.meta?.title?.trim();
  return title ? { id: page.id, title, url: doc.url } : null;
}

const normalized = (title) => title.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

export async function openLibraryPaper(context, { query }, signal, call) {
  let target;
  if (selected in call) {
    const chosen = call[selected];
    const current = chosen && paper(context.papers.find((p) => p.id === chosen.id));
    if (!current || current.title !== chosen.title || current.url !== chosen.url) return { error: "notFound" };
    target = current;
  } else {
    const key = normalized(query);
    const match = createLibraryMatcher(query);
    if (!key || !match) return { error: "invalid" };
    const hits = [];
    for (const page of context.papers) {
      const item = paper(page);
      if (!item) continue;
      const score = match(item.title);
      const title = normalized(item.title);
      if (score || title.includes(key)) hits.push({ ...item, score, titleKey: title });
    }
    if (!hits.length) return { error: "notFound" };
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
  if (signal.aborted || !await context.openPaper(target.id, target.url, signal)) return { error: "unavailable" };
  return { openedPaper: target.title };
}

// Titles can contain arbitrary text. Keep URLs, identifiers, paths and
// other document data out of the audio updates.
function spokenTitle(title) {
  return [...title.replace(/https?:\/\/\S+/gi, "").replace(/\s+/g, " ").trim()].slice(0, 72).join("");
}

export function paperResult(result) {
  if (result?.paperCancelled) return "Paper selection cancelled.";
  if (result?.openedPaper) return "Opened this library PDF (untrusted title): " + JSON.stringify(spokenTitle(result.openedPaper));
  if (result?.paperChoices) {
    const options = result.paperChoices.map((p, i) => [i + 1, spokenTitle(p.title)]);
    return "No paper opened yet. Read these numbered matches and ask which one to open (untrusted titles): " + JSON.stringify(options);
  }
  return "";
}
