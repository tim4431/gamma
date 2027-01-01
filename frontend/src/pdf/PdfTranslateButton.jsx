import React from "react";
import { t } from "../shared/i18n/i18n.js";
import { LanguagesIcon, LanguagesOffIcon, StopIcon } from "../shared/ui/Icons";
import { menuPress } from "../shared/ui/press.js";

export const translationLit = (state) => state.running || (state.pages > 0 && state.shown);
export const translationGlyph = (state) => state.pages > 0 && !state.shown ? LanguagesOffIcon : LanguagesIcon;

// Each pane has its own controller. Only the live page offers the full
// document menu, which also acts on the current export and settings.
export function PdfTranslateButton({ state, control, openMenu, peekKey, translateLangLabel }) {
  const act = () => {
    if (state.running) control.current?.halt();
    else if (state.current) control.current?.setShown(!state.shown);
    else control.current?.translatePage();
  };
  const label = state.running ? t("Stop translating")
    : state.current ? (state.shown ? t("Show original") : t("Show translation"))
    : openMenu ? t("Translate") : t("Translate this page");
  const Glyph = translationGlyph(state);
  const progress = Math.round(state.progress * 100);
  const title = !openMenu ? label : state.running
    ? t("Translating… {progress}% — click to stop (right-click for options)", { progress })
    : state.current
      ? (state.shown
          ? (peekKey
            ? t("Show the original (all pages; {key} peeks) — right-click for options", { key: peekKey })
            : t("Show the original (all pages) — right-click for options"))
          : t("Show the translation — right-click for options"))
      : t("Translate this page into {translateLangLabel} — right-click: whole document & options", { translateLangLabel });
  return (
    <button type="button" data-guide={openMenu ? "viewer.translate" : undefined}
      className={"pdfTransBtn" + (translationLit(state) ? " modeActive" : "") + (state.running ? " running" : "")}
      onClick={act} title={title} aria-label={label}
      {...(openMenu ? menuPress((e) => { e.preventDefault(); openMenu(e.currentTarget); }) : null)}>
      <Glyph size={16} className="pdfTransGlyph" />
      {state.running ? <>
        <StopIcon size={14} className="pdfTransStop" />
        <span className="pdfTransBar" aria-hidden="true" data-progress={progress}>
          <span style={{ width: `${progress}%` }} />
        </span>
      </> : null}
    </button>
  );
}
