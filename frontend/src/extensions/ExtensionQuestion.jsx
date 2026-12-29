// A question belongs to the extension that asked it. Give it its own
// overlay so the view underneath keeps its draft and gets its focus back.
import React, { useId, useLayoutEffect, useRef, useState } from "react";
import { DialogButtons, Field } from "../settings/DialogKit";
import { FilterField, Marked } from "../settings/ScrollBox";
import { matchesWords, queryWords } from "../settings/listFilter.js";
import { t } from "../shared/i18n/i18n.js";
import { composing } from "../shared/lib/hotkeys.js";
import { touchTyping } from "../shared/lib/pointer.js";
import { AlertCircleIcon, CheckIcon, PuzzleIcon, XIcon } from "../shared/ui/Icons";
import { stepIndex, trapDialogTab } from "../shared/ui/listKeys.js";
import { backdropPress } from "../shared/ui/press.js";
import { DialogOverlay, useHeldFocus } from "../shared/ui/Surfaces";
import { FormContents } from "./ActionForm";
import Boundary from "./Boundary";
import "./extensionQuestion.css";

// Mount the renderer as a React component so each dialog can use hooks.
// Its failure leaves a host-owned exit and retry in reach.
function CustomDialog({ options, answer, cancel, ui, gamma, log }) {
  const [attempt, retry] = useState(0);
  const Render = options.render;
  const close = React.useCallback((value = null) => answer(value), [answer]);
  return <Boundary key={attempt} onError={(error) => log?.("render dialog", error)} fallback={
    <div className="extensionAlert" role="alert">
      {t("This extension failed to render.")}
      <ui.Button onClick={() => retry(attempt + 1)}>{t("Retry")}</ui.Button>
    </div>
  }>
    <Render React={React} ui={ui} gamma={gamma} close={close} cancel={cancel} />
    {options.buttons?.length > 0 && <DialogButtons>
      {options.buttons.map(({ label, value, variant, disabled }) =>
        <ui.Button key={label} variant={variant} disabled={disabled} onClick={() => close(value)}>{label}</ui.Button>)}
    </DialogButtons>}
  </Boundary>;
}

export function ExtensionQuestions({ question, ...props }) {
  const layers = [];
  for (let entry = question; entry; entry = entry.parent) layers.unshift(entry);
  return layers.map((entry) => <ExtensionQuestion key={entry.id} {...props}
    question={entry} answer={entry.answer} covered={entry !== question} />);
}

export default function ExtensionQuestion({ item, question, answer, ui, gamma, log, covered = false }) {
  const { kind, options } = question;
  const { title, message, label, placeholder, items = [], confirmLabel, danger } = options;
  const confirm = kind === "confirm";
  const pick = kind === "pick";
  const prompt = kind === "prompt";
  const form = kind === "form";
  const custom = kind === "dialog";
  const id = useId();
  const modal = useRef(null);
  const field = useRef(null);
  const list = useRef(null);
  const cancel = useRef(null);
  const accept = useRef(null);
  const lastFocus = useRef(null);
  const [value, setValue] = useState(options.value);
  const [query, setQuery] = useState("");
  const words = queryWords(query);
  const shown = items.filter((row) => matchesWords(words, row.label, row.description));
  const enabled = shown.filter((row) => !row.disabled);
  const active = enabled.find((row) => row.value === value) || enabled[0];
  const activeId = active ? id + "-row-" + shown.indexOf(active) : undefined;
  const missing = prompt && options.required && !value?.trim();
  const direct = pick && !confirmLabel && !danger;
  const close = React.useCallback(() => answer(confirm ? false : null), [answer, confirm]);
  const blocked = missing || (pick && !active);
  const send = () => {
    if (blocked) return;
    answer(confirm ? true : pick ? active.value : value ?? "");
  };

  useLayoutEffect(() => {
    const previous = document.activeElement;
    const initial = form ? modal.current.querySelector("input:not([type=hidden]),textarea") : field.current;
    const target = confirm ? cancel.current : (!touchTyping() && initial) || list.current || modal.current;
    if (!modal.current.contains(previous)) target.focus({ preventScroll: true });
    return () => previous?.focus?.({ preventScroll: true });
  }, []);
  useLayoutEffect(() => question.mount?.(), [question]);
  useLayoutEffect(() => {
    if (covered) return;
    const node = modal.current;
    // Inert may already have blurred the parent's opener on the way in.
    if (!node.contains(document.activeElement)) lastFocus.current?.focus({ preventScroll: true });
    if (!form && !custom) return;
    // A child component can disable or remove its own focused submit
    // button without causing the question component to render again.
    const recover = new MutationObserver(() => {
      if (document.activeElement === document.body) node.focus({ preventScroll: true });
    });
    recover.observe(node, { childList: true, subtree: true, attributeFilter: ["disabled"] });
    return () => recover.disconnect();
  }, [covered, form, custom]);
  useHeldFocus(modal, !covered);
  useLayoutEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [activeId, query]);

  function onKeyDown(event) {
    if (event.defaultPrevented) return;
    if (composing(event)) { event.stopPropagation(); return; }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    trapDialogTab(event);
    if (pick && !direct && event.repeat && event.key === "Enter") { event.preventDefault(); return; }
    const typing = event.target === field.current;
    if (!typing && event.target !== list.current) return;
    const enter = event.key === "Enter" && !(prompt && options.multiline);
    if (enter || (!typing && event.key === " ")) {
      event.preventDefault();
      if (pick && !direct) {
        // Space selects, Enter moves to the explicit confirmation. Neither
        // may accept a destructive choice just by stepping into the list.
        if (enter && active) accept.current.focus();
      } else send();
    } else if (pick && !(typing && ["Home", "End"].includes(event.key))) {
      const next = stepIndex(event.key, enabled.indexOf(active), enabled.length, { wrap: true });
      if (next === null) return;
      event.preventDefault();
      setValue(enabled[next].value);
    }
  }

  const Input = options.multiline ? "textarea" : "input";
  return <DialogOverlay className="extensionQuestionOverlay" inert={covered || undefined} {...backdropPress(close)}>
    <div ref={modal} tabIndex={-1} className="reportModal confirmModal extensionQuestion" role={confirm ? "alertdialog" : "dialog"}
      data-size={options.size} data-extension={item.id} data-kind={kind}
      aria-modal="true" aria-labelledby={id + "-title"} aria-describedby={id + "-description"} onKeyDown={onKeyDown}
      onFocusCapture={(event) => { lastFocus.current = event.target; }}>
      <div className="confirmHead">
        <span className={danger ? "confirmIcon danger" : "confirmIcon"} aria-hidden="true">
          {danger ? <AlertCircleIcon size={16} /> : <PuzzleIcon size={16} />}
        </span>
        <span className="settingText">
          <span className="reportModalTitle" id={id + "-title"}>{title || item.name}</span>
          <span id={id + "-description"} className="confirmMessage">
            {title && <span className="reportModalHint">{item.name}</span>}
            {message && <span>{message}</span>}
          </span>
        </span>
        {custom && <button type="button" className="uiClose uiCloseLg" aria-label={t("Close")} onClick={close}><XIcon size={16} /></button>}
      </div>
      {form && <FormContents options={{ ...options, title: undefined, message: undefined }} onCancel={close} onSubmit={answer} />}
      {custom && <CustomDialog options={options} ui={ui} gamma={gamma} log={log} answer={answer} cancel={close} />}
      {prompt && <Field label={label || t("Text")}>
        <Input ref={field} className="aiKeyInput" rows={options.multiline ? 4 : undefined} autoComplete="off"
          required={options.required} placeholder={placeholder} maxLength={options.maxLength}
          value={value ?? ""} onChange={(event) => setValue(event.target.value)} />
      </Field>}
      {pick && <>
        {items.length > 8 && <FilterField inputRef={field} value={query} onChange={(next) => { setQuery(next); setValue(undefined); }}
          label={placeholder || t("Search…")} role="combobox" aria-expanded="true" aria-autocomplete="list"
          aria-controls={id} aria-activedescendant={activeId} />}
        <div ref={list} id={id} role="listbox" aria-label={label || title || t("Choose")} tabIndex={0}
          aria-activedescendant={activeId} className="extensionChoices">
          {shown.map((row, index) => <div key={row.value} role="option" id={id + "-row-" + index}
            aria-label={row.label} aria-description={row.description} aria-selected={row === active} aria-disabled={row.disabled || undefined}
            onMouseDown={(event) => event.preventDefault()} onClick={() => {
              if (row.disabled) return;
              if (direct) answer(row.value);
              else setValue(row.value);
            }}>
            <span className="settingText">
              <span><Marked text={row.label} words={words} /></span>
              {row.description && <span className="reportModalHint"><Marked text={row.description} words={words} /></span>}
            </span>
            {row === active && <CheckIcon size={16} />}
          </div>)}
          {!shown.length && <div role="status" className="reportModalHint">
            {query.trim() ? t("Nothing matches “{query}”.", { query: query.trim() }) : t("Nothing to choose from yet.")}
          </div>}
        </div>
      </>}
      {!custom && !form && <DialogButtons footnote={missing && t("Enter a value.")}>
        <button ref={cancel} type="button" className="uiBtn" onClick={close}>{options.cancelLabel || t("Cancel")}</button>
        {!direct && <button ref={accept} type="button" className={danger ? "uiBtn primary danger" : "uiBtn primary"}
          disabled={blocked} onClick={send}>{confirmLabel || (confirm ? t("Confirm") : pick ? t("Choose") : t("OK"))}</button>}
      </DialogButtons>}
    </div>
  </DialogOverlay>;
}
