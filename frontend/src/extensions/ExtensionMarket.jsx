import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { t } from "../shared/i18n/i18n.js";
import { composing } from "../shared/lib/hotkeys.js";
import { touchTyping } from "../shared/lib/pointer.js";
import { usePanelHistory } from "../shared/lib/usePanelHistory";
import { ArrowUpDownIcon, ChevronLeftIcon, ChevronRightIcon, PuzzleIcon, PlusIcon, SlidersIcon, XIcon } from "../shared/ui/Icons";
import { stepList, trapDialogTab } from "../shared/ui/listKeys.js";
import { MenuSelect } from "../shared/ui/Menus";
import { backdropPress } from "../shared/ui/press.js";
import { DialogOverlay, useHeldFocus } from "../shared/ui/Surfaces";
import { Empty, FormNotice, SectionLookContext, Segmented } from "../settings/SettingsKit";
import { FilterField } from "../settings/ScrollBox";
import { DIRECTORY, GUIDE, SORTS, channelIn, githubInput, inTab, matches, reviewOf, withChannel } from "./market";
import MarketDetails, { Link, Origin, Stars, Tile, unavailable } from "./MarketDetails";
import { DirectoryNote, MarketSheet, RefreshButton } from "./MarketParts";
import { unanswered } from "./permissions";
import { useMarket } from "./useMarket";

function Entry({ item, active, compact, busy, canInstall, select, open, edit }) {
  const release = item.update;
  const install = item.missing && item.listing && !item.incompatible && !item.withdrawn;
  const status = item.incompatible ? t("Unavailable") : item.withdrawn ? t("Withdrawn")
    : item.missing ? "" : item.enabled ? t("Enabled") : t("Off");
  const action = canInstall && (release || install);
  return <li className={`marketItem${active ? " active" : ""}${action ? " hasAction" : ""}`} data-id={item.id}>
    <button className="marketItemMain" type="button" aria-current={active || undefined}
      onFocus={() => { if (!compact) select(item.id); }} onClick={() => open(item.id)}>
      <Tile item={item} />
      <span className="marketItemText">
        <span className="marketName">{item.name}</span>
        <span className="marketSummary">{item.incompatible ? unavailable(item) : item.description || item.id}</span>
        <span className="marketState">
          {item.publisher && <span className="marketPublisher">{item.publisher}</span>}
          {!item.missing || item.channel === "official" ? <Origin item={item} /> : null}
          <Stars count={item.stars} />
          {status && !action && <span className={item.withdrawn ? "marketHeld" : item.enabled ? "marketOn" : undefined}>{status}</span>}
        </span>
      </span>
      {compact && !action && <ChevronRightIcon size={16} />}
    </button>
    {action ? <button type="button" className={`uiBtn sm marketItemAction${release ? " primary" : ""}`} disabled={busy} onClick={() => edit(reviewOf(release || item.listing))}
      aria-label={release ? t("Update {name}…", { name: item.name }) : t("Install {name}…", { name: item.name })}>
      {release ? t("Update…") : t("Install…")}
    </button> : null}
  </li>;
}

export default function ExtensionMarket({ host }) {
  const { market: asked, closeMarket, open, off } = host;
  const market = useMarket(host);
  const { all, updates, canInstall, canAdd } = market;
  const [compact, setCompact] = useState(false);
  const [chosenTab, setTab] = useState("");
  const [sort, setSort] = useState("stars");
  const [query, setQuery] = useState("");
  const [selected, select] = useState(asked.id.includes("/") ? "" : asked.id);
  const [page, turn] = useState(asked.page || "");
  // The one dialog over the marketplace: {repository…} reviews an install,
  // {remove} uninstalls, {updates} applies several, {publish} submits,
  // {enable, apply} asks for the permissions of a package being turned on.
  const [sheet, setSheet] = useState(() => {
    const parsed = githubInput(asked.id);
    return !off && parsed ? { ...parsed, ref: asked.ref || parsed.ref } : null;
  });
  const [busy, setBusy] = useState(false);
  const [launchAfterSave, setLaunch] = useState("");
  const modal = useRef(null);
  const search = useRef(null);
  const list = useRef(null);
  const detail = useRef(null);
  const loading = market.loading || (!off && host.loading);
  const reading = loading || market.reading;
  const picked = all.find((item) => item.id === selected);
  // A link to an extension the directory lacks opens where its row is.
  const tab = chosenTab === "updates" && !updates.length ? "installed"
    : chosenTab || (picked && !inTab(picked, "discover") ? "installed" : "discover");
  const filtered = all.filter((item) => inTab(item, tab, query) && matches(item, query)).sort(SORTS[tab === "discover" ? sort : "name"]);
  // Without a directory nobody can say that it lacks one.
  const unknown = !reading && !market.unread && selected && selected === asked.id && !picked;
  // A withdrawn one has no row, and its page says why.
  const linked = selected && selected === asked.id && !query && picked;
  const current = filtered.find((item) => item.id === selected) || linked || (!compact && !unknown && filtered[0]) || null;
  const candidate = canAdd && githubInput(query);
  const showing = !!current && compact;
  const error = market.error || host.error;
  const count = (id) => all.filter((item) => inTab(item, id) && !item.missing).length;

  useLayoutEffect(() => {
    const previous = document.activeElement;
    const node = modal.current;
    const resize = () => setCompact(node.clientWidth < 44 * parseFloat(getComputedStyle(document.documentElement).fontSize));
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(node);
    if (!sheet) (touchTyping() ? node : search.current).focus();
    return () => { observer.disconnect(); previous?.focus?.(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  usePanelHistory(compact, "gammaMarket", selected, (id) => select(id || ""), closeMarket);
  useLayoutEffect(() => {
    if (sheet) return;
    if (showing) detail.current?.focus({ preventScroll: true });
    else if (document.activeElement === document.body || !document.activeElement?.getClientRects().length) {
      modal.current?.focus({ preventScroll: true });
    }
  }, [showing, sheet]);
  useHeldFocus(modal, !sheet);
  useEffect(() => {
    if (detail.current) detail.current.scrollTop = 0;
  }, [current?.id]);
  const launch = useCallback((id) => { closeMarket(); open(id); }, [closeMarket, open]);
  // host.open reads the latest rendered view registry. The save response
  // alone doesn't mean the new view is mounted yet.
  useEffect(() => {
    if (launchAfterSave && host.enabled.some((i) => i.id === launchAfterSave)) launch(launchAfterSave);
  }, [host.enabled, launchAfterSave, launch]);

  async function run(operation) {
    setBusy(true);
    try { await operation(); return true; }
    catch { return false; /* host.error includes the recovery action */ }
    finally { setBusy(false); }
  }
  async function toggle(item, enabled, thenOpen, grants) {
    if (enabled && !grants && unanswered(item).length) setSheet({ enable: item, apply: (answers) => toggle(item, true, thenOpen, answers) });
    else if (await run(() => host.toggle(item, enabled, grants)) && thenOpen) setLaunch(item.id);
  }
  const save = (item, changes) => run(() => host.save(item, { enabled: item.enabled, ...changes }));
  // The list moves on: to its first row, or on a phone back to the list.
  function leave() {
    select("");
    turn("");
  }
  function find(text) {
    setQuery(text);
    leave();
  }
  // Another extension opens on its first page. Options is asked for by name.
  function choose(id) {
    if (id !== current?.id) turn("");
    select(id);
  }
  function show(id) {
    setSheet(null);
    if (!id) {
      // Uninstalled. Its page stays where there is something left to say.
      if (!current?.listing && !current?.revision) leave();
      return;
    }
    setQuery("");
    setTab("");
    choose(id);
  }
  function pick(id) {
    choose(id);
    if (!compact) detail.current?.focus();
  }
  function back() {
    const previous = list.current?.querySelector('[aria-current="true"]');
    select("");
    requestAnimationFrame(() => previous?.focus());
  }
  function keyDown(event) {
    if (event.defaultPrevented || composing(event) || sheet) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (showing) back();
      else if (query) setQuery("");
      else closeMarket();
    } else if (event.target === search.current && event.key === "Enter") {
      event.preventDefault();
      if (candidate) setSheet(candidate);
      else if (current || filtered.length) pick((current || filtered[0]).id);
    } else if (!stepList(event, search.current, [...list.current.querySelectorAll(".marketItemMain, .marketCandidate")])) {
      trapDialogTab(event);
    }
  }
  const note = error ? <FormNotice>{error} <button type="button" className="uiBtn sm" onClick={market.retry}>{t("Reload")}</button></FormNotice>
    : unknown && <FormNotice tone="info">{t("No extension matches “{query}”.", { query: selected })}</FormNotice>;
  const nothing = query ? t("No extension matches “{query}”.", { query })
    : tab === "discover" ? market.online === false ? t("The extension directory is off on this server.") : t("No extensions are listed yet.") : off ? t("Extensions are off for this tab.") : t("No extensions are installed on this server.");

  return <>
    <DialogOverlay {...backdropPress(closeMarket)}>
      <div ref={modal} className={`reportModal marketModal${compact ? " compact" : ""}`} tabIndex={-1}
        role="dialog" aria-modal="true" aria-label={t("Extension marketplace")} onKeyDown={keyDown} inert={!!sheet}>
        <header className="extensionHeader reportModalTitle">
          {showing ? <button type="button" className="uiBtn sm ghost" onClick={back} aria-label={t("Back to extensions")}>
            <ChevronLeftIcon size={16} />{t("Extensions")}
          </button> : <>{!compact && <PuzzleIcon size={20} />}{t("Extensions")}</>}
          {canAdd && !showing && market.online && <RefreshButton market={market} compact={compact} />}
          <button type="button" className="uiClose uiCloseLg" aria-label={t("Close extensions")} onClick={closeMarket}><XIcon size={16} /></button>
        </header>
        {off && <FormNotice tone="info">{t("Extensions are off for this tab.")}</FormNotice>}
        <div className="marketBody">
          <aside className="marketAside" hidden={showing}>
            <div className="marketTools">
              <FilterField className="marketSearch" inputRef={search} data-find value={query} label={t("Search extensions")}
                placeholder={canAdd ? t("Search or paste a GitHub URL") : undefined}
                onChange={find} />
              {tab === "discover" && !!market.listings.length && !!market.community.length && <MenuSelect icon={SlidersIcon} iconOnly names
                label={t("Show")} value={channelIn(query)} onChange={(channel) => find(withChannel(query, channel))}
                options={[["", t("Everything")], ["official", t("Official")], ["community", t("Community")]]} />}
              {tab === "discover" && <MenuSelect icon={ArrowUpDownIcon} iconOnly names label={t("Sort by")} value={sort} onChange={setSort}
                options={[["stars", t("Most starred")], ["updated", t("Recently updated")], ["name", t("Name")]]} />}
            </div>
            <nav className="marketTabs" aria-label={t("Extensions")}>
              <Segmented value={tab} onChange={(id) => { setTab(id); leave(); }} options={[
                ["discover", t("Discover")], ["installed", t("Installed"), null, "", off ? null : count("installed")],
                ...(updates.length ? [["updates", t("Updates"), null, "", updates.length]] : [])]} />
            </nav>
            {compact && note}
            <DirectoryNote market={market} />
            <div className="marketList" ref={list}>
              {candidate && <button type="button" className="uiBtn marketCandidate" onClick={() => setSheet(candidate)}>
                <PlusIcon size={16} />{t("Add {repository} from GitHub…", { repository: candidate.repository })}
              </button>}
              {tab === "updates" && updates.length > 1 && <button type="button" className="uiBtn marketCandidate" onClick={() => setSheet({ updates })}>{t("Update all…")}</button>}
              <ul aria-label={t("Extensions")}>
                {filtered.map((item) => <Entry key={item.id} item={item} active={current?.id === item.id} busy={busy} canInstall={canInstall}
                  select={choose} open={pick} compact={compact} edit={setSheet} />)}
              </ul>
              {!filtered.length && !candidate && ((tab === "discover" ? reading : loading) ? <Empty loading>{t("Loading…")}</Empty> : <Empty>{nothing}</Empty>)}
            </div>
            <footer className="marketFooter">
              {canAdd && <button type="button" className="uiBtn" onClick={() => setSheet(candidate || {})}><PlusIcon size={16} />{t("Add from GitHub…")}</button>}
              <span className="marketLinks">
                <button type="button" className="crumbBtn marketLink" onClick={() => setSheet({ publish: {} })}>{t("Publish an extension…")}</button>
                <Link href={GUIDE}>{t("Build one")}</Link>
                <Link href={DIRECTORY}>gammapdf.com</Link>
              </span>
            </footer>
          </aside>
          <SectionLookContext.Provider value="card">
            {current ? <MarketDetails key={current.id} host={host} market={market} item={current} page={page} turn={turn} busy={busy}
              toggle={toggle} save={save} edit={setSheet} publish={(publish) => setSheet({ publish })} launch={launch} detail={detail} problem={note} />
              : !compact && <div className="marketDetail">{note}
                {(candidate || !reading) && <Empty icon={PuzzleIcon}>{candidate ? t("Check this GitHub repository to see what it adds.") : t("Select an extension to see its details.")}</Empty>}
              </div>}
          </SectionLookContext.Provider>
        </div>
      </div>
    </DialogOverlay>
    <MarketSheet sheet={sheet} host={host} market={market} edit={setSheet} show={show} />
  </>;
}
