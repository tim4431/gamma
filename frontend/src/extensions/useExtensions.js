// Account activation is shared. Open views, their clients and layout are
// scoped to this browser's workspace. No extension handle is a page id.
import { useEffect, useMemo, useRef, useState } from "react";
import { apiJson, jsonInit } from "../shared/lib/utils";
import { onWake } from "../shared/lib/wake.js";
import { sameJson } from "../shared/lib/keepIfSame.js";
import { useStableActions } from "../shared/lib/stableActions.js";
import { t } from "../shared/i18n/i18n.js";
import { dockSide } from "../workspace/dockLayout.js";
import { base, createClient } from "./client";
import { createSlot, isExtensionTab, viewsOf } from "./model";
import { changeButton, extensionLaunchers, launchView } from "./launchers";
import { chatOffers } from "./permissions";
import { createQuestions } from "./interactions.js";
import { createDiagnostics } from "./diagnostics.js";

const empty = { items: [], loading: true };
const mode = new URLSearchParams(window.location.search).get("extensions");
const disabled = mode === "off";
const preview = !!window.__GAMMA_EXTENSION_DEV__;
const clientKey = (item, restarts) => item.id + "@" + item.build + ":" + (restarts[item.id] || 0);

export function useExtensions(owner, options) {
  const { workspaceId, pageId, tabs, layout } = options;
  const scope = owner && workspaceId && !disabled ? owner + "@" + workspaceId : "";
  const [catalog, setCatalog] = useState(empty);
  const [explorer, setExplorer] = useState(null);
  const [selected, select] = useState({});
  const [dialog, showDialog] = useState("");
  const [docks, showDocks] = useState([]);
  const [navigation, navigate] = useState({});
  const [beforePreset, rememberLayout] = useState(null);
  // What packages quoted for the next chat message (gamma.chat.quote), until
  // the chat, which may still be loading, takes it into its composer.
  const [quotes, holdQuotes] = useState([]);
  const pending = useRef(0);
  const writes = useMemo(() => ({ count: 0, refresh: false }), [owner]);
  const current = catalog.owner === owner && scope ? catalog : empty;
  const enabled = useMemo(() => current.items.filter((item) => item.enabled), [current.items]);
  const chatExtensions = useMemo(() => chatOffers(enabled), [enabled]);
  const launchers = useMemo(() => extensionLaunchers(enabled, options.buttons), [enabled, options.buttons]);
  const views = useMemo(() => launchers.flatMap((launcher) => launcher.views), [launchers]);
  const byKey = useMemo(() => new Map(views.map((v) => [v.key, v])), [views]);
  const tab = scope && selected.scope === scope ? selected.id : "";
  const clients = useMemo(() => new Map(), [scope]);
  const questions = useMemo(createQuestions, [scope]);
  const diagnostics = useMemo(() => mode === "debug" || preview ? createDiagnostics() : null, [scope]);
  const handoff = useMemo(() => new Map(), [scope]);
  const [previewError, setPreviewError] = useState("");
  const [restarts, restart] = useState({});
  const slots = useMemo(() => new Map(), [scope]);

  async function request(path = "", init, report = true) {
    if (writes.count) {
      // Concurrent saves can finish out of order. Reconcile once they settle.
      writes.refresh = true;
      if (!init) return;
    }
    const sequence = ++pending.current;
    if (init) writes.count++;
    try {
      const { extensions } = await apiJson(base + path, init);
      if (pending.current === sequence) setCatalog((prev) => (
        prev.owner === owner && !prev.error && sameJson(prev.items, extensions) ? prev : { owner, items: extensions }
      ));
      return extensions;
    } catch (error) {
      if (report && pending.current === sequence) {
        setCatalog((prev) => ({ ...(prev.owner === owner ? prev : empty), owner, loading: false, error: error.message }));
      }
      throw error;
    } finally {
      if (init && !--writes.count && writes.refresh) {
        writes.refresh = false;
        actions.reload();
      }
    }
  }

  const actions = useStableActions({
    reload: () => request().catch(() => {}),
    browse: (id = "", ref = "", page = "") => {
      options.onBrowse();
      setExplorer({ owner, id, ref, page });
    },
    closeMarket: () => setExplorer(null),
    manage: (operation, payload) => request("/market/" + operation, jsonInit("POST", payload), false),
    toggle: (item, active, grants) => actions.save(item, {
      enabled: active, grants,
      ...(!item.revision ? { zone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" } : {}),
    }),
    // Something outside the package's own views changed its data: the chat.
    refresh: (id) => {
      const client = installed.find(({ item }) => item.id === id);
      if (client?.snapshot().state) client.reload();
    },
    context: () => ({ scope, workspaceId, pageId: pageId || null, canEdit: options.canEdit }),
    status: options.onStatus,
    postPill: options.postPill,
    restart: (id) => restart((prev) => ({ ...prev, [id]: (prev[id] || 0) + 1 })),
    previewChanged: (event) => {
      const change = event.detail;
      if (!change?.id || !change.build) return;
      event.preventDefault();
      setPreviewError(change.error || "");
      if (change.kind === "error") {
        options.onStatus(t("Extension reload failed. Check Extension diagnostics."));
        return;
      }
      const client = installed.find((entry) => entry.item.id === change.id);
      if (client && change.build !== client.item.build) {
        if (change.kind === "css" && change.previous === client.item.build) {
          clients.delete(clientKey(client.item, restarts));
          client.restyle(change.build, change.css);
          clients.set(clientKey(client.item, restarts), client);
          setCatalog((prev) => ({ ...prev, items: prev.items.map((item) => item.id === change.id
            ? { ...item, build: change.build, css: change.css } : item) }));
        } else if (change.kind !== "package") {
          // A fresh module gets a new client. Copy only opted-in view drafts,
          // never old callbacks, pending requests, listeners or permissions.
          const values = new Map([...client.drafts].map(([id, map]) => [id, new Map(map)]));
          handoff.set(change.id, { build: change.build, values });
        }
      }
      actions.reload();
    },
    quote: (text) => {
      showDialog(""); // it would cover the chat
      holdQuotes((prev) => [...prev, text]);
      options.onChat();
    },
    quotesTaken: (taken) => holdQuotes((prev) => prev.filter((text) => !taken.includes(text))),
    adopt: options.onJob,
    activateTab: options.onActivateTab,
    applyLayout: (slots) => {
      rememberLayout((old) => old?.scope === scope && old.pageId === pageId ? old : { scope, pageId, layout });
      options.onLayout(slots);
    },
    restoreLayout: () => {
      if (beforePreset?.scope === scope && beforePreset.pageId === pageId) options.onRestoreLayout(beforePreset.layout);
      rememberLayout(null);
    },
    openPage: options.onPage,
    importPdf: (url) => options.canEdit && options.onImport(url),
    createPage: (title) => options.canEdit && options.onCreate(title),
    focusTab: (id) => select({ scope, id }),
    slot: (id) => {
      if (!slots.has(id)) slots.set(id, createSlot());
      return slots.get(id);
    },
    close: (key) => {
      const view = byKey.get(key);
      if (view?.location === "tab") options.onCloseTabs([key]);
      else if (view?.location === "dock") {
        showDocks((old) => old.filter((id) => id !== key));
        options.onCloseDock(key);
      } else showDialog((open) => open === key ? "" : open);
    },
    changeButton: (id, patch) => options.setButtons((prev) => changeButton(prev, id, patch)),
    // Settings, at the button's place on the top bar.
    arrange: (id) => {
      setExplorer(null);
      options.onArrange(id);
    },
    open: (id, target, viewId) => {
      const view = launchView(launchers.find((l) => l.item.id === id), viewId, target);
      if (!view) { actions.browse(id); return; }
      const { key } = view;
      options.onLaunch(view);
      if (target != null) navigate((prev) => ({ ...prev, [key]: { target } }));
      showDialog(view.location === "dialog" ? key : "");
      if (view.location === "tab") options.onTab(key, view.title);
      if (view.location === "dock") showDocks((prev) => prev.includes(key) ? prev : [...prev, key]);
    },
    save: (item, changes) => request("/" + item.id, jsonInit("PUT", { revision: item.revision, build: item.build, ...changes })),
    forget: (item) => options.confirm({
      title: t("Clear data for {name}?", { name: item.name }),
      message: t("This permanently deletes your extension settings, stored data and Inbox entries from this server."),
      confirmLabel: t("Clear data"), danger: true,
      onConfirm: () => request("/" + item.id, jsonInit("DELETE", { revision: item.revision })).catch(() => {}),
    }),
    reconcile: () => {
      if (current.loading || current.error || !scope) return;
      const valid = (id, location) => byKey.get(id)?.location === location;
      const gone = tabs.map((row) => row.id).filter((id) => isExtensionTab(id) && !valid(id, "tab"));
      if (gone.length) options.onCloseTabs(gone);
      if (tab && !tabs.some((row) => row.id === tab)) select({});
      if (dialog && !valid(dialog, "dialog")) showDialog("");
      for (const id of docks) {
        if (!valid(id, "dock")) {
          showDocks((old) => old.filter((key) => key !== id));
          options.onCloseDock(id);
        } else if (!dockSide(layout, id)) {
          options.placeDock(id);
        }
      }
    },
  });

  // Public directory links open a detail or prefill the repository fields.
  // Checking the repository always requires a separate user action.
  useEffect(() => {
    if (!options.ready || !owner || disabled) return;
    const url = new URL(window.location.href);
    const id = url.searchParams.get("extension");
    if (!id) return;
    const ref = url.searchParams.get("ref") || "";
    url.searchParams.delete("extension");
    url.searchParams.delete("ref");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    actions.browse(id, ref);
  }, [options.ready, owner, actions.browse]);

  useEffect(() => {
    setCatalog(empty);
    if (!owner || disabled) return undefined;
    actions.reload();
    const stop = onWake(actions.reload);
    window.addEventListener("gamma:extensions", actions.reload);
    return () => {
      stop();
      window.removeEventListener("gamma:extensions", actions.reload);
      pending.current++;
    };
  }, [owner, actions.reload]);

  // The CLI refreshes the catalog in this tab instead of reloading the app.
  useEffect(() => {
    if (!preview || disabled) return undefined;
    window.addEventListener("gamma:extension-dev", actions.previewChanged);
    return () => window.removeEventListener("gamma:extension-dev", actions.previewChanged);
  }, [actions.previewChanged]);

  // A window without a live page socket can still be running listeners.
  useEffect(() => {
    if (!enabled.length) return undefined;
    const timer = setInterval(() => { if (!document.hidden) actions.reload(); }, 60000);
    return () => clearInterval(timer);
  }, [enabled.length, actions.reload]);

  useEffect(() => {
    showDialog("");
    showDocks([]);
    navigate({});
    holdQuotes([]);
    return () => { for (const client of clients.values()) client.dispose(); clients.clear(); };
  }, [clients]);

  // Keep a client across a settings save, dispose it on disable or update.
  const installed = useMemo(() => enabled.map((item) => {
    const key = clientKey(item, restarts);
    if (!clients.has(key)) {
      const next = handoff.get(item.id);
      const drafts = preview ? (next?.build === item.build ? next.values : new Map()) : null;
      clients.set(key, createClient(item, { ...actions, questions, diagnostics, drafts }));
    }
    return clients.get(key);
  }), [enabled, clients, actions, restarts, questions, diagnostics, handoff]);
  useEffect(() => {
    for (const [id, next] of handoff) {
      const client = installed.find((entry) => entry.item.id === id);
      if (!client || client.item.build === next.build) handoff.delete(id);
    }
    for (const [key, client] of clients) {
      if (!installed.includes(client)) { client.dispose(); clients.delete(key); }
    }
  }, [clients, installed, handoff]);
  useEffect(() => {
    actions.reconcile();
  }, [actions, current, scope, tab, tabs, docks, layout, dialog]);

  const openKeys = new Set([...docks, dialog, ...tabs.map((entry) => entry.id).filter(isExtensionTab)]);
  useEffect(() => {
    for (const key of slots.keys()) if (!openKeys.has(key)) slots.delete(key);
    const stale = Object.keys(navigation).filter((key) => !openKeys.has(key));
    if (stale.length) navigate((prev) => Object.fromEntries(Object.entries(prev).filter(([key]) => !stale.includes(key))));
  }, [slots, tabs, docks, dialog, navigation]); // eslint-disable-line react-hooks/exhaustive-deps

  function palette() {
    return installed.flatMap(({ item, gamma }) => {
      const entry = (kind, contribution, fn) => ({
        id: "ext:" + item.id + ":" + kind + ":" + contribution.id, group: item.name,
        label: contribution.title, keyLabel: "", run: () => {
          Promise.resolve().then(fn).catch((error) => options.onStatus(error.message));
        },
      });
      return [
        ...viewsOf(item).map((view) => entry("view", view, () => actions.open(item.id, undefined, view.id))),
        ...item.commands.map((cmd) => entry("command", cmd, () => gamma.commands.execute(cmd.id))),
        ...item.layouts.map((preset) => entry("layout", preset, () => gamma.layouts.apply(preset.id))),
      ];
    });
  }

  return { ...actions, ...current, enabled, chatExtensions, quotes, launchers, installed, views, byKey, tab, dialog, navigation, palette, pageId, scope,
    dialogNotice: options.pillShown?.extension && byKey.get(dialog)?.item.id === options.pillShown.extension ? options.pillShown : null,
    questions, diagnostics, previewError,
    market: owner && explorer?.owner === owner ? explorer : null,
    canRestoreLayout: beforePreset?.scope === scope && beforePreset.pageId === pageId,
    openViews: views.filter((view) => openKeys.has(view.key)), docks: docks.filter((key) => byKey.has(key)), off: disabled };
}
