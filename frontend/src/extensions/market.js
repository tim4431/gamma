import { matchesWords, queryWords } from "../settings/listFilter.js";

// One row per id. A checkout or a fork never inherits the official badge
// by picking the same name or id as a release.
export function reviewed(item, source, listing) {
  if (!listing || listing.id !== item.id) return false;
  if (source?.kind === "bundled") return listing.releases.some((r) =>
    r.version === item.version && r.apiVersion === item.apiVersion);
  return source?.kind === "github" && sameRepo(source, listing) &&
    listing.releases.some((r) => r.commit === source.commit && r.version === item.version && r.apiVersion === item.apiVersion);
}

const sameRepo = (a, b) => a.repository.toLowerCase() === b.repository.toLowerCase();
const newer = (a, b) => a.localeCompare(b, "en", { numeric: true }) > 0;

export function packages(installed, listings) {
  const all = new Map(listings.map((item) => [item.id, item]));
  const seen = new Set(installed.map((item) => item.id));
  return [...installed, ...listings.filter((item) => !seen.has(item.id)).map((item) => ({ id: item.id, missing: true }))]
    .map((local) => {
      const listing = all.get(local.id);
      const item = local.missing && listing ? { ...listing, ...local, name: listing.name } : local;
      const official = item.missing ? !!listing : reviewed(item, item.source, listing);
      const source = item.source || (item.missing ? null : { kind: "folder" });
      const repo = source?.repository || (official && listing.repository) || "";
      const update = source?.kind === "github" && listing && !listing.incompatible && sameRepo(source, listing)
        && item.version && newer(listing.version, item.version) ? listing : null;
      return { ...item, listing, official, repo, source, update };
    }).sort((a, b) => a.name.localeCompare(b.name));
}

export function matches(item, query) {
  const words = [];
  const accepts = queryWords(query).every((term) => {
    if (term === "@installed") return !item.missing;
    if (term === "@enabled") return item.enabled;
    if (term === "@disabled") return !item.missing && !item.enabled;
    if (term === "@updates") return !!item.update;
    if (term === "@official") return item.official;
    if (term.startsWith("@id:")) return item.id === term.slice(4);
    words.push(term);
    return true;
  });
  if (!accepts || !words.length) return accepts;
  return matchesWords(words, item.name, item.id, item.repo, item.description,
    ...["views", "actions", "commands", "layouts"].flatMap((kind) =>
      (item[kind] || []).flatMap((c) => [c.title, c.id, c.location])));
}

export function githubInput(text) {
  const match = /^(?:https:\/\/github\.com\/)?([a-z0-9][a-z0-9-]{0,38}\/[a-z0-9._-]+?)(?:\.git)?(?:\/(?:tree|commit)\/([^?#\s]+?))?\/?$/i.exec(text.trim());
  if (!match) return null;
  try { return { repository: match[1], ref: decodeURIComponent(match[2] || "") }; }
  catch { return null; }
}
