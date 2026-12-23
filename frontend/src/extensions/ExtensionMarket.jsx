import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { t } from "../shared/i18n/i18n.js";
import { apiJson, jsonInit } from "../shared/lib/utils";
import { composing } from "../shared/lib/hotkeys.js";
import { touchTyping } from "../shared/lib/pointer.js";
import { usePanelHistory } from "../shared/lib/usePanelHistory";
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, GridIcon, PlusIcon, RefreshIcon, XIcon } from "../shared/ui/Icons";
import { stepList, trapDialogTab } from "../shared/ui/listKeys.js";
import { backdropPress } from "../shared/ui/press.js";
import { DialogOverlay } from "../shared/ui/Surfaces";
import { Empty, FormNotice, SectionLookContext, Segmented } from "../settings/SettingsKit";
import { FilterField } from "../settings/ScrollBox";
import { base } from "./client";
import { githubInput, matches, packages } from "./market";
import GitHubInstall from "./GitHubInstall";
import MarketDetails, { Link, Tile, sourceLabel } from "./MarketDetails";
import "./market.css";

const empty = { listings: [], access: "restricted", loading: true };

function useListings(host) {
  const [catalog, setCatalog] = useState(empty);
  const [attempt, retry] = useState(0);
  const reload = host.reload;
  useEffect(() => {
    const controller = new AbortController();
    if (!host.off) reload();
    apiJson(base + "/market/catalog", { signal: controller.signal }).then((next) => {
      if (!controller.signal.aborted) setCatalog(next);
    }).catch((err) => {
      if (!controller.signal.aborted) setCatalog((prev) => ({ ...prev, loading: false, error: err.message }));
    });
    return () => controller.abort();
  }, [attempt, reload, host.off]);
  useEffect(() => {
    if (!catalog.refreshed) return undefined;
    const timer = setTimeout(() => setCatalog((prev) => ({ ...prev, refreshed: false })), 2500);
    return () => clearTimeout(timer);
  }, [catalog.refreshed]);
  async function refresh() {
    setCatalog((prev) => ({ ...prev, refreshing: true, refreshed: false, error: "" }));
    try {
      const result = await apiJson(base + "/market/refresh", jsonInit("POST", {}));
      setCatalog({ ...result, refreshed: true });
    } catch (err) {
      setCatalog((prev) => ({ ...prev, refreshing: false, error: err.message }));
    }
  }
  return [catalog, () => retry((n) => n + 1), refresh];
}

function Entry({ item, active, select, open, compact }) {
  const status = item.incompatible ? t("Unavailable") : item.missing ? "" : item.enabled ? t("Enabled") : t("Off");
  return <button className="marketItem" type="button" role="option" aria-selected={active} data-id={item.id}
    onFocus={() => { if (!compact) select(item.id); }} onClick={() => open(item.id)}>
    <Tile item={item} />
    <span className="marketItemText">
      <span className="marketName">{item.name}</span>
      <span className="marketSummary">{item.description || item.id}</span>
      <span className="marketState">{sourceLabel(item)}{status && " · " + status}</span>
    </span>
    {compact && <ChevronRightIcon size={16} />}
  </button>;
}

export default function ExtensionMarket({ host }) {
  const { market, closeMarket, open, off } = host;
  const [catalog, reload, refresh] = useListings(host);
  const [compact, setCompact] = useState(false);
  const [filter, setFilter] = useState("");
  const [query, setQuery] = useState("");
  const [selected, select] = useState(market.id.includes("/") ? "" : market.id);
  const [install, edit] = useState(() => {
    const parsed = githubInput(market.id);
    return !off && parsed ? { ...parsed, ref: market.ref || parsed.ref } : null;
  });
  const [busy, setBusy] = useState(false);
  const [launchAfterSave, setLaunch] = useState("");
  const modal = useRef(null);
  const search = useRef(null);
  const list = useRef(null);
  const detail = useRef(null);
  const loading = catalog.loading || (!off && host.loading);
  const all = useMemo(() => packages(host.items, catalog.listings), [host.items, catalog.listings]);
  const filtered = all.filter((item) => matches(item, query) && matches(item, filter));
  const unknown = !loading && selected && selected === market.id && !all.some((item) => item.id === selected);
  const current = filtered.find((item) => item.id === selected) || (!compact && !unknown && filtered[0]);
  const canAdd = !off && (catalog.access === "manage" || catalog.access === "operator");
  const candidate = canAdd && githubInput(query);
  const showing = !!current && compact;
  const error = catalog.error || host.error;
  const groups = [
    [t("Updates"), (i) => canAdd && i.update],
    [t("Installed"), (i) => !i.missing && !(canAdd && i.update)],
    [t("Official catalog"), (i) => i.missing && i.listing],
    [t("Saved data"), (i) => i.missing && !i.listing],
  ];

  useLayoutEffect(() => {
    const previous = document.activeElement;
    const node = modal.current;
    const resize = () => setCompact(node.clientWidth < 44 * parseFloat(getComputedStyle(document.documentElement).fontSize));
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(node);
    if (!install) (touchTyping() ? node : search.current).focus();
    return () => { observer.disconnect(); previous?.focus?.(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  usePanelHistory(compact, "gammaMarket", selected, (id) => select(id || ""), closeMarket);
  useLayoutEffect(() => {
    if (install) return;
    if (showing) detail.current?.focus({ preventScroll: true });
    else if (document.activeElement === document.body || !document.activeElement?.getClientRects().length) {
      modal.current?.focus({ preventScroll: true });
    }
  }, [showing, install]);
  useEffect(() => {
    if (detail.current) detail.current.scrollTop = 0;
  }, [current?.id]);
  const launch = useCallback((id) => { closeMarket(); open(id); }, [closeMarket, open]);
  // host.open reads the latest rendered view registry. The save response
  // alone doesn't mean the new view is mounted yet.
  useEffect(() => {
    if (launchAfterSave && host.enabled.some((i) => i.id === launchAfterSave)) launch(launchAfterSave);
  }, [host.enabled, launchAfterSave, launch]);

  async function toggle(enabled, thenOpen) {
    setBusy(true);
    try {
      await host.toggle(current, enabled);
      if (thenOpen) setLaunch(current.id);
    } catch { /* host.error includes the recovery action */ }
    finally { setBusy(false); }
  }
  function show(id) {
    edit(null);
    setFilter("");
    setQuery("");
    select(id);
  }
  function pick(id) {
    select(id);
    if (!compact) detail.current?.focus();
  }
  function back() {
    const previous = list.current?.querySelector('[aria-selected="true"]');
    select("");
    requestAnimationFrame(() => previous?.focus());
  }
  function keyDown(event) {
    if (event.defaultPrevented || composing(event) || install) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (showing) back();
      else if (query) setQuery("");
      else closeMarket();
    } else if (event.target === search.current && event.key === "Enter") {
      event.preventDefault();
      if (candidate) edit(candidate);
      else if (current || filtered.length) pick((current || filtered[0]).id);
    } else if (!stepList(event, search.current, [...list.current.querySelectorAll("button")])) {
      trapDialogTab(event);
    }
  }
  const note = error ? <FormNotice>{error} <button className="uiBtn sm" onClick={reload}>{t("Reload")}</button></FormNotice>
    : unknown && <FormNotice tone="info">{t("No extension matches “{query}”.", { query: selected })}</FormNotice>;

  return <>
    <DialogOverlay {...backdropPress(closeMarket)}>
      <div ref={modal} className={`reportModal marketModal${compact ? " compact" : ""}`} tabIndex={-1}
        role="dialog" aria-modal="true" aria-label={t("Extension marketplace")} onKeyDown={keyDown} inert={!!install}>
        <header className="extensionHeader reportModalTitle">
          {showing ? <button className="uiBtn sm ghost" onClick={back} aria-label={t("Back to extensions")}>
            <ChevronLeftIcon size={16} />{t("Extensions")}
          </button> : <>{!compact && <GridIcon size={20} />}{t("Extensions")}</>}
          {!off && !showing && catalog.access === "manage" &&
            <button className={`uiBtn sm ghost marketRefresh${compact ? " iconSq" : ""}`} disabled={catalog.refreshing}
              onClick={refresh} aria-label={t("Refresh catalog")} title={t("Refresh the official catalog from gammapdf.com")}>
              {catalog.refreshed ? <CheckIcon size={16} /> : <RefreshIcon size={16} />}
              <span role="status" className={compact ? "srOnly" : undefined}>
                {catalog.refreshing ? t("Refreshing…") : catalog.refreshed ? t("Catalog refreshed") : t("Refresh catalog")}
              </span>
            </button>}
          <button type="button" className="uiClose uiCloseLg" aria-label={t("Close extensions")} onClick={closeMarket}><XIcon size={16} /></button>
        </header>
        {off && <FormNotice tone="info">{t("Extensions are off for this tab.")}</FormNotice>}
        <div className="marketBody">
          <aside className="marketAside" hidden={showing}>
            <FilterField className="marketSearch" inputRef={search} data-find value={query} label={t("Search extensions")}
              placeholder={canAdd ? t("Search or paste a GitHub URL") : undefined}
              onChange={(value) => { setQuery(value); select(""); }} />
            {all.length > 8 && <Segmented value={filter} onChange={setFilter}
              options={[["", t("All")], ["@installed", t("Installed")], ["@official", t("Official")]]} />}
            {compact && note}
            <div className="marketList" ref={list}>
              {candidate && <button className="uiBtn marketCandidate" onClick={() => edit(candidate)}>
                <PlusIcon size={16} />{t("Add {repository} from GitHub…", { repository: candidate.repository })}
              </button>}
              <div role="listbox" aria-label={t("Extensions")}>
                {groups.map(([label, include]) => {
                  const rows = filtered.filter(include);
                  return rows.length ? <div key={label} role="group" aria-label={label}>
                    <div className="marketGroup">{label}<span>{rows.length}</span></div>
                    {rows.map((item) => <Entry key={item.id} item={item} active={current?.id === item.id}
                      select={select} open={pick} compact={compact} />)}
                  </div> : null;
                })}
              </div>
              {loading && !all.length ? <Empty loading>{t("Loading…")}</Empty> : null}
              {!filtered.length && !loading && !candidate && <Empty>{query ?
                t("No extension matches “{query}”.", { query }) : t("No extensions found.")}</Empty>}
            </div>
            <footer className="marketFooter">
              {canAdd && <button className="uiBtn" onClick={() => edit(candidate || {})}><PlusIcon size={16} />{t("Add from GitHub…")}</button>}
              <Link href="https://gammapdf.com/extensions/">{t("Extension directory")}</Link>
              <Link href="https://github.com/tim4431/Gamma/blob/main/docs/extensions/README.md">{t("Build an extension")}</Link>
            </footer>
          </aside>
          <SectionLookContext.Provider value="card">
            {current ? <MarketDetails key={current.id} host={host} item={current} busy={busy}
              access={catalog.access} toggle={toggle} edit={edit} launch={launch} detail={detail} problem={note} />
              : !compact && <div className="marketDetail">{note}
                {!loading && <Empty icon={GridIcon}>{candidate ? t("Check this GitHub repository to see what it adds.") : t("Select an extension to see its details.")}</Empty>}
              </div>}
          </SectionLookContext.Provider>
        </div>
      </div>
    </DialogOverlay>
    {install && !catalog.loading && <GitHubInstall initial={install} host={host} catalog={catalog} close={() => edit(null)} show={show} />}
  </>;
}
