// The reads a page load starts with, and what it opens. main.jsx sends the
// reads as it begins, before the app's modules have loaded: the server's
// config (PageHostGate's) and the session (LibraryApp's first checkSession).
// Each is taken once by the code that would otherwise ask for it, so neither
// waits on the other or on the app's code. A share link opens without them
// (its view reads no session), and so does the assistant's consent page,
// which reads what it needs. With the session in, checkSession asks here
// which workspace and page to open (chooseWorkspace, pageToOpen).
//
// The session also carries the account's theme and language (`profile`,
// docs/dev/settings.md): adoptAccountLook keeps them where the app reads
// them and puts the theme on at once, so a browser that has never seen the
// account draws its first screen in them instead of switching after the
// profile's pull, and a language other than the browser's needs no reload.
// A small module with plain fetch: it runs in the page's first script.
import { isExtensionTab } from "../extensions/model.js";
import { LANGUAGES } from "../shared/i18n/locales.js";
import { loadSession } from "./sessionState.js";
import { THEMES, applyTheme, resolveTheme } from "./theme.js";

// The profile as this browser last took it from an account or sent it
// there ({name: JSON}; prefs.js keeps it).
export const PROFILE_SEEN_KEY = "gamma-profile-seen";

// The share link a share view's "Add to my library" hands the visitor's own
// library to import as it boots (App's addShareToLibrary).
export const IMPORT_SHARE = "gamma-import-share";

const reads = {};

export function startBootReads() {
  const params = new URLSearchParams(window.location.search);
  if (params.get("share") || params.get("gamma_oauth") || params.get("gamma_device")) return reads;
  reads.config = getJson("/api/server-config");
  reads.session = getJson("/api/session");
  return reads;
}

// A boot read's answer, to its first taker; a later one asks for itself.
export function takeBootRead(name) {
  const read = reads[name] || null;
  delete reads[name];
  return read;
}

// ---- what the load opens ----------------------------------------------------

// The page or block an address names (an extension's tab is neither).
function namedPage(params) {
  const id = params.get("block") || params.get("page") || "";
  return isExtensionTab(id) ? "" : id;
}

// The workspace a load opens, out of `list`, the session's: the one the
// address names, or null when the account cannot open it; for a page's
// address without one, the workspace that holds the page; else the last one
// this account used here; else its default, `dflt`.
export async function chooseWorkspace(params, user, list, dflt) {
  const of = (id) => list.find((w) => w.id === id);
  const named = params.get("ws");
  if (named) return of(named) ? named : null;
  const page = namedPage(params);
  if (page) {
    const holder = await getJson(`/api/workspaces/find-page/${encodeURIComponent(page)}`).then((d) => d.workspace_id, () => "");
    if (of(holder)) return holder;
  }
  // a share waiting to be imported goes where this account may write
  const last = of(stored(`gamma-last-ws:${user}`));
  if (last && (last.role !== "viewer" || !stored(IMPORT_SHARE, "sessionStorage"))) return last.id;
  return of(dflt) ? dflt : list[0]?.id || null;
}

// The page a load opens in that workspace, by its id: the one the address
// names (a block's own link names the block), else, on an address that asks
// for nothing, the one last open here. "" for the library's own views, an
// extension's tab, a document's address or a share to import.
const ASKS = ["src", "url", "label", "unlabelled", "folder"];
export function pageToOpen(params) {
  const named = namedPage(params);
  if (named) return named;
  if (ASKS.some((name) => params.get(name)) || stored(IMPORT_SHARE, "sessionStorage")) return "";
  const { focusedBlockId, extensionTab } = loadSession();
  return (!extensionTab && focusedBlockId) || "";
}

// The error a server that cannot open its data directory answers the
// config with (a 503, backend gamma/standby.py), beside its guidance, which
// App shows on the standby page (auth/StandbyPage.jsx) instead of the app.
export const STANDBY_ERROR = "data_directory_not_upgradable";

// A refusal carries its `status` and its JSON body as `data`, as apiJson's
// do: a server that cannot open its library answers the config with its
// guidance (auth/StandbyPage.jsx).
function getJson(url) {
  const read = fetch(url, { credentials: "same-origin" }).then(async (r) => {
    if (r.ok) return r.json();
    throw Object.assign(new Error(`${url} answered ${r.status}`), { status: r.status, data: await r.json().catch(() => null) });
  });
  read.catch(() => {}); // its taker sees a failure; one nobody takes is no error
  return read;
}

// The account's theme and language as the session carries them: each one
// this app knows is stored under its preference's key, where the app's
// state starts from, and the theme put on the page. The profile is opaque
// to the server, and Gamma Cloud syncs it between servers of other
// versions, so it may name a theme or language added since. Returns
// {theme, language}, each the value taken or null, for the caller to use
// in place of the session's own.
export function adoptAccountLook(profile) {
  const look = { theme: null, language: null };
  if (!profile || typeof profile !== "object") return look;
  const { theme, language } = profile;
  if (THEMES.includes(theme)) {
    store("gamma-theme", theme);
    applyTheme(resolveTheme(theme));
    look.theme = theme;
  }
  if (LANGUAGES.some(([code]) => code === language)) {
    store("gamma-language", language);
    look.language = language;
  }
  return look;
}

// Whether the stored language is the one this browser last took from an
// account (PROFILE_SEEN_KEY), so the account most likely still has it.
export function languageSeen(language) {
  try {
    const seen = JSON.parse(localStorage.getItem(PROFILE_SEEN_KEY) || "null");
    return !!seen && seen.language === JSON.stringify(language);
  } catch { return false; }
}

function store(key, value) {
  try { localStorage.setItem(key, value); } catch { /* the app keeps the value for this load */ }
}
function stored(key, area = "localStorage") {
  try { return window[area].getItem(key) || ""; } catch { return ""; }
}
