// Mount each open view once. A tab or dock moves the same portal between
// slots. A modal is the only placement that traps focus or takes Escape.
import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { composing } from "../shared/lib/hotkeys.js";
import { localeTag, t } from "../shared/i18n/i18n.js";
import { BookIcon, CalendarIcon, CheckIcon, ChevronDownIcon, ClockIcon, ExternalLinkIcon, PlusIcon,
  RefreshIcon, SearchIcon, SlidersIcon, XIcon } from "../shared/ui/Icons";
import { trapDialogTab } from "../shared/ui/listKeys.js";
import { backdropPress } from "../shared/ui/press.js";
import { DialogOverlay, useHeldFocus } from "../shared/ui/Surfaces";
import { Field } from "../settings/DialogKit";
import { useJobEnd } from "../tasks/useTasks";
import Boundary from "./Boundary";
import { extensionIcon } from "./ExtensionButton";
import PermissionSheet from "./PermissionSheet";

const icons = { Book: BookIcon, Calendar: CalendarIcon, Check: CheckIcon, ChevronDown: ChevronDownIcon,
  Clock: ClockIcon, ExternalLink: ExternalLinkIcon, Plus: PlusIcon, Refresh: RefreshIcon,
  Search: SearchIcon, Sliders: SlidersIcon };

// A package with only actions, commands or layouts needs no custom UI.
function Controls({ client, state, busy }) {
  const { gamma, item } = client;
  const timers = item.actions.filter((action) => action.schedule);
  const [result, setResult] = useState();
  const [problem, setProblem] = useState("");
  const [saved, setSaved] = useState(false);
  async function save(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const entries = timers.map(({ id }) => [id, data.get("action." + id).trim()]);
    const schedules = Object.fromEntries(entries.filter(([, value]) => value));
    setProblem("");
    setSaved(false);
    try {
      await gamma.configure({ zone: data.get("zone").trim(), schedules });
      setSaved(true);
    } catch (error) { setProblem(error.message); }
  }
  const button = (type, entry, run) => (
    <button key={type + entry.id} className="uiBtn" disabled={busy} onClick={async () => {
      setProblem("");
      setResult(undefined);
      try {
        const value = await run(entry.id);
        if (!entry.background) setResult(value);
      } catch (error) { setProblem(error.message); }
    }}>{entry.title}</button>
  );
  return (
    <div className="extensionMessage">
      {item.description ? <p>{item.description}</p> : null}
      <div className="extensionActions">
        {item.commands.map((cmd) => button("cmd", cmd, gamma.commands.execute))}
        {item.layouts.map((preset) => button("layout", preset, gamma.layouts.apply))}
        {item.actions.map((action) => button("action", action, gamma.backend.call))}
        {state.running ? <span role="status">{t("Running…")}</span> : null}
      </div>
      {result !== undefined ? <pre>{JSON.stringify(result, null, 2)}</pre> : null}
      {timers.length ? (
        <form key={state.revision} className="settingsForm extensionTriggers" onSubmit={save} onChange={() => setSaved(false)}>
          <h3>{t("Custom schedule (cron)")}</h3>
          <p>{t("Leave a schedule empty to run that action manually.")}</p>
          <Field label={t("Time zone")}>
            <input className="aiKeyInput" name="zone" required defaultValue={state.zone} disabled={busy} />
          </Field>
          {timers.map(({ id, title }) => (
            <Field key={id} label={title}>
              <input className="aiKeyInput" name={"action." + id} placeholder="0 8 * * 1-5"
                defaultValue={state.schedules[id] || ""} disabled={busy} />
            </Field>
          ))}
          <div className="extensionActions">
            <button className="uiBtn primary" type="submit" disabled={busy}>{t("Save")}</button>
            {saved ? <span role="status">{t("Saved")}</span> : null}
          </div>
        </form>
      ) : null}
      {problem ? <p role="alert">{problem}</p> : null}
    </div>
  );
}

function Contents({ client, host, view, visible, close }) {
  const { item, gamma } = client;
  const [View, setView] = useState(null);
  const [broken, setBroken] = useState(false);
  const { state, error, pending } = useSyncExternalStore(client.subscribe, client.snapshot);
  useEffect(() => {
    if (!item.views.length) return undefined;
    let mounted = true;
    client.module().then((module) => {
      if (!mounted) return;
      if (typeof module.default !== "function") throw new Error(t("The extension has no view."));
      setView(() => module.default);
    }).catch(() => { if (mounted) setBroken(true); });
    return () => { mounted = false; };
  }, [client, item]);

  const busy = pending || !!state?.running;
  const message = broken ? t("Could not load the extension. Reload Gamma and try again.") : error || state?.error;
  return (
    <>
      {item.css ? <link rel="stylesheet" href={client.asset("ui.css")} /> : null}
      {message ? (
        <div className="extensionAlert" role="alert">
          <span>{message}</span>
          {error ? <button className="uiBtn sm" onClick={client.reload}>{t("Reload")}</button> : null}
        </div>
      ) : null}
      {state && (View || !item.views.length) ? (
        <Boundary fallback={<div className="extensionMessage" role="alert">{t("This extension failed to render.")}</div>}>
          {View ? <View React={React} icons={icons} locale={localeTag()} state={state} busy={busy} gamma={gamma}
            viewId={view.id} visible={visible} close={close} navigation={host.navigation[view.key]} />
            : <Controls client={client} state={state} busy={busy} />}
        </Boundary>
      ) : !message ? <div role="status" className="extensionMessage">{t("Loading…")}</div> : null}
    </>
  );
}

function Dialog({ view, close, children }) {
  const item = view.item;
  const Icon = extensionIcon(item);
  const modal = useRef(null);
  useLayoutEffect(() => {
    const previous = document.activeElement;
    const node = modal.current;
    node.focus();
    // A view can replace the focused form with its results, which sends
    // focus to the document. Keep Escape and Tab inside the dialog.
    const recover = new MutationObserver(() => {
      if (document.activeElement === document.body) node.focus({ preventScroll: true });
    });
    recover.observe(node, { childList: true, subtree: true });
    return () => { recover.disconnect(); previous?.focus?.(); };
  }, []);
  useHeldFocus(modal);
  return (
    <DialogOverlay {...backdropPress(close)}>
      <div className="reportModal extensionWindow" data-extension={item.id} role="dialog" aria-modal="true"
        aria-label={view.title} ref={modal} tabIndex={-1} onKeyDown={(event) => {
          if (event.defaultPrevented || composing(event)) return;
          if (event.key === "Escape") { event.stopPropagation(); close(); }
          else trapDialogTab(event);
        }}>
        <header className="extensionHeader reportModalTitle">
          <Icon size={20} />{view.title}
          <button type="button" className="uiClose uiCloseLg" onClick={close} aria-label={t("Close")}><XIcon /></button>
        </header>
        {children}
      </div>
    </DialogOverlay>
  );
}

function PlacedView({ client, host, view }) {
  const slot = host.slot(view.key);
  const visible = useSyncExternalStore(slot.subscribe, slot.visible);
  const close = () => host.close(view.key);
  const dialog = view.location === "dialog";
  const content = <Contents client={client} host={host} view={view} visible={dialog || visible} close={close} />;
  if (dialog) return <Dialog view={view} close={close}>{content}</Dialog>;
  const activate = view.location === "tab" && host.tab !== view.key ? () => host.activateTab(view.key) : undefined;
  return createPortal(
    <div className="extensionView" data-extension={view.item.id} data-extension-view={view.id}
      onPointerDownCapture={activate} onFocusCapture={activate}
      role="region" aria-label={view.title}>{content}</div>, slot.element);
}

function Runtime({ client, host }) {
  const { item, gamma } = client;
  const { state, pending, error, question } = useSyncExternalStore(client.subscribe, client.snapshot);
  const views = host.openViews.filter((view) => view.item.id === item.id);
  const open = views.length > 0;
  const { revision, grants } = host.enabled.find((entry) => entry.id === item.id) || {};

  useEffect(() => {
    if (!item.activate) return undefined;
    let alive = true;
    let cleanup;
    client.module().then(async (module) => {
      if (!alive) return;
      if (typeof module.activate !== "function") throw new Error(t("Unknown extension contribution."));
      const stop = await module.activate(gamma);
      if (typeof stop !== "function") return;
      if (alive) cleanup = stop;
      else stop();
    }).catch((err) => { if (alive) host.status(err.message); });
    return () => {
      alive = false;
      try { cleanup?.(); } catch (err) { host.status(err.message); }
    };
  }, [client, gamma, item, host.status]);

  useEffect(() => {
    if (host.pageId) client.emit("page.opened", { id: host.pageId });
    return () => { if (host.pageId) client.emit("page.closed", { id: host.pageId }); };
  }, [client, host.pageId]);

  useEffect(() => {
    const previous = client.snapshot();
    if (!previous.pending && (open || previous.state)) client.reload();
  }, [client, open, revision]);
  useEffect(() => {
    if (!open || !state || pending || error) return undefined;
    // The shared job listing signals completions. A slow read catches
    // another device's writes and jobs missed while this tab was asleep.
    const timer = setTimeout(client.reload, state.running ? 5000 : 60000);
    return () => clearTimeout(timer);
  }, [client, open, state, pending, error]);
  return <>
    {views.map((view) => <PlacedView key={view.key} view={view} client={client} host={host} />)}
    {question && <PermissionSheet item={item} names={[question.name]} close={client.dismiss}
      answer={(answers) => client.answer(answers[question.name], grants?.[question.name])} />}
  </>;
}

export default function ExtensionWindows({ host, tasks }) {
  useJobEnd(tasks, ["extension"], (job) => {
    const client = host.installed.find(({ item }) => item.id === job.params.extension);
    if (client && !client.snapshot().pending) client.reload();
  });
  return host.installed.map((client) => (
    <Runtime key={host.scope + ":" + client.item.id + ":" + client.item.build} host={host} client={client} />
  ));
}
