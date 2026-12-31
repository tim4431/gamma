// The file's optional language extensions. Grammar loading is independent
// of presentation so switching Wrap or Render never reloads a language,
// and a missing chunk leaves editing and math available.
import React, { useContext, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { Compartment } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { LanguageDescription, indentUnit } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { LIVE_MAX, liveRender } from "../../editor/liveRender.js";
import { KeybindingsContext } from "../../app/commands.js";
import { editorProfile } from "../editorProfiles.js";
import { fileMarkdown } from "../fileMarkdown.js";
import FileMathPreview from "./FileMathPreview.jsx";
import { useMarkdownWidgets } from "./MarkdownPreview.jsx";
import { markdownShortcuts } from "./markdownShortcuts.js";
import { showLine, topLine } from "./useLineMark.js";

const plain = [];
const syntax = new Compartment();
const presentation = new Compartment();

export function useFileLanguage({ cm, updates, doc, phone, hidden, source, length }) {
  const { grammar, indent, prose, render } = editorProfile(doc);
  const defaultWrap = phone || prose;
  const [wrap, setWrap] = useState(defaultWrap);
  const [rendered, setRendered] = useState(true);
  useEffect(() => { setWrap(defaultWrap); }, [defaultWrap]);
  useEffect(() => { setRendered(true); }, [render]);

  // A partial read with unknown size already reached the 2 MiB limit.
  const size = source.size ?? (source.whole ? length : Infinity);
  const available = render && Math.max(size, length) <= LIVE_MAX;
  const drawing = available && rendered ? render : null;
  const bindings = useContext(KeybindingsContext);
  const markdown = render === fileMarkdown;
  const { mount, widgets, picture } = useMarkdownWidgets();
  const language = useMemo(() => drawing === fileMarkdown ? fileMarkdown(mount) : drawing, [drawing, mount]);
  const display = useMemo(() => [
    indentUnit.of(indent), wrap ? EditorView.lineWrapping : [], language ? liveRender(language) : [],
    markdown ? markdownShortcuts(bindings) : [],
  ], [indent, wrap, language, markdown, bindings]);

  useLayoutEffect(() => {
    if (!cm || presentation.get(cm.state) === display) return;
    const top = hidden ? 0 : topLine(cm);
    cm.dispatch({ effects: presentation.reconfigure(display) });
    if (top > 1) showLine(cm, top);
  }, [cm, display, hidden]);

  useEffect(() => {
    if (!cm) return undefined;
    const description = grammar && LanguageDescription.matchLanguageName(languages, grammar, false);
    const install = (support) => cm.dispatch({ effects: syntax.reconfigure(support) });
    if (syntax.get(cm.state) !== plain) install(plain);
    if (!description) return undefined;
    // LanguageDescription caches its own request and retries failed loads.
    let current = true;
    description.load().then((support) => {
      if (current) install(support);
    }, (err) => { console.warn("Could not load the language's grammar; the text shows plain.", err); });
    return () => { current = false; };
  }, [cm, grammar]);

  return {
    extensions: [syntax.of(plain), presentation.of(display)],
    markdown: markdown && available, widgets, picture,
    controls: { wrap, onWrap: () => setWrap(!wrap), rendered: available ? rendered : null, onRendered: () => setRendered(!rendered) },
    preview: cm && drawing && source.editable && !hidden ? <FileMathPreview view={cm} updates={updates} /> : null,
  };
}
