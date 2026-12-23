import { flushHeldFiles, pendingTextSession } from "../documents/textSessions.js";
import { t } from "../shared/i18n/i18n.js";
import { API, apiJson, getCurrentWorkspace, jsonInit } from "../shared/lib/utils.js";

export const endpoint = (folder) => "/folders/" + encodeURIComponent(folder);

export function github(path, body, method = "POST", signal) {
  const init = body === undefined ? {} : jsonInit(method, body);
  return apiJson(API + "/github" + path, { ...init, signal });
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
