import { useEffect, useMemo, useState } from "react";
import { apiJson, jsonInit } from "../shared/lib/utils";
import { base } from "./client";
import { packages } from "./market";

const empty = { listings: [], community: [], updates: [], access: "restricted", loading: true };

// The directory joined with what is installed, for Settings and the
// marketplace. The server answers from its copy at once and says when that
// copy is old. Then one quiet refresh follows, which keeps the list as it
// is when gammapdf.com cannot be reached. A server that never read the
// directory (`unread`) has nothing to show before that (`reading`).
export function useMarket(host) {
  const [catalog, setCatalog] = useState(empty);
  const [attempt, retry] = useState(0);
  const [refreshing, setRefreshing] = useState("");
  const [refreshed, setRefreshed] = useState(false);
  const { reload, off, items } = host;
  // An install, an update or another admin's change moves the updates too.
  const installed = items.map((item) => item.id + "@" + (item.source?.commit || "")).join(" ");

  useEffect(() => { if (!off) reload(); }, [attempt, reload, off]);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const take = (next) => { if (!signal.aborted) setCatalog(next); };
    setRefreshing((now) => now === "quiet" ? "" : now); // the run this one replaces was cut off
    apiJson(base + "/market/catalog", { signal }).then(async (next) => {
      take(next);
      if (!next.stale || signal.aborted) return;
      setRefreshing("quiet");
      try { take(await apiJson(base + "/market/refresh", { ...jsonInit("POST", { ifStale: true }), signal })); }
      catch { if (!signal.aborted) setCatalog((prev) => ({ ...prev, stale: false, problem: "offline" })); }
      finally { if (!signal.aborted) setRefreshing(""); }
    }).catch((err) => take((prev) => ({ ...prev, loading: false, error: err.message })));
    return () => controller.abort();
  }, [attempt, installed]);
  useEffect(() => {
    if (!refreshed) return undefined;
    const timer = setTimeout(() => setRefreshed(false), 2500);
    return () => clearTimeout(timer);
  }, [refreshed]);

  async function refresh() {
    setRefreshing("asked");
    setRefreshed(false);
    try {
      const next = await apiJson(base + "/market/refresh", jsonInit("POST", {}));
      setCatalog(next);
      setRefreshed(!next.problem);
    } catch {
      setCatalog((prev) => ({ ...prev, problem: "offline" }));
    } finally { setRefreshing(""); }
  }

  const all = useMemo(() => packages(items, catalog), [items, catalog]);
  const manage = !off && catalog.access === "manage";
  // Off, but this admin can turn installs on: installing asks for that first.
  const canAllow = !off && catalog.access === "operator" && catalog.installSwitch === "admin";
  const unread = !catalog.checkedAt && !catalog.listings.length && !catalog.community.length;
  return {
    ...catalog, all, manage, canAllow, canInstall: manage || canAllow, refreshing, refreshed, refresh,
    unread, reading: !!refreshing && unread,
    updates: all.filter((item) => item.update),
    // Where GAMMA_EXTENSION_INSTALL forbids installs, the dialog says so.
    canAdd: !off && (catalog.access === "manage" || catalog.access === "operator"),
    retry: () => retry((n) => n + 1),
    // After an install: what is new about it, before its page shows. A
    // button that arrived later would push another one aside under the pointer.
    reread: () => apiJson(base + "/market/catalog").then(setCatalog).catch(() => {}),
  };
}
