import React, { useMemo } from "react";
import ReactMarkdown from "react-markdown";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import { t } from "../shared/i18n/i18n.js";
import { remarkGfmParse } from "../shared/lib/markdown.js";

// Apply the same nesting limit as the extension marketplace. Fall back
// to literal text so a paste can be edited without unmounting the view.
const limitDepth = () => (tree, file) => {
  let level = [tree];
  for (let depth = 0; level.length; depth++) {
    if (depth > 100) {
      tree.children = [{ type: "code", value: String(file) }];
      return;
    }
    level = level.flatMap((node) => node.children || []);
  }
};
const plugins = [remarkGfmParse, limitDepth];
const components = {
  h1: "h3", h2: "h4", h3: "h5", h4: "h6", h5: "h6",
  a: ({ href, children }) => /^https?:\/\//i.test(href || "")
    ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
    : <span>{children}</span>,
  img: ({ alt }) => <span>{alt}</span>,
};

export function Markdown({ text, className = "", style }) {
  const content = useMemo(() => (
    <ReactMarkdown skipHtml remarkPlugins={plugins} components={components}>{text}</ReactMarkdown>
  ), [text]);
  return <div className={"extUiMarkdown " + className} style={style}>{content}</div>;
}

// Same draggable, keyboard-resizable separator as workspace tab groups.
export function SplitPane({ first, second, direction = "horizontal", defaultSize = 50, minSize = 10,
  label = t("Drag to resize; arrow keys change size"), className = "", style }) {
  const min = Math.min(50, Math.max(0, minSize));
  const size = Math.min(100 - min, Math.max(min, defaultSize));
  return (
    <div className={"extUiSplit " + className} style={style}>
      <PanelGroup direction={direction}>
        <Panel minSize={min} defaultSize={size}><div className="extUiPane">{first}</div></Panel>
        <PanelResizeHandle aria-label={label} className={"sash sash-" + direction} hitAreaMargins={{ coarse: 6, fine: 0 }} />
        <Panel minSize={min} defaultSize={100 - size}><div className="extUiPane">{second}</div></Panel>
      </PanelGroup>
    </div>
  );
}
