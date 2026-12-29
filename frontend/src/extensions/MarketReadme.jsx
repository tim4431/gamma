import React, { useEffect, useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import { t } from "../shared/i18n/i18n.js";
import { apiJson } from "../shared/lib/utils";
import { remarkGfmParse } from "../shared/lib/markdown.js";
import { Empty, FormNotice } from "../settings/SettingsKit";
import { BookIcon } from "../shared/ui/Icons";
import Boundary from "./Boundary";
import { base } from "./client";
import { readmeUrl } from "./market";

// Two thousand quotes inside each other, four kilobytes, crash the browser
// tab while it lays them out. Refused here, the Boundary below says so.
const shallow = () => (tree) => {
  let level = [tree];
  for (let depth = 0; level.length; depth++) {
    if (depth > 100) throw new Error("The README is nested too deeply.");
    level = level.flatMap((node) => node.children || []);
  }
};
const PLUGINS = [remarkGfmParse, shallow];
// The page's own title is an h2, so the README's headings go below it.
const HEADINGS = { h1: "h3", h2: "h4", h3: "h5", h4: "h6", h5: "h6" };
// Most READMEs start with the name the page already shows.
const untitled = (markdown, name) => markdown.replace(/^\s*# +(\S.*)\n/, (line, title) => title.trim() === name ? "" : line);

// A package's README. Its author is a stranger: raw HTML is left out, links
// open a new tab, and only pictures kept in the package are drawn.
export default function MarketReadme({ item, online }) {
  const build = item.source?.commit || item.build || item.commit || "";
  const [state, setState] = useState({ loading: true });
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setState({ loading: true });
    apiJson(base + "/market/readme?id=" + encodeURIComponent(item.id), { signal })
      .then((readme) => { if (!signal.aborted) setState({ readme }); })
      .catch((err) => { if (!signal.aborted) setState({ error: err.message }); });
    return () => controller.abort();
  }, [item.id, build, attempt]);
  const { readme, loading, error } = state;
  const components = useMemo(() => {
    const link = (href, children) => <a href={href} target="_blank" rel="noreferrer">{children}</a>;
    const resolve = (address, picture) => address && readme?.repository ? readmeUrl(address, readme, picture)
      : /^https?:/i.test(address || "") ? { href: address } : null;
    return {
      ...HEADINGS,
      a: ({ href, children }) => {
        const to = href?.startsWith("#") ? null : resolve(href);
        return to ? link(to.href, children) : <span>{children}</span>;
      },
      img: ({ src, alt }) => {
        const to = resolve(src, true);
        if (to?.path) return <img alt={alt || ""} loading="lazy" src={base + "/market/media?" + new URLSearchParams({ id: item.id, path: to.path, build: readme.build })} />;
        return <span className="marketReadmeAlt">{alt}</span>;
      },
    };
  }, [readme, item.id]);
  // Reading Markdown again for a button that turns busy is slow on a long one.
  const page = useMemo(() => readme && <ReactMarkdown remarkPlugins={PLUGINS} skipHtml urlTransform={(url) => url} components={components}>
    {untitled(readme.markdown, item.name)}
  </ReactMarkdown>, [readme, components, item.name]);
  if (loading) return <Empty loading>{t("Loading…")}</Empty>;
  if (error && item.missing && !online) return <FormNotice tone="info">{t("The extension directory is off on this server.")}</FormNotice>;
  if (error) return <FormNotice tone="info">{t("The README could not be loaded.")} <button type="button" className="uiBtn sm" onClick={() => retry((n) => n + 1)}>{t("Try again")}</button></FormNotice>;
  if (!readme.markdown.trim()) return <Empty icon={BookIcon}>{item.source?.kind === "folder" && !item.channel
    ? t("The README of a server folder is not shown here.") : t("This extension has no README.")}</Empty>;
  return <Boundary fallback={<FormNotice tone="info">{t("The README could not be loaded.")}</FormNotice>}>
    <div className="marketReadme">{page}</div>
  </Boundary>;
}
