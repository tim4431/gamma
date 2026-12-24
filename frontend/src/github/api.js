import { flushHeldFiles, pendingTextSession } from "../documents/textSessions.js";
import { t } from "../shared/i18n/i18n.js";
import { API, apiJson, getCurrentWorkspace, jsonInit } from "../shared/lib/utils.js";

export const endpoint = (folder) => "/folders/" + encodeURIComponent(folder);

export function github(path, body, method = body === undefined ? "GET" : "POST", signal) {
  return apiJson(API + "/github" + path, { ...(method === "GET" ? {} : jsonInit(method, body)), signal });
}

// What the person was shown of a project: the link, and the files an action
// touches. The server refuses the action if either changed since. Someone
// else's save to another file is no reason to.
export function reviewed({ base, files }, paths) {
  const touched = new Set(paths);
  return { base, hashes: Object.fromEntries(files.filter((f) => touched.has(f.path)).map((f) => [f.path, f.hash])) };
}

// A pull, commit or download must include pending saves from all open
// files in this folder. Leave other projects alone.
export async function saveProject(ws, files) {
  if (getCurrentWorkspace() !== ws) throw new Error(t("The workspace changed."));
  const pages = new Set(files.map(({ page }) => page));
  const { left } = await flushHeldFiles(false, { pages });
  if (getCurrentWorkspace() !== ws) throw new Error(t("The workspace changed."));
  if (left.length || files.some(({ page }) => pendingTextSession(page))) {
    throw new Error(t("Save or resolve your pending file edits first."));
  }
}
