// The file's live fragments and its full reading view share one Markdown
// pipeline. Only a reading view has active links and diagram controls.
import React, { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import ReactMarkdown from "react-markdown";
import HighlightedCodePre from "../../editor/HighlightedCodePre.jsx";
import { fileMarkdownBody } from "../../editor/mdScan.js";
import { PathLink } from "../../editor/PathLink.jsx";
import { PathLinkContext } from "../../editor/pathLinkContext.js";
import { isRelativeHref } from "../../explorer/workPaths.js";
import Boundary from "../../extensions/Boundary.jsx";
import { t } from "../../shared/i18n/i18n.js";
import { FORMULA_TAG } from "../../shared/lib/mathRender.js";
import { assetUrl } from "../../shared/lib/utils.js";
import { DiagramFigure, diagramCodeProps } from "../../shared/ui/DiagramFigure.jsx";
import { MarkdownFormula } from "../../shared/ui/Formula.js";
import { doublePress } from "../../shared/ui/press.js";
import { filePictures } from "../fileMarkdown.js";
import { previewRehype, previewRemark, previewTarget } from "../markdownPreview.js";
import { useFileSnapshot } from "./FileControls.jsx";
import { topLine } from "./useLineMark.js";

const PictureContext = React.createContext(null);

function FileImage({ node, src, alt, title, width, ...props }) {
  const picture = useContext(PictureContext);
  const [result, setResult] = useState(null);
  React.useEffect(() => {
    let current = true;
    picture(src).then((url) => { if (current) setResult({ src, picture, url }); });
    return () => { current = false; };
  }, [picture, src]);
  const url = result?.src === src && result?.picture === picture && result.url;
  if (!url) return <span {...props} title={title || src}>{alt || src || t("Image")}</span>;
  return <img {...props} src={url} alt={alt || ""} title={title} width={/^\d+%?$/.test(width) ? width : undefined}
    draggable={false} onError={() => setResult(null)} />;
}

function FileLink({ node, href, children, ...props }) {
  const paths = useContext(PathLinkContext);
  if (href?.startsWith("#")) {
    return <a {...props} href={href} onClick={(event) => {
      event.preventDefault();
      const root = event.currentTarget.closest(".docMarkdownPreview");
      const target = previewTarget(root, href);
      if (target) target.scrollIntoView({ block: "start" });
      else if (href === "#") root.scrollTop = 0;
    }}>{children}</a>;
  }
  if (paths && isRelativeHref(href)) return <span {...props}><PathLink href={href}>{children}</PathLink></span>;
  if (/^(?:https?:\/\/|mailto:)/i.test(href)) return <a {...props} href={href} target="_blank" rel="noreferrer">{children}</a>;
  return <span {...props}>{children}</span>;
}

function FilePre({ node, children, ...props }) {
  const diagram = diagramCodeProps(children);
  if (diagram) return <div {...props}><DiagramFigure {...diagram} /></div>;
  if (node.children.length === 1 && node.children[0].tagName === "code") {
    return <HighlightedCodePre {...props}>{children}</HighlightedCodePre>;
  }
  return <pre {...props}>{children}</pre>;
}

const common = {
  [FORMULA_TAG]: MarkdownFormula,
  img: FileImage,
  input: ({ checked }) => <input type="checkbox" className="mdTaskCheckbox" checked={!!checked} disabled />,
  table: ({ node, ...props }) => <div className="mdTableScroll"><table {...props} /></div>,
};
const full = { ...common, a: FileLink, pre: FilePre };
const block = { ...common, a: ({ children }) => <span className="cmLinkText">{children}</span> };
const inline = { ...block, p: ({ children }) => children };

// The source remains available even for malformed or deeply nested input.
const Markdown = React.memo(function Markdown({ source, components }) {
  return (
    <Boundary fallback={<span className="docMarkdownFallback">{source}</span>}>
      <ReactMarkdown remarkPlugins={previewRemark} rehypePlugins={previewRehype} components={components}>{source}</ReactMarkdown>
    </Boundary>
  );
});

// CodeMirror owns the lifetime of each box, including on viewport changes.
// Portals inherit the work folder and share in-flight picture lookups.
export function useMarkdownWidgets() {
  const paths = useContext(PathLinkContext);
  const picture = useMemo(() => filePictures(paths?.resolve, assetUrl), [paths?.resolve]);
  const next = useRef(0);
  const [boxes, setBoxes] = useState([]);
  const mount = useCallback((box, piece) => {
    const item = { box, piece, key: ++next.current };
    setBoxes((old) => [...old, item]);
    return () => setBoxes((old) => old.filter((entry) => entry !== item));
  }, []);
  const widgets = boxes.length ? (
    <PictureContext.Provider value={picture}>
      {boxes.map(({ box, piece, key }) => createPortal(
        <Markdown source={piece.source} components={piece.block || piece.kind === "table" ? block : inline} />, box, key,
      ))}
    </PictureContext.Provider>
  ) : null;
  return { mount, widgets, picture };
}

export default function MarkdownPreview({ view, updates, picture, onClose }) {
  const doc = useFileSnapshot(updates, () => view.state.doc);
  const { body, metadata } = useMemo(() => fileMarkdownBody(doc.toString()), [doc]);
  const root = useRef(null);
  useLayoutEffect(() => {
    const pane = root.current;
    pane.focus({ preventScroll: true });
    const line = topLine(view);
    if (line <= 1) return;
    let nearest;
    for (const el of pane.querySelectorAll("[data-source-line]")) {
      if (Number(el.dataset.sourceLine) > line) break;
      nearest = el;
    }
    nearest?.scrollIntoView({ block: "start" });
  }, [view]);
  const goToSource = (event) => {
    if (event.target.closest("a, button, summary, input, [role=button]")) return;
    const line = event.target.closest("[data-source-line]")?.dataset.sourceLine;
    if (line) onClose(Number(line));
  };
  return (
    <div ref={root} className="docMarkdownPreview" role="region" aria-label={t("Markdown preview")} tabIndex={0}
      {...doublePress(goToSource)} onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}>
      <article className="blockRendered">
        {metadata && <details data-source-line="1">
          <summary>{t("Front matter")}</summary>
          <pre><code>{metadata}</code></pre>
        </details>}
        <PictureContext.Provider value={picture}>
          <Markdown source={body} components={full} />
        </PictureContext.Provider>
      </article>
    </div>
  );
}
