import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { AutoGrowTextarea } from "../shared/ui/Widgets";
import PageOption, { recencySections } from "../library/PageOption";
import { rankLibraryPages } from "../library/librarySearch";
import { MarkedText } from "../search/SearchPanel";
import { extensionIcon } from "../extensions/ExtensionButton";
import { CheckIcon } from "../shared/ui/Icons";
import { Matched } from "../editor/LatexEditor";
import { insertMention, mentionAt, MAX_CHAT_REFERENCES } from "./paperMentions";
import { MAX_CHAT_EXTENSIONS, rankExtensions } from "./chatExtensions.js";
import { insertSkill, rankSkills, skillAt, skillDescription, skillHint } from "./skills.js";
import ComposerPicker, { pickerKey } from "./ComposerPicker.jsx";
import { composing } from "../shared/lib/hotkeys.js";
import { othersOnEnter, sendsOnEnter } from "./enterKey.js";
import { t } from "../shared/i18n/i18n.js";

// The chat composer, with the pickers it opens over it (ComposerPicker):
// "@" anywhere, quick open's page list (rankLibraryPages' rows drawn by
// PageOption) for the text after the "@", the extensions a message can use
// above it (chat/chatExtensions.js), and "/" at the start of a word,
// the skills (chat/skills.js) for the word after it: at the message's
// start always, saying when none matches; further on only while one does,
// so a path in the text ("see /etc/hosts") opens nothing.
// `tree`, `recentViews` and `openTabs` are what the page ranking reads;
// `selected` the attached page ids, checked in the list; `extensions` the
// ones offered and `attached` the attached ids. `mentions` false (a
// computer's agent, which takes neither) opens no "@" picker; `skills` the
// skills a message can run (null while unknown or where none are offered:
// no skill picker), `onManageSkills` opens Settings → Chat at Your skills
// from the picker that matched none; `label` names the field; `onSteer`, while a reply runs, takes Ctrl/⌘+Enter, the
// other way of sending a follow-up than Enter (chat/enterKey.js
// othersOnEnter, followUpSteers).
export default function ChatComposerInput({
  value, onChange, pages, tree, recentViews, openTabs, currentPageId, selected, onAttach, onSend, onSteer = null, mentions = true,
  extensions, attached, onAttachExtension, skills = null, onManageSkills = null, label = "",
  ...props
}) {
  const input = useRef(null);
  const listId = useId();
  // The picker Escape closed, by its kind and where its trigger is: it
  // stays shut there.
  const dismissed = useRef("");
  const [open, setOpen] = useState(null); // {kind: "page" | "skill", start, end, query}
  const [active, setActive] = useState(0);
  const offersSkills = !!skills?.length;
  const extensionRows = useMemo(() => (open?.kind === "page" ? rankExtensions(extensions, open.query) : []),
    [extensions, open?.kind, open?.query]);
  const pageRows = useMemo(
    () => (open?.kind === "page" ? rankLibraryPages(pages, tree, open.query, { recentViews, openTabs }) : []),
    [pages, tree, recentViews, openTabs, open?.kind, open?.query],
  );
  const skillRows = useMemo(() => (open?.kind === "skill" ? rankSkills(skills, open.query) : []), [skills, open?.kind, open?.query]);
  useEffect(() => { setActive(0); }, [open?.kind, open?.query]);
  useEffect(() => { if (!value) { setOpen(null); dismissed.current = ""; } }, [value]);
  // No skills left (the catalog read again) closes "/"'s.
  useEffect(() => { if (!offersSkills) setOpen((was) => (was?.kind === "skill" ? null : was)); }, [offersSkills]);
  const scan = (el) => {
    const at = offersSkills ? skillAt(el.value, el.selectionStart, el.selectionEnd) : null;
    const skill = at && (at.first || rankSkills(skills, at.query).length) ? at : null;
    const page = !skill && mentions ? mentionAt(el.value, el.selectionStart, el.selectionEnd) : null;
    const next = skill ? { kind: "skill", ...skill } : page ? { kind: "page", ...page } : null;
    if (next && `${next.kind}:${next.start}` === dismissed.current) { setOpen(null); return; }
    dismissed.current = "";
    setOpen(next);
  };
  const full = selected.length >= MAX_CHAT_REFERENCES;
  const canAttach = (page) => !!page && (!full || selected.includes(page.id));
  const extensionsFull = attached.length >= MAX_CHAT_EXTENSIONS;
  const canAttachExtension = ({ id }) => !extensionsFull || attached.includes(id);
  // Every row the keys walk, in the order drawn.
  const rows = open?.kind === "skill" ? skillRows : [...extensionRows, ...pageRows];
  // A listed row takes Enter even when it cannot be added (the sixth page
  // is the limit): a pick, never a send. With no row listed Enter sends.
  const selectable = rows.length > 0;
  // The caret after what a pick inserted (`next`: insertMention's or
  // insertSkill's), once React has put the text in; keys typed before that
  // frame keep their own caret, so a quick typist's letters stay in order.
  const putCaret = (next) => requestAnimationFrame(() => {
    const el = input.current;
    if (!el) return;
    el.focus();
    if (el.value === next.text) el.setSelectionRange(next.caret, next.caret);
  });
  const mention = (title) => {
    const next = insertMention(value, open, title);
    onChange(next.text);
    setOpen(null);
    putCaret(next);
  };
  const choosePage = (page) => {
    if (open?.kind !== "page" || !canAttach(page)) return;
    onAttach(page.id);
    mention(page.content || t("Untitled"));
  };
  const chooseExtension = (extension) => {
    if (!canAttachExtension(extension)) return;
    onAttachExtension(extension);
    mention(extension.name);
  };
  const chooseSkill = (row) => {
    if (open?.kind !== "skill" || !row) return;
    const next = insertSkill(value, open, row.name);
    onChange(next.text);
    setOpen(null);
    putCaret(next);
  };
  const choose = (i) => {
    if (open?.kind === "skill") chooseSkill(skillRows[i]);
    else if (i < extensionRows.length) chooseExtension(extensionRows[i]);
    else choosePage(pageRows[i - extensionRows.length]?.page);
  };
  const sectionTitle = recencySections();
  const optionProps = (i) => ({
    role: "option", id: `${listId}-${i}`, tabIndex: -1, "aria-selected": i === active,
    onPointerDown: (e) => e.preventDefault(), onMouseEnter: () => setActive(i), onClick: () => choose(i),
  });
  return <div className="chatMentionInput">
    {open?.kind === "page" ? (
      <ComposerPicker id={listId} label={extensions.length ? t("Extensions and library pages") : t("Library pages")} active={active}
        heading={extensions.length ? t("Mention an extension or a page") : t("Mention a library page")} keys={t("↑↓ choose · Enter add · Esc close")}
        foot={full ? t("Up to {MAX_CHAT_REFERENCES} attached pages. Remove one to add another.", { MAX_CHAT_REFERENCES })
          : extensionRows.length && extensionsFull ? t("Up to {n} attached extensions. Remove one to add another.", { n: MAX_CHAT_EXTENSIONS })
            : extensions.length ? t("A page adds its text to the chat. The assistant can use an extension until you remove it.")
              : t("Adds paper details and text to chat context. Tools can read more.")}>
        {extensionRows.length ? <div className="quickOpenSection" role="presentation">{t("Extensions")}</div> : null}
        {extensionRows.map((extension, i) => {
          const Icon = extensionIcon(extension);
          return (
            <button key={extension.id} type="button" {...optionProps(i)} aria-disabled={!canAttachExtension(extension)}
              className={`slashMenuItem chatMentionOption${i === active ? " selected" : ""}`}>
              <Icon size={16} />
              <span><strong><MarkedText text={extension.name} query={open.query} /></strong>
                <small>{extension.actions.map((action) => action.title).join(" · ")}</small></span>
              {attached.includes(extension.id) ? <CheckIcon size={14} /> : null}
            </button>
          );
        })}
        {pageRows.map((r, at) => {
          const i = extensionRows.length + at;
          const title = sectionTitle[r.section] || (extensionRows.length ? t("Library pages") : "");
          return (
            <React.Fragment key={r.page.id}>
              {title && (!at || r.section !== pageRows[at - 1].section)
                ? <div className="quickOpenSection" role="presentation">{title}</div> : null}
              <PageOption row={r} tree={tree} query={open.query} currentPageId={currentPageId}
                checked={selected.includes(r.page.id)} type="button" {...optionProps(i)}
                aria-disabled={!canAttach(r.page)}
                className={`slashMenuItem chatMentionOption${i === active ? " selected" : ""}`} />
            </React.Fragment>
          );
        })}
        {!rows.length && <div className="popoverHint">{!pages.length ? t("No pages yet.")
          : extensions.length ? t("No matching extensions or pages.") : t("No matching pages.")}</div>}
      </ComposerPicker>
    ) : open?.kind === "skill" ? (
      <ComposerPicker id={listId} label={t("Skills")} active={active}
        heading={t("Run a skill")} keys={t("↑↓ choose · Enter or Tab insert · Esc close")}
        foot={skillRows.length ? t("Its instructions go with the message, and what you write after its name is what it works on.") : null}>
        {skillRows.map((row, i) => (
          <button key={row.id} type="button" {...optionProps(i)}
            className={`slashMenuItem chatMentionOption chatSkillOption${i === active ? " selected" : ""}`}>
            <span className="slashMenuText">
              <span className="slashMenuHead">
                <span className="slashMenuLabel">/<Matched text={row.name} at={row.match?.name} /></span>
                {row.source === "builtin" ? <span className="uiTag">{t("Built-in")}</span> : null}
                {row.argument_hint ? <span className="slashMenuName">{skillHint(row)}</span> : null}
              </span>
              {row.description ? (
                <span className="slashMenuHint"><Matched text={skillDescription(row)} at={row.match?.description} /></span>
              ) : null}
            </span>
          </button>
        ))}
        {!skillRows.length ? (
          <div className="popoverHint chatSkillNone">
            {t("No skill matches “/{query}”", { query: open.query })}
            {onManageSkills ? (
              <button type="button" className="chatEmptyLink" onPointerDown={(e) => e.preventDefault()}
                onClick={() => { setOpen(null); onManageSkills(); }}>{t("Manage skills…")}</button>
            ) : null}
          </div>
        ) : null}
      </ComposerPicker>
    ) : null}
    <AutoGrowTextarea {...props} ref={input} value={value} aria-label={label || t("Message AI")}
      {...(mentions || offersSkills ? { role: "combobox", "aria-autocomplete": "list", "aria-expanded": !!open } : {})}
      aria-controls={open ? listId : undefined}
      aria-activedescendant={open && rows[active] ? `${listId}-${active}` : undefined}
      onChange={(e) => { onChange(e.target.value); scan(e.target); }}
      onSelect={(e) => scan(e.target)} onBlur={() => setOpen(null)}
      onKeyDown={(e) => {
        if (composing(e)) return;
        const key = open ? pickerKey(e, selectable) : null;
        if (key === "close") { e.preventDefault(); e.stopPropagation(); dismissed.current = `${open.kind}:${open.start}`; setOpen(null); return; }
        if (key === "up" || key === "down") {
          e.preventDefault(); setActive((i) => (i + (key === "down" ? 1 : -1) + rows.length) % (rows.length || 1)); return;
        }
        if (key === "pick") { e.preventDefault(); choose(active); return; }
        if (onSteer && othersOnEnter(e)) { e.preventDefault(); onSteer(); }
        else if (sendsOnEnter(e)) { e.preventDefault(); onSend(); }
      }} />
  </div>;
}
