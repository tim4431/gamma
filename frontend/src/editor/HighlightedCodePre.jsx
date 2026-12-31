import React, { useEffect, useMemo, useRef } from "react";
import { textOf } from "../shared/lib/textOf.js";
import { highlightCode, makeCopyButton, useCodeHighlightReady } from "./codeHighlight.js";

// Fenced code in the rendered view: react-markdown hands us
// <pre><code class="language-x">text</code></pre>; re-render it through
// highlight.js with a small language badge (a ```mermaid or ```svg fence
// becomes a diagram instead — BlockMarkdown's `pre`). Inline `code` is
// untouched.
// The copy button is the shared DOM one (makeCopyButton — same behavior as
// the editor's code card), mounted once outside React's reconciliation.
export default function HighlightedCodePre({ children, ...props }) {
  const codeProps = React.Children.toArray(children).find((c) => c?.props)?.props || {};
  const lang = /language-([\w+#-]+)/.exec(codeProps.className || "")?.[1] || "";
  const raw = textOf(codeProps.children).replace(/\n$/, "");
  const ready = useCodeHighlightReady(); // colours once the highlighter is in
  const html = useMemo(() => highlightCode(raw, lang), [raw, lang, ready]);
  const rawRef = useRef(raw);
  rawRef.current = raw;
  const preRef = useRef(null);
  useEffect(() => {
    const btn = makeCopyButton(() => rawRef.current);
    preRef.current?.appendChild(btn);
    return () => btn.remove();
  }, []);
  return (
    <pre {...props} className="codeBlock" ref={preRef}>
      <span className="codeLangBadge">{lang}</span>
      <code className="hljs" dangerouslySetInnerHTML={{ __html: html }} />
    </pre>
  );
}
