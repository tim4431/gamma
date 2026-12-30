// Shared presentational widgets: chat markdown and its
// links, and the auto-growing textarea. The tab strip is workspace/OpenTabs.jsx.
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { textOf } from "../lib/textOf";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import { remarkGfmParse, remarkMathParse } from "../lib/markdown.js";
import { FORMULA_TAG, rehypeFormulas } from "../lib/mathRender.js";
import { MarkdownFormula } from "./Formula.js";
import { CheckIcon, CopyIcon, ExternalLinkIcon, FileTextIcon } from "./Icons";
import { LinkHover, describeLink } from "./LinkCard.jsx";
import { API, assetUrl, copyText } from "../lib/utils";
import { citesSeveralSources, isSourceLink, parseGammaLink } from "../model/gammaLinks.js";
import { remarkPaperLinks } from "../lib/remarkPaperLinks.js";
import { normalizeChatMarkdown, remarkDiagrams, remarkLoneDisplayMath } from "../lib/diagramMarkdown.js";
import { handleMarkdownCopy, nodesToMarkdown } from "../lib/markdownCopy.js";
import { DiagramFigure, diagramCodeProps } from "./DiagramFigure";
import { highlightCode, useCodeHighlightReady } from "../../editor/codeHighlight.js";
import { t } from "../../shared/i18n/i18n.js";
import { IconSwap, MorphText } from "./MotionWidgets";

// Copy the contents of a code/prompt block without its surrounding reply or
// outer Markdown markers. Read the live DOM so streaming updates are included.
function ChatCopyBlock({ as: Tag, children }) {
  const contentRef = useRef(null);
  const [copied, flashCopied] = useCopied();
  const [failed, setFailed] = useState(false);
  const isCode = Tag === "pre";
  async function copyContent() {
    const el = contentRef.current;
    if (!el) return;
    const text = isCode
      ? (el.querySelector("code")?.textContent || "").replace(/\n$/, "")
      : nodesToMarkdown(el.childNodes);
    const ok = await copyText(text);
    setFailed(!ok);
    if (ok) flashCopied();
  }
  return (
    <div className={`chatCopyBlock ${isCode ? "chatCopyCode" : "chatCopyQuote"}`}>
      <div className="chatCopyTools" data-markdown-copy-ignore="">
        <button type="button" className="chatCopyButton" onClick={copyContent}
          aria-label={isCode ? t("Copy code") : t("Copy quoted text")}
          title={failed ? t("Copy failed — select the text and press Ctrl+C") : t("Copy only this block's content")}>
          <IconSwap swap={!!copied} from={<CopyIcon size={14} />} to={<CheckIcon size={14} />} />
          <span aria-live="polite"><MorphText>{failed ? t("Try again") : copied ? t("Copied") : t("Copy")}</MorphText></span>
        </button>
      </div>
      <Tag ref={contentRef}>{children}</Tag>
    </div>
  );
}
// A fenced block in a reply, coloured by the same highlight.js wrapper and
// theme as the notes' code cards (editor/codeHighlight.js).
function HighlightedCode({ children }) {
  const codeProps = React.Children.toArray(children).find((c) => c?.props)?.props || {};
  const lang = /language-([\w+#-]+)/.exec(codeProps.className || "")?.[1] || "";
  const raw = textOf(codeProps.children).replace(/\n$/, "");
  const ready = useCodeHighlightReady(); // colours once the highlighter is in
  const html = useMemo(() => highlightCode(raw, lang), [raw, lang, ready]);
  return <code className="hljs" dangerouslySetInnerHTML={{ __html: html }} />;
}
function ChatPre({ children, copy = false }) {
  const diagram = diagramCodeProps(children);
  if (diagram) return <DiagramFigure {...diagram} />;
  const code = <HighlightedCode>{children}</HighlightedCode>;
  return copy ? <ChatCopyBlock as="pre">{code}</ChatCopyBlock> : <pre>{code}</pre>;
}
const ChatCopyPre = ({ children }) => <ChatPre copy>{children}</ChatPre>;
// `code` drawn as a reply's fenced block of `lang` is, Copy and colours and
// all: a command a computer agent ran (chat/computer/StepDetail.jsx).
function CodeBlock({ code, lang = "" }) {
  return <ChatPre copy><code className={lang ? `language-${lang}` : undefined}>{code}</code></ChatPre>;
}
const CHAT_COPY_COMPONENTS = {
  pre: ChatCopyPre,
  blockquote: ({ children }) => <ChatCopyBlock as="blockquote">{children}</ChatCopyBlock>,
};

// Navigation for Gamma's own links, provided once by App: the chat, the
// rendered notes and anything else that renders a library link opens a page
// in place instead of reloading the app. { openPage(id, target),
// openBlock(id), openThread(threadId, blockId, pageId) (a comment thread
// open on its page: a computer agent's answer card's threads, the chat's
// thread note), citeSource(pageId) → {title, short} | null }; `target` is
// where to land ({kind: "citation", pageId, page, quote} or {kind: "line",
// pageId, line, to, quote}, null for the page's top); citeSource names the
// paper or file a citation pill points at.
const GammaNavContext = createContext(null);

// A page or block link into a Gamma library rendered as a card, in the chat
// and in a note (a citation or a line link is a CitationPill). `link` comes
// from parseGammaLink, `label` is a resolved page title when the caller has
// one (the note renderer resolves it through the [[ref]] cache); `children`
// is the author's own link text.
//
// The card only claims the link once the id resolves locally: `link.foreign`
// (a link written against another host, e.g. copied before the server moved,
// or pointing at somebody else's Gamma) is handed to the card by a caller
// that could resolve it, and falls back to a plain external link otherwise.
//
// Its link card (shared/ui/LinkCard.jsx) says where it goes; `edit` is the
// card's, from a note that may be edited.
function GammaLinkCard({ link, label, edit, children }) {
  const nav = useContext(GammaNavContext);
  // A bare link (autolinked, or link text that is the URL itself) is not a
  // label — the resolved title reads better.
  const raw = textOf(children).trim();
  const text = /^(https?:\/\/|\/?\?)/i.test(raw) ? "" : raw;
  return (
    <LinkHover edit={edit}
      describe={(_, ctx) => describeLink({ kind: "url", href: link.href, label: label || text }, { ctx })}>
    <a href={link.href || "#"} className={`gammaLinkCard gammaLink-${link.kind}`}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || !nav) return;
        e.preventDefault();
        e.stopPropagation();
        if (link.kind === "block") nav.openBlock?.(link.blockId);
        else nav.openPage?.(link.pageId, null);
      }}>
      <FileTextIcon size={14} aria-hidden="true" />
      {/* The author's own link text, markup and all; a bare link falls back
          to the resolved title. */}
      <span className="gammaLinkLabel">{text ? children : label || "page"}</span>
      {/* The page beside the author's own label ("see this · Paper"). */}
      {text && label && label !== text ? <span className="gammaLinkSrc">{label}</span> : null}
    </a>
    </LinkHover>
  );
}

// Whether the chat reply being rendered cites more than one source (a note
// passes its own `multi`).
const CiteMultiContext = createContext(false);
// An author's label that names only the place ("p. 2", "ll. 3–5", "line 7"),
// so the source goes in front of it.
const PLACE_LABEL = /^(pp?\.|ll?\.|lines?)\s*\d/i;

// A line link's lines in words, "line 7" or "lines 3–5": a pill's label when
// its author gave none, and a pasted link's when its file has no title.
function linePlace(link) {
  return link.to > link.line
    ? t("lines {from}–{to}", { from: link.line, to: link.to })
    : t("line {n}", { n: link.line });
}

// A citation, in a chat reply or a note: a small tinted pill on the text's
// baseline, so a "p. 2" mid-sentence doesn't push the lines apart. It cites a
// PDF passage (`link.kind` "citation") or a text file's lines ("line").
// Hovering or focusing it previews its link card (shared/ui/LinkCard.jsx:
// the source, the PDF page or the lines, the quote), a right-click or a
// held finger pins it; a click (or Enter) opens it in the PDF or the file,
// and so does the card's own link. `multi`: the text cites several
// sources, so a pill that names only the place also names its source
// ("Vaswani · p. 2", "main.tex · line 7"). `guide` marks the chat's
// citations for the tour; `edit` is the card's, from a note that may be
// edited.
function CitationPill({ link, multi, guide, edit, children }) {
  const nav = useContext(GammaNavContext);
  const raw = textOf(children).trim();
  const own = /^(https?:\/\/|\/?\?)/i.test(raw) ? "" : raw;
  const source = nav?.citeSource?.(link.pageId) || null;
  const isLine = link.kind === "line";
  const placeLabel = isLine ? linePlace(link) : `p. ${link.page}`;
  const named = multi && source?.short && (!own || PLACE_LABEL.test(own));
  const open = (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || !nav) return;
    e.preventDefault();
    e.stopPropagation();
    nav.openPage?.(link.pageId, isLine
      ? { kind: "line", pageId: link.pageId, line: link.line, to: link.to, quote: link.quote }
      : { kind: "citation", pageId: link.pageId, page: link.page, quote: link.quote });
  };
  return (
    <LinkHover edit={edit}
      describe={(_, ctx) => describeLink({ kind: "url", href: link.href, label: own }, { ctx })}>
      <a href={link.href || "#"} className={`citePill gammaLink-${link.kind}`} data-guide={guide}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={open}>
        {named ? <span className="citePillSrc" data-markdown-copy-ignore="">{source.short} · </span> : null}
        <span className="gammaLinkLabel">{own ? children : placeLabel}</span>
      </a>
    </LinkHover>
  );
}

// Keep the renderer type stable: replacing it on each streamed delta unmounts
// links and loses clicks when an update lands between mouse-down and mouse-up.
// Context supplies the latest navigation callback without replacing the link.
function ChatMarkdownLink({ href, children, title }) {
  const nav = useContext(GammaNavContext);
  const multi = useContext(CiteMultiContext);
  const link = nav ? parseGammaLink(href, window.location.origin) : null;
  // The chat writes its own citations, so a link it produced is this
  // library's by construction; a foreign host in chat text is an ordinary
  // external link. The citations tip is the PDF's: a file's line pill is
  // not its anchor.
  if (link && !link.foreign && isSourceLink(link)) {
    return <CitationPill link={{ ...link, href }} multi={multi} guide={link.kind === "citation" ? "chat.citation" : undefined}>{children}</CitationPill>;
  }
  if (link && !link.foreign) return <GammaLinkCard link={{ ...link, href }}>{children}</GammaLinkCard>;
  return <ChatWebLink href={href} title={title}>{children}</ChatWebLink>;
}

// A web link in a chat reply: its link card says where it goes.
function ChatWebLink({ href, title, children }) {
  return (
    <LinkHover siteHref={href}
      describe={(site, ctx) => describeLink({ kind: "url", href, label: title || textOf(children) }, { ctx, site })}>
      <a href={href} className="gammaLinkCard" target="_blank" rel="noreferrer">
        <ExternalLinkIcon size={14} aria-hidden="true" /><span className="gammaLinkLabel">{children}</span>
      </a>
    </LinkHover>
  );
}
const CHAT_MARKDOWN_COMPONENTS = { a: ChatMarkdownLink, pre: ChatPre, [FORMULA_TAG]: MarkdownFormula };
const CHAT_MARKDOWN_COPY_COMPONENTS = { ...CHAT_MARKDOWN_COMPONENTS, ...CHAT_COPY_COMPONENTS };

// Markdown + KaTeX rendering for AI chat messages (a highlight's note badge
// and a citation's preview draw with it too). Unlike block rendering this
// deliberately omits rehypeRaw: model
// output is untrusted, so raw HTML stays inert. Models often emit \( \) /
// \[ \] LaTeX delimiters, which remark-math doesn't recognize — normalize
// them to $ / $$ so math always renders.
//
// What ReactMarkdown makes of a text, kept for the last CHAT_TREES_KEPT
// texts drawn: the chat draws a row again as it comes back near its view
// (chat/ChatTranscript.jsx), and the parse is most of what that costs
// (its formulas come from the one formula cache, shared/lib/mathRender.js). An upload's address in it carries the
// workspace and the share link it is drawn in (assetUrl), so they are part
// of the key. `keep` false parses without keeping: a reply streaming in has
// a new text with every delta.
const CHAT_TREES_KEPT = 100;
const chatTrees = new Map();
const CHAT_REMARK = [remarkGfmParse, remarkMathParse, remarkLoneDisplayMath, remarkPaperLinks, remarkDiagrams];
const CHAT_REHYPE = [rehypeFormulas];
const chatUrl = (url) => assetUrl(defaultUrlTransform(url));
function chatMarkdownTree(text, copyBlocks, keep) {
  const parse = () => ReactMarkdown({ children: text, remarkPlugins: CHAT_REMARK, rehypePlugins: CHAT_REHYPE, urlTransform: chatUrl,
    components: copyBlocks ? CHAT_MARKDOWN_COPY_COMPONENTS : CHAT_MARKDOWN_COMPONENTS });
  if (!keep) return parse();
  const key = `${copyBlocks ? 1 : 0}${assetUrl(`${API}/uploads/`)}\n${text}`;
  const kept = chatTrees.get(key) || parse();
  chatTrees.delete(key);
  chatTrees.set(key, kept);
  if (chatTrees.size > CHAT_TREES_KEPT) chatTrees.delete(chatTrees.keys().next().value);
  return kept;
}

// Gamma's own links (the library agent links the pages it found as
// /?page=<id>, citations add the PDF page and quote) open in place through
// GammaNavContext; Ctrl/Cmd-click still opens a new tab. The text it was
// drawn with is the one kept (chatMarkdownTree). Memoized: a row that draws
// again for what it offers (Copy's check, a chip unfolded) reconciles none
// of its text's tree.
const ChatMarkdown = React.memo(function ChatMarkdown({ text, copyBlocks = false }) {
  const [drawnWith] = useState(text);
  const normalized = useMemo(() => normalizeChatMarkdown(text), [text]);
  const multiSource = useMemo(() => citesSeveralSources(normalized), [normalized]);
  const tree = useMemo(() => chatMarkdownTree(normalized, copyBlocks, text === drawnWith), [normalized, copyBlocks, text, drawnWith]);
  return (
    <div onCopy={handleMarkdownCopy}>
      <CiteMultiContext.Provider value={multiSource}>{tree}</CiteMultiContext.Provider>
    </div>
  );
});

const AutoGrowTextarea = React.forwardRef(function AutoGrowTextarea(props, forwardedRef) {
  const innerRef = useRef(null);

  useEffect(() => {
    const el = innerRef.current;
    if (!el) return;
    // Empty inputs use their rows height. scrollHeight also counts wrapped
    // placeholder text, which can leave the chat tall after clearing context.
    if (!el.value) { el.style.height = ""; return; }
    el.style.height = "0px";
    // Heights are border-box, and scrollHeight leaves out the border.
    el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
  }, [props.value]);

  return (
    <textarea
      {...props}
      ref={(el) => {
        innerRef.current = el;
        if (typeof forwardedRef === "function") forwardedRef(el);
        else if (forwardedRef) forwardedRef.current = el;
      }}
    />
  );
});

// Copy-confirmation flash: `copied` holds whatever key was passed to `flash`
// (true, a message index, "bibtex", …) and reverts to null after `ms`.
// One definition for chat messages, the citation buttons, and the share
// dialog, so the confirm timing can't drift apart.
function useCopied(ms = 1500) {
  const [copied, setCopied] = useState(null);
  const flash = useCallback((key = true) => {
    setCopied(key);
    setTimeout(() => setCopied((cur) => (cur === key ? null : cur)), ms);
  }, [ms]);
  const reset = useCallback(() => setCopied(null), []);
  return [copied, flash, reset];
}

// A copyable text box: the rendered text (or a scrolling <pre>) with the copy
// button pinned top-right — the share popover's slide citation and BibTeX,
// and the export dialog's whole bibliography.
function CopyBox({ children, copied, onCopy, title, label }) {
  return (
    <div className="copyBox">
      <div className="copyBoxBody">{children}</div>
      <button type="button" className={`uiBtn sm iconSq copyBoxBtn ${copied ? "on" : ""}`} onClick={onCopy} title={title} aria-label={label}>
        <IconSwap swap={!!copied} from={<CopyIcon size={16} />} to={<CheckIcon size={16} />} />
      </button>
    </div>
  );
}

function PopoverAnchor({ name, children, className = "" }) {
  return (
    <span data-popover={name} className={`popoverAnchor ${className}`.trim()}>
      {children}
    </span>
  );
}

function BlockDropIndicator({ target }) {
  if (!target) return null;
  // An object (image / table / diagram) dropped INSIDE a block: the line
  // sits in the gap between two of its rendered constructs.
  if (target.inside) {
    return (
      <div className="dropIndicator dropIndicatorInside"
        style={{ top: target.rect.top, left: target.rect.left, width: target.rect.width }} />
    );
  }
  const indentStep = 14;
  const baseOffset = 40; // 22px short of a row's text, where App's onBlockDragOver starts to nest
  const left = target.rect.left + baseOffset + target.depth * indentStep;
  return (
    <div
      className="dropIndicator"
      style={{
        top: target.above ? target.rect.top : target.rect.bottom,
        left,
        width: Math.max(40, target.rect.width - (baseOffset + target.depth * indentStep)),
      }}
    />
  );
}

// Ctrl+scroll text size for a scrolling text panel (the notes list, the chat
// transcript): a session-only scale — nothing is stored — applied as the
// `--text-scale` custom property on the panel, which app.css multiplies into
// the panel's base font sizes. Returns a callback ref for the panel (a native
// non-passive wheel listener: React's onWheel can't preventDefault, and the
// browser would zoom the whole page), the inline style to spread onto it,
// and a badge to render as its first child — a transient "120%" pill that
// shows for a moment after each change. `enabled` (a function, read live) can
// hand the gesture back to the browser, e.g. on the home library.
const TEXT_SCALE_MIN = 0.6, TEXT_SCALE_MAX = 2.5;
function useTextScale({ enabled } = {}) {
  const [scale, setScale] = useState(1);
  const [badge, setBadge] = useState(false);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const accRef = useRef(0);
  const badgeTimerRef = useRef(null);
  const cleanupRef = useRef(null);
  const ref = useCallback((el) => {
    if (cleanupRef.current) { cleanupRef.current(); cleanupRef.current = null; }
    if (!el) return;
    function onWheel(e) {
      if (!(e.ctrlKey || e.metaKey)) return;
      if (enabledRef.current && !enabledRef.current()) return;
      e.preventDefault();
      // Mouse wheels send ±100 per notch (or 3 lines on Firefox), trackpad
      // pinches a stream of small deltas: accumulate to one step per ~40px.
      accRef.current += e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
      if (Math.abs(accRef.current) < 40) return;
      const dir = accRef.current < 0 ? 1 : -1;
      accRef.current = 0;
      setScale((s) => {
        const next = Math.round(Math.min(TEXT_SCALE_MAX, Math.max(TEXT_SCALE_MIN, s * (dir > 0 ? 1.1 : 1 / 1.1))) * 100) / 100;
        return Math.abs(next - 1) < 0.03 ? 1 : next; // snap back onto 100%
      });
      setBadge(true);
      clearTimeout(badgeTimerRef.current);
      badgeTimerRef.current = setTimeout(() => setBadge(false), 1200);
    }
    el.addEventListener("wheel", onWheel, { passive: false });
    cleanupRef.current = () => { el.removeEventListener("wheel", onWheel); clearTimeout(badgeTimerRef.current); };
  }, []);
  const badgeNode = badge ? (
    <div className="textScaleBadge" aria-live="polite"><span>{Math.round(scale * 100)}%</span></div>
  ) : null;
  return { ref, style: scale === 1 ? undefined : { "--text-scale": scale }, badge: badgeNode };
}

export {
  AutoGrowTextarea,
  CitationPill,
  CodeBlock,
  CopyBox,
  GammaLinkCard,
  GammaNavContext,
  BlockDropIndicator,
  ChatMarkdown,
  linePlace,
  PopoverAnchor,
  useCopied,
  useTextScale,
};
