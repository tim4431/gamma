// Mount each open view once. A tab or dock moves the same portal between
// slots. A modal is the only placement that traps focus or takes Escape.
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { composing } from "../shared/lib/hotkeys.js";
import { localeTag, t } from "../shared/i18n/i18n.js";
import { AlertCircleIcon, ArrowLeftIcon, ArrowRightIcon, BookIcon, CalendarIcon, CheckIcon, ChevronDownIcon, ClockIcon,
  CopyIcon, DownloadIcon, ExternalLinkIcon, FileIcon, FolderIcon, GridIcon, InfoIcon, SettingsIcon, StarIcon, TrashIcon, UploadIcon, PlusIcon,
  RefreshIcon, SearchIcon, SlidersIcon, XIcon } from "../shared/ui/Icons";
import { trapDialogTab } from "../shared/ui/listKeys.js";
import { backdropPress } from "../shared/ui/press.js";
import { DialogOverlay, useHeldFocus } from "../shared/ui/Surfaces";
import { StatusPill } from "../shared/ui/StatusPill";
import { ui, DraftProvider } from "./viewControls";
import { ExtensionQuestions } from "./ExtensionQuestion";
import { useJobEnd } from "../tasks/useTasks";
import Boundary from "./Boundary";
import { statePollMs } from "./client";
import { extensionIcon } from "./ExtensionButton";
import PermissionSheet from "./PermissionSheet";

const icons = Object.freeze({ Book: BookIcon, Calendar: CalendarIcon, Check: CheckIcon, ChevronDown: ChevronDownIcon,
  AlertCircle: AlertCircleIcon, ArrowLeft: ArrowLeftIcon, ArrowRight: ArrowRightIcon, Copy: CopyIcon, Download: DownloadIcon,
  File: FileIcon, Folder: FolderIcon, Grid: GridIcon, Info: InfoIcon, Settings: SettingsIcon, Star: StarIcon,
  Trash: TrashIcon, Upload: UploadIcon, X: XIcon,
  Clock: ClockIcon, ExternalLink: ExternalLinkIcon, Plus: PlusIcon, Refresh: RefreshIcon,
  Search: SearchIcon, Sliders: SlidersIcon });

// A package with only actions, commands or layouts needs no custom UI.
function Controls({ client, state, busy }) {
  const { gamma, item } = client;
  const timers = item.actions.filter((action) => action.schedule);
  const [result, setResult] = useState();
  const [problem, setProblem] = useState("");
  async function invoke(entry, run, args) {
    setProblem("");
    setResult(undefined);
    try {
      const value = await run(entry.id, args);
      if (!entry.background) setResult(value);
    } catch (error) { setProblem(error.message); }
  }
  const button = (type, entry, run) => (
    <button key={type + entry.id} className="uiBtn" disabled={busy} onClick={() => invoke(entry, run)}>{entry.title}</button>
  );
  return (
    <div className="extensionMessage">
      {item.description ? <p>{item.description}</p> : null}
      <div className="extensionActions">
        {item.commands.map((cmd) => button("cmd", cmd, gamma.commands.execute))}
        {item.layouts.map((preset) => button("layout", preset, gamma.layouts.apply))}
        {item.actions.filter((action) => !action.inputs).map((action) => button("action", action, gamma.backend.call))}
        {state.running ? <span role="status">{t("Running…")}</span> : null}
      </div>
      {item.actions.filter((action) => action.inputs).map((action) => (
        <ui.ActionForm key={action.id} action={action} busy={busy} onSubmit={(args) => invoke(action, gamma.backend.call, args)} />
      ))}
      {result !== undefined ? <pre>{JSON.stringify(result, null, 2)}</pre> : null}
      {timers.length ? <ui.ScheduleForm actions={timers} state={state} gamma={gamma} busy={busy} /> : null}
      {problem ? <p role="alert">{problem}</p> : null}
    </div>
  );
}

function Contents({ client, host, view, visible, close, confirmClose }) {
  const { item, gamma } = client;
  const [View, setView] = useState(null);
  const [broken, setBroken] = useState("");
  const retry = () => host.restart(item.id);
  const { state, error, pending } = useSyncExternalStore(client.subscribe, client.snapshot);
  useEffect(() => {
    if (!item.views.length) return undefined;
    let mounted = true;
    client.module().then((module) => {
      if (!mounted) return;
      if (typeof module.default !== "function") {
        const reason = t("The default export of ui.js must be a view function.");
        client.log("missing default export " + view.id, new Error(reason));
        setBroken(reason);
        return;
      }
      client.log("view " + view.id);
      setView(() => module.default);
    }).catch((cause) => {
      if (!mounted) return;
      setBroken(cause instanceof SyntaxError ? t("Check the JavaScript syntax in ui.js.") : t("Could not load ui.js."));
    });
    return () => { mounted = false; };
  }, [client, item, view.id]);

  const busy = pending || !!state?.running;
  const message = broken || error || state?.error;
  return (
    <>
      {item.css ? <link rel="stylesheet" href={client.asset("ui.css")} /> : null}
      {message ? (
        <div className="extensionAlert" role="alert">
          <span>{message}</span>
          {broken ? <button className="uiBtn sm" onClick={retry}>{t("Retry")}</button>
            : error ? <button className="uiBtn sm" onClick={client.reload}>{t("Reload")}</button> : null}
        </div>
      ) : null}
      {state && (View || !item.views.length) ? (
        <Boundary onError={(cause) => client.log("render " + view.id, cause)} fallback={
          <div className="extensionAlert" role="alert">{t("This extension failed to render.")}
            <button className="uiBtn sm" onClick={retry}>{t("Retry")}</button>
          </div>}>
          {View ? <View React={React} ui={ui} actions={item.actions} icons={icons} locale={localeTag()} state={state} busy={busy} gamma={gamma}
            viewId={view.id} visible={visible} close={close} confirmClose={confirmClose} navigation={host.navigation[view.key]} />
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
        data-extension-view={view.id} data-extension-location="dialog" data-size={view.size}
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
  // Only the host's close affordances consult this draft warning. A package
  // can close directly after saving, and never gets to veto a user decision.
  const warning = useRef(null);
  const confirmClose = useCallback((options) => {
    const entry = { options, asking: false };
    warning.current = entry;
    return () => { if (warning.current === entry) warning.current = null; };
  }, []);
  useLayoutEffect(() => () => { warning.current = null; }, []);
  async function requestClose() {
    const entry = warning.current;
    if (!entry) return close();
    if (entry.asking) return;
    entry.asking = true;
    try {
      const confirmed = await client.gamma.ui.confirm(entry.options);
      if (confirmed && warning.current === entry) close();
    } catch (error) {
      client.log("confirm close " + view.id, error);
      if (warning.current === entry) {
        warning.current = null;
        host.status(String(error?.message ?? error));
      }
    } finally { entry.asking = false; }
  }
  const content = <DraftProvider drafts={client.drafts} id={view.id}>
    <Contents client={client} host={host} view={view} visible={dialog || visible} close={close}
      confirmClose={dialog ? confirmClose : undefined} />
  </DraftProvider>;
  if (dialog) return <Dialog view={view} close={requestClose}><StatusPill pill={host.dialogNotice} />{content}</Dialog>;
  const activate = view.location === "tab" && host.tab !== view.key ? () => host.activateTab(view.key) : undefined;
  return createPortal(
    <div className="extensionView" data-extension={view.item.id} data-extension-view={view.id} data-extension-location={view.location}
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
      if (typeof module.activate !== "function") throw new Error(t("Missing activate function in ui.js."));
      const stop = await module.activate(gamma);
      client.log("activate");
      if (typeof stop !== "function") return;
      if (alive) cleanup = stop;
      else stop();
    }).catch((err) => {
      if (!alive) return;
      client.log("activate", err);
      host.status(String(err?.message ?? err));
    });
    return () => {
      alive = false;
      try { cleanup?.(); } catch (err) { host.status(err.message); }
    };
  }, [client, gamma, item.activate, host.status]);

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
    const timer = setTimeout(client.reload, statePollMs(state));
    return () => clearTimeout(timer);
  }, [client, open, state, pending, error]);
  return <>
    {views.map((view) => <PlacedView key={view.key} view={view} client={client} host={host} />)}
    {question && <PermissionSheet item={item} names={[question.name]} close={client.dismiss}
      answer={(answers) => client.answer(answers[question.name], grants?.[question.name])} />}
  </>;
}

export default function ExtensionWindows({ host, tasks }) {
  const question = useSyncExternalStore(host.questions.subscribe, host.questions.snapshot);
  const asking = question && host.installed.find((client) => client.item.id === question.item.id);
  useJobEnd(tasks, ["extension"], (job) => {
    const client = host.installed.find(({ item }) => item.id === job.params.extension);
    if (client && !client.snapshot().pending) client.reload();
  });
  return <>
    {host.installed.map((client) => <Runtime key={client.instance} host={host} client={client} />)}
    {asking?.item.css && question.kind === "dialog" && !host.openViews.some((view) => view.item.id === asking.item.id) &&
      <link rel="stylesheet" href={asking.asset("ui.css")} />}
    {asking && <ExtensionQuestions item={asking.item} ui={ui} gamma={asking.gamma} log={asking.log} question={question} />}
  </>;
}
