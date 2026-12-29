import { matchesWords, queryWords } from "../settings/listFilter.js";
import { added } from "./permissions.js";

const REPO = "https://github.com/tim4431/Gamma";
export const DIRECTORY = "https://gammapdf.com/extensions/";
export const GUIDE = REPO + "/blob/main/docs/extensions/README.md";
export const PUBLISHING = REPO + "/blob/main/docs/extensions/publishing.md";

const sameRepo = (a, b) => a.repository.toLowerCase() === b.repository.toLowerCase();

// The directory a copy of the code belongs to: "official", "community", or
// "" for a checkout, a fork or a commit no listing names. Picking the name
// or the id of a listed package never earns its badge.
export function channelOf(item, source, listing) {
  if (!listing || listing.id !== item.id) return "";
  const listed = source?.kind === "github" && sameRepo(source, listing) && listing.releases.some((r) =>
    r.version === item.version && r.apiVersion === item.apiVersion && r.commit === source.commit);
  return listed ? listing.channel : "";
}

const parts = (version) => (version || "").split(".").map(Number);
export function olderVersion(a, b) {
  const [x, y] = [parts(a), parts(b)];
  const at = x.findIndex((n, i) => n !== y[i]);
  return at >= 0 && x[at] < y[at];
}

// One row per id: what is installed joined with its listing. The server
// says which copies have an update (catalog.updates). One that needs a
// newer Gamma is `newer`: worth a line on the page, never a button.
export function packages(installed, { listings = [], community = [], updates = [] }) {
  const listed = [...listings, ...community];
  const byId = new Map(listed.map((item) => [item.id, item]));
  const newer = new Map(updates.map((update) => [update.id, update]));
  const seen = new Set(installed.map((item) => item.id));
  return [...installed, ...listed.filter((item) => !seen.has(item.id)).map((item) => ({ id: item.id, missing: true }))]
    .map((local) => {
      const listing = byId.get(local.id);
      const item = local.missing && listing ? { ...listing, ...local, name: listing.name } : local;
      const channel = item.missing ? listing?.channel || "" : channelOf(item, item.source, listing);
      const source = item.source || (item.missing ? null : { kind: "folder" });
      const repo = source?.repository || (channel && listing.repository) || "";
      const next = item.missing ? null : newer.get(item.id);
      const follows = !!listing && (item.missing || (source?.kind === "github" && sameRepo(source, listing)));
      return { ...item, listing, channel, source, repo, publisher: repo.split("/")[0],
        stars: (follows && listing.stars) || 0, updated: (follows && listing.updated) || "",
        withdrawn: (follows && listing.withdrawn) || "",
        update: next?.compatible ? next : null, newer: next && !next.compatible ? next : null };
    });
}

// The install review of one exact commit. `ref` is what the package keeps
// following afterwards: its branch or tag, or the commit itself.
export const reviewOf = ({ id, repository, ref, commit }) => ({ repository, ref: ref ?? commit, commit, expectedId: id, check: true });

const byName = (a, b) => a.name.localeCompare(b.name);
export const SORTS = {
  stars: (a, b) => b.stars - a.stars || byName(a, b),
  updated: (a, b) => b.updated.localeCompare(a.updated) || byName(a, b),
  name: byName,
};

// What each tab lists. A search from Discover covers installed packages
// too, so one box finds everything.
export function inTab(item, tab, query = "") {
  if (tab === "updates") return !!item.update;
  if (tab === "installed") return !item.missing || !item.listing || (!!item.withdrawn && !!item.revision); // its data stays within reach
  return query.trim() ? !(item.missing && item.withdrawn) : !!item.listing && !item.withdrawn;
}

export function matches(item, query) {
  const words = [];
  const accepts = queryWords(query).every((term) => {
    if (term === "@installed") return !item.missing;
    if (term === "@enabled") return item.enabled;
    if (term === "@disabled") return !item.missing && !item.enabled;
    if (term === "@updates") return !!item.update;
    if (term === "@official" || term === "@community") return item.channel === term.slice(1);
    if (term.startsWith("@id:")) return item.id === term.slice(4);
    words.push(term);
    return true;
  });
  if (!accepts || !words.length) return accepts;
  return matchesWords(words, item.name, item.id, item.repo, item.description,
    ...["views", "actions", "commands", "layouts"].flatMap((kind) =>
      (item[kind] || []).flatMap((c) => [c.title, c.id, c.location])));
}

// The search box holds the filter, so a menu and typing are one state.
const CHANNEL = /(^|\s)@(official|community)(?=\s|$)/gi;
export const channelIn = (query) => [...query.matchAll(CHANNEL)].at(-1)?.[2].toLowerCase() || "";
export const withChannel = (query, channel) =>
  [channel && "@" + channel, query.replace(CHANNEL, " ").trim()].filter(Boolean).join(" ");

// What an update changes. With two dots: three would leave out what the
// installed version had removed and the new one brings back.
export const compareUrl = (repository, from, to) => `https://github.com/${repository}/compare/${from}..${to}`;

// Why an update confirmed together with others needs a review of its own:
// the package "changed" meanwhile, or its new release starts to run "code"
// on the server or asks people for a new "permission". What was confirmed is
// this package going from one commit to another.
export function heldBack(item, { state, previous, item: next }) {
  if (state !== "update" || previous.commit !== item.source.commit) return "changed";
  if (next.actions.length && !item.actions?.length) return "code";
  return added(next, item).length ? "permission" : "";
}

export function githubInput(text) {
  const match = /^(?:https:\/\/github\.com\/)?([a-z0-9][a-z0-9-]{0,38}\/[a-z0-9._-]+?)(?:\.git)?(?:\/(?:tree|commit|releases\/tag)\/([^?#\s]+?))?\/?$/i.exec(text.trim());
  if (!match) return null;
  try { return { repository: match[1], ref: decodeURIComponent(match[2] || "") }; }
  catch { return null; }
}

// An id the directory takes from this owner (tools/extension_directory.py
// own_id). An id starts with a letter, a GitHub name may not.
export const exampleId = (owner) => (/^\d/.test(owner) ? "github." : "") + owner.toLowerCase() + ".tool";

// Match manifest.version and the publishing form in sites/site/site.js.
export const isPublishTag = (tag) => /^v?(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/.test(tag);

// Both 1.2.3 and v1.2.3 are valid, distinct tags. Keep the one installed
// by the author. A branch or commit has no matching tag to prefill.
export const publishTag = (version, ref) => ref === version ? ref : "v" + version;

// The issue form's field ids are the query parameters
// (.github/ISSUE_TEMPLATE/extension_submission.yml).
export function publishUrl({ repository, ref }) {
  return REPO + "/issues/new?" + new URLSearchParams({ template: "extension_submission.yml",
    title: "[Extension] " + repository, repository: "https://github.com/" + repository, ref });
}

// Where a link or a picture of a README leads. A relative address stays at
// the commit the README was read from. Pictures of the package come through
// the Gamma server, so opening a listing tells no other site who reads it.
export function readmeUrl(href, { repository, commit }, picture = false) {
  const home = `https://github.com/${repository}/`;
  let url;
  try { url = new URL(href, `${home}blob/${commit}/`); } catch { return null; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (!picture) return { href: url.href };
  const raw = `https://raw.githubusercontent.com/${repository}/`;
  const match = [`${home}blob/`, `${home}raw/`, raw].map((base) => url.href.toLowerCase().startsWith(base.toLowerCase())
    && /^[^/]+\/(.+)$/.exec(url.pathname.slice(new URL(base).pathname.length))).find(Boolean);
  try { return match ? { path: decodeURIComponent(match[1]) } : { href: url.href }; }
  catch { return null; }
}
