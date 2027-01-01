// The files a native app is given by the system (the share sheet's Gamma,
// an Open in or Open with, AirDrop on the iPad), as the page takes them (docs/dev/ipad.md
// "Opened files"). The shell holds each until the page is done with it:
// `files` lists what it holds, `fileData` reads one in base64 chunks,
// `fileDone` lets it go, and the shell's `filesOpened` says one came. A file
// waits in the shell until a page signed in to a workspace asks, so one
// opened before a server is chosen, at the sign-in page or across a reload
// is not lost. What a file becomes is openedKind's answer: a page, as a
// picked file is one, a picture on the page in view, or an import's review.
import { nativeHost, onHostMessage, postToHost } from "../shared/lib/host.js";
import { t } from "../shared/i18n/i18n.js";
import { isNoteAppFile, isZipFile, routeFile } from "./fileRouting.js";

// The host holds opened files for the page (HostInfo.openFiles).
export const hostOpensFiles = () => Boolean(nativeHost()?.openFiles);

// Listen for the shell's word that a file came; returns the unsubscribe.
export const onFilesOpened = (fn) => onHostMessage("filesOpened", fn);

// What the shell holds, in the order it came: [{id, name, size, type}],
// [] when it holds nothing or cannot say.
export async function listOpenedFiles() {
  let reply;
  try { reply = await postToHost({ type: "files" }); } catch { return []; }
  const files = Array.isArray(reply?.files) ? reply.files : [];
  return files.filter((f) => f && typeof f.id === "string" && typeof f.name === "string" && Number.isSafeInteger(f.size) && f.size >= 0)
    .map((f) => ({ id: f.id, name: f.name, size: f.size, type: typeof f.type === "string" ? f.type : "" }));
}

function fromBase64(data) {
  if (typeof Uint8Array.fromBase64 === "function") return Uint8Array.fromBase64(data);
  const bytes = atob(data);
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) out[i] = bytes.charCodeAt(i);
  return out;
}

// A short read must not turn a truncated file into a successful import.
export async function readOpenedFile(entry) {
  const parts = [];
  let offset = 0;
  while (offset < entry.size) {
    const reply = await postToHost({ type: "fileData", id: entry.id, offset });
    if (typeof reply?.data !== "string") throw new Error(t("the app no longer holds it"));
    const part = fromBase64(reply.data);
    if (!part.length || part.length > entry.size - offset) throw new Error(t("the file size changed during transfer"));
    parts.push(part);
    offset += part.length;
  }
  return new File(parts, entry.name, { type: entry.type || "" });
}

// The page is done with a held file (taken, refused or set aside): the shell
// drops its copy. Never throws: a shell gone or a file already let go is the
// same outcome.
export function doneWithOpenedFile(id) {
  return postToHost({ type: "fileDone", id }).then(() => undefined, () => undefined);
}

// What an opened file becomes: "picture" (a JPEG, PNG, GIF, WebP, HEIC, HEIF
// or SVG, the image types the app declares, to the page in view as a picked
// picture goes), "noteapps" (a .note, .ntb or .goodnotes, to the Notability &
// GoodNotes import's review), "archive" (a .zip, whose kind the import dialog
// asks), "" (an executable, which the server refuses), else "page": a PDF, a
// Markdown note or a file of any other format, as the library's upload makes
// one (transfers/fileRouting.js routeFile).
export function openedKind(file) {
  const name = file?.name || "";
  const type = file?.type || "";
  const routed = routeFile(file);
  if (routed === "pdf" || routed === "markdown") return "page";
  if (/\.(?:jpe?g|png|gif|webp|hei[cf]|svg)$/i.test(name) || /^image\/(?:jpeg|png|gif|webp|hei[cf]|svg\+xml)$/i.test(type)) return "picture";
  if (isNoteAppFile(file)) return "noteapps";
  if (isZipFile(file)) return "archive";
  return routed ? "page" : "";
}

// Only one import dialog can be open. All the note apps' files share a
// review. Each ZIP needs its own choice of source, so leave the others
// with the shell until the dialog closes.
export function openedBatches(files) {
  const first = [], archives = [];
  let reviewingNotes = false;
  for (const file of files) {
    const kind = openedKind(file);
    if (kind === "noteapps") reviewingNotes = true;
    if (kind === "archive") archives.push(file);
    else first.push(file);
  }
  if (!reviewingNotes && archives.length) first.push(archives.shift());
  const batches = first.length ? [first] : [];
  for (const archive of archives) batches.push([archive]);
  return batches;
}

// Who else sees what lands in workspace `w` (a /api/session entry), as the
// desktop's openFiles.js asks before it adds a file there: "clone" (it
// reaches the workspace the clone follows), "shared" (other members, or every
// account of a public workspace), "" (only you).
function audienceOf(w) {
  if (!w) return "";
  if (w.mirror_of) return "clone";
  return w.access === "public" || w.members > 1 ? "shared" : "";
}

const WRITERS = new Set(["owner", "editor"]);

// Where opened files go: the workspace shown when the account can write
// there, else its personal one (desktop/lib/openFiles.js placeFor).
// {ws, audience, mine, switchTo}: `mine` is the personal workspace to offer
// instead when others see `ws`; `switchTo` the personal workspace to go to
// first, the one shown being read-only. null when there is nowhere to write.
// Held `files` that are all pictures go to the shown workspace or nowhere:
// a picture lands on the page in view, and the other workspace opens on its
// library.
export function placeOpenedFiles(shown, workspaces, files = []) {
  const list = workspaces || [];
  const writable = (w) => Boolean(w) && WRITERS.has(w.role);
  const onPage = files.length > 0 && files.every((f) => openedKind(f) === "picture");
  const mine = onPage ? null : list.find((w) => w.personal && !w.mirror_of && writable(w)) || null;
  if (writable(shown)) {
    const audience = audienceOf(shown);
    return { ws: shown, audience, mine: audience && mine && mine.id !== shown.id ? mine : null, switchTo: null };
  }
  return mine ? { ws: mine, audience: "", mine: null, switchTo: mine } : null;
}
