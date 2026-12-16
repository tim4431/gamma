// A synced folder of another server (docs/dev/work_folders.md "Work folders
// of another server", docs/dev/synced_folders.md): a work folder of a
// remote's workspace, kept by the host local server (lib/vaults.js
// startHost) with a write token minted there. Made two ways: a folder of no
// pages there synced with a directory (lib/vaults.js addFolderVault), or
// *Add a synced folder…* asked in that server's window, which asks where
// (newRemoteFolder). Either way the destination is settled before a token
// is minted (remoteWorkRefusal) and checked again on the way
// (makeRemoteWorkFolder). Its tracking dialog is the host's page, shown
// over the window in a view of its own (trackOver, main.js
// openTrackOverlay), so the directory's names stay on this computer and the
// window stays on that server; what became of the link is read on the host
// once the dialog closes (trackedSaid), and a Cancel that outlived its
// dialog is followed at the next reading (settleFreshLeft).

const path = require('path');
const registry = require('./registry');
const openFiles = require('./openFiles');

// The shell's shared names, set by init (main.js "the sections").
let ctx = null;

// Why workspace `wsId` of the remote at `origin` (`remoteName`, as the bar
// names it) takes no work folder from this computer, or '' when it does:
// GET /api/sync/whoami, asked with the window's session `api`, says whether
// that server keeps work folders (`work_folders`) and their files of every
// format (`source_files`, which the host requires of it), and the account's
// role there, which writes as an owner's or an editor's. `user`, the account
// the flow started with, must still be the one signed in there: another
// throws, as the window leaving that server does (stillOn), for nothing is
// to be made for the account signed in now.
async function remoteWorkRefusal(api, origin, wsId, remoteName, user = '') {
  const older = `${remoteName} is older than this app and keeps no synced folders`;
  let who;
  try {
    who = await api(origin, '/api/sync/whoami', { headers: { 'X-Gamma-Workspace': wsId } });
  } catch (e) {
    if (!(e.status >= 400 && e.status < 500)) throw e;
    return e.status === 404 ? older : e.message;
  }
  if (!who.work_folders) return older;
  if (!who.source_files) return `${remoteName} is older than this app: update it first`;
  if (user && who.user !== user) throw new Error(`Another account than ${user} is signed in on ${remoteName} now: ask again there.`);
  if (who.role !== 'owner' && who.role !== 'editor') return 'your account may only view this workspace there';
  return '';
}

// The account an `/api/session` answer is signed in as, '' for none or a guest.
const accountOf = (info) => (info && !info.is_guest && typeof info.user === 'string' ? info.user : '');

// A work folder of another server of workspace `wsId` of the remote at
// `origin` (`shown`, as the registry has it): its empty folder `folderId`,
// or with none a new folder named after the directory at the workspace's
// top (the host has it made there, its name made free among its siblings),
// kept by the host (`host`: `{ srv, origin, api }`, in its own session, as
// the tracking dialog will be) from the directory `picked`, through the
// window's session `api` there. What `preview` refuses is said in the bar
// and nothing is made. The destination (that server, the account `user`
// the flow started with, `wsId`) is settled before a token is minted and
// checked again on the way: the window still on that server (stillOn),
// `user` still signed in there, writing there, and that server keeping work
// folders (remoteWorkRefusal). Then the vault made on the host
// (lib/vaults.js hostVault: a write token for that account, which that
// server holds the mint to), paused and choosing, its text files editable
// online (`online_edit`; the host marks the folder there and refuses one
// that holds pages, or that its server would not mark), a new folder
// opened in the window, and the tracking dialog over it (trackOver): the
// directory's names never go to that server, only the files the person
// ticks. Once the link is made, showing the folder and the dialog are best
// effort: one that cannot show leaves the link choosing, which the bar
// says. One that server or the host refuses (a 4xx: the token not minted, a
// clone's or a Zotero-linked workspace, a nested folder, a directory that
// was a synced folder before, whose marker the host takes up only for a
// folder of its own; or the refusals above) throws marked `refused`. → the
// link, or null.
async function makeRemoteWorkFolder({ host, api, origin, shown, user, wsId, folderId = '', name, picked, preview }) {
  if (preview.refusal) {
    ctx.showNotice(preview.refusal);
    return null;
  }
  ctx.stillOn(shown);
  const refusal = await remoteWorkRefusal(api, origin, wsId, shown.name, user);
  if (refusal) throw Object.assign(new Error(refusal), { refused: true });
  ctx.busy = `Adding the synced folder ${name}…`;
  ctx.pushState();
  let made;
  try {
    made = await ctx.hostVault({ host, api, origin, wsId, remoteName: shown.name, shown,
      token: { name: `Gamma desktop: ${name} synced folder`, scope: 'write', user },
      body: { ...(folderId ? { folder: folderId } : { new_folder: true }), path: picked, notes: true, pull: true, push: 'everything',
        choose: true, online_edit: true } });
  } catch (e) {
    if (e.status >= 400 && e.status < 500) e.refused = true;
    throw e;
  } finally {
    ctx.busy = null;
    ctx.pushState();
  }
  const { link, unshown } = made;
  if (!folderId && ctx.current && ctx.current.id === shown.id) {
    await ctx.openGammaWorkspace(wsId, { folder: link.folder_id }).catch(() => {}); // the new folder shown, at best
  }
  if (unshown) ctx.showNotice(unshown);
  ctx.refreshKeeping().catch(() => {});
  ctx.offerBackground(`The synced folder “${name}”`).catch(() => {});
  try {
    await trackOver(host, link, { fresh: true, name, remoteName: shown.name });
  } catch {
    ctx.showNotice(waitsSaid(name));
  }
  return link;
}

// The vault dialog's place that is this computer's: the host's personal
// workspace, as with no server open.
const THIS_COMPUTER = 'this-computer';

// A new synced folder of the directory `picked`, asked in the window of
// the remote `shown`, in its workspace `wsId`. The vault dialog asks where:
// a workspace of that server the account writes in (openFiles.carryPlaces),
// `wsId` to start with when it is one, else the account's own there, or
// this computer (THIS_COMPUTER, makeWorkFolder on the host, the window
// going there). The account signed in there is read before the dialog and
// pinned (makeRemoteWorkFolder), and that server is asked once whether it
// takes a synced folder (remoteWorkRefusal): its places are shut with why
// when it does not, the dialog starting on this computer. → the link, or null.
async function newRemoteFolder(picked, shown, wsId) {
  if (!(await ctx.broadOk(picked))) return null;
  ctx.stillOn(shown);
  const origin = ctx.remoteOf();
  const api = ctx.serverApi(ctx.content.webContents.session);
  const info = await api(origin, '/api/session').catch(() => ({}));
  const user = accountOf(info);
  const there = user ? openFiles.carryPlaces(info) : [];
  // that server asked once whether it takes a synced folder at all: its places shut with why when not
  const refusal = there.length ? await remoteWorkRefusal(api, origin, there[0].id, shown.name, user) : '';
  let host = await ctx.startHost();
  if (await ctx.reachFolder(host.srv, picked)) host = await ctx.startHost();
  const mine = openFiles.personalOf(await host.api(host.origin, '/api/session'));
  if (!mine) throw new Error(`Your account on ${host.srv.name} has no workspace of its own.`);
  const headers = { 'X-Gamma-Workspace': mine.id };
  const name = path.basename(picked) || picked;
  const preview = await ctx.previewVault(host.api, host.origin, headers, picked, '');
  const places = [
    ...there.map((w) => ({ id: w.id, label: `${shown.name} · ${w.name}`, name: `${w.name} on ${shown.name}`, remote: true, refusal })),
    { id: THIS_COMPUTER, label: 'This computer', name: `${mine.name} on this computer`, remote: false },
  ];
  const open = refusal ? [] : there;
  const start = (open.find((w) => w.id === wsId) || open[0] || { id: THIS_COMPUTER }).id; // carryPlaces lists the account's own first
  ctx.stillOn(shown);
  const choice = await ctx.askVault({ path: picked, server: shown.name, folder: name, newFolder: true, preview, places, place: start });
  if (!choice) return null;
  if (choice.place === THIS_COMPUTER) {
    return ctx.makeWorkFolder({ srv: host.srv, origin: host.origin, api: host.api, ws: mine, headers, name, picked, preview,
      body: { new_folder: true } });
  }
  return makeRemoteWorkFolder({ host, api, origin, shown, user, wsId: choice.place, name, picked, preview });
}

// What the bar says of a work folder left choosing its files.
const waitsSaid = (name) => `“${name}” waits for its files to be chosen: Choose files… in the sync panel, or stop syncing it there.`;

// The tracking dialog of `link`, a work folder of another server that the
// host `at` (`{ srv, origin, api }`) keeps, over the window (main.js
// openTrackOverlay): the host's own page in the host's own session, over
// its personal workspace, so the directory's names stay on this computer
// and the window stays where it is; `tick`, a file's path there, ticked.
// Once it closes, what became of the link is read on the host and said
// (trackedSaid). `fresh`: the dialog of a vault still choosing, whose
// Cancel removes it, so the link is kept among the fresh ones first
// (keepFresh) and settled by no reading while its dialog is up
// (freshOpen); `name` and `remoteName`, the folder's and that server's,
// for the bar. Choose files… (lib/vaults.js chooseFiles) opens it too.
async function trackOver(at, link, { fresh = Boolean(link.choosing), tick = '', name, remoteName }) {
  const ws = (openFiles.personalOf(await at.api(at.origin, '/api/session')) || {}).id || '';
  if (fresh) {
    const { id, remote_url, workspace_id, token_id } = link; // never the token itself
    keepFresh(id, { hostId: at.srv.id, link: { id, remote_url, workspace_id, token_id }, name, remoteName });
    freshOpen.add(id);
  }
  try {
    await ctx.openTrackOverlay({ hostId: at.srv.id, origin: at.origin, linkId: link.id, ws, tick,
      done: (how) => trackedSaid(at.srv.id, link, { fresh, name, remoteName, ...how }).catch(() => {})
        .finally(() => freshOpen.delete(link.id)) });
  } catch (e) {
    freshOpen.delete(link.id);
    throw e;
  }
}

// What became of a work folder of another server once its tracking dialog
// closed, read on the host `hostId`, never taken from the page: gone after
// a fresh dialog's Cancel, its token there is revoked, and this computer no
// longer shown there once no other vault of that server and workspace
// stays (releaseFresh; what became of its folder there is the host's to
// say, not the bar's); still choosing, it waits (a dialog left, a Cancel
// the host refused, `refused`: that server not reached; or a Cancel still
// on its way as the window tore the dialog down, which settleFreshLeft
// follows), unless its page did not load (`failed`), which the bar said;
// saved, it syncs, and is no fresh link any more. A file it was opened to
// tick was told how it reaches that server (openVaultFile). Said in the
// bar. → the link as the host has it, or null.
async function trackedSaid(hostId, link, { fresh, name, remoteName, refused = false, failed = false }) {
  const at = await ctx.localServer(hostId);
  const kept = ((await at.api(at.origin, '/api/folder-links')).links || []).find((l) => l.id === link.id) || null;
  if (!kept && fresh) {
    await releaseFresh(at, hostId, link, name, remoteName);
  } else if (kept && kept.choosing) {
    if (fresh && refused) {
      ctx.showNotice(`“${name}” could not be cancelled, ${remoteName} did not answer: it waits for its files to be chosen. `
        + `Choose files… in the sync panel, or stop syncing it once ${remoteName} answers.`);
    } else if (!failed) ctx.showNotice(waitsSaid(name));
  } else if (kept) {
    keepFresh(link.id, null);
    if (fresh) ctx.showNotice(`“${name}” pushes the files you chose to ${remoteName}, and pulls what changes there.`);
  }
  ctx.refreshKeeping().catch(() => {});
  return kept;
}

// A fresh link gone after its Cancel: its token there revoked, and so on
// (lib/vaults.js releaseRemote), said in the bar.
async function releaseFresh(at, hostId, link, name, remoteName) {
  const stranded = await ctx.releaseRemote(at.origin, at.api, hostId, link, remoteName);
  ctx.showNotice(`“${name}” is not synced with this computer.${stranded ? ` ${stranded}` : ''}`);
}

// The fresh links, each still choosing its first files as its dialog
// opened: its Cancel's DELETE may outlive the dialog, run on as the window
// tears it down or the app quits. Kept in the settings
// (`freshLeft`: link id -> { hostId, link: { id, remote_url, workspace_id,
// token_id }, name, remoteName }) from before the dialog opens, so a
// Cancel that finished as the app quit is still followed at the next
// launch. Each reading of the host's links (syncPanel's refreshKeeping)
// settles those whose dialog is not up (`freshOpen`, whose close says
// what became of its own, trackedSaid): released once gone, forgotten once
// synced, kept while choosing. A link released any other way is forgotten
// there (lib/vaults.js releaseRemote).
const freshOpen = new Set();
const freshLeft = () => registry.getSettings().freshLeft || {};
function keepFresh(id, entry) {
  const left = { ...freshLeft() };
  if (!entry && !Object.hasOwn(left, id)) return;
  if (entry) left[id] = entry;
  else delete left[id];
  registry.setSettings({ freshLeft: left });
}
async function settleFreshLeft(hostId, links, at) {
  for (const id of Object.keys(freshLeft())) {
    const left = freshLeft()[id]; // read again: another settling may have taken it meanwhile
    if (!left || left.hostId !== hostId || freshOpen.has(id)) continue;
    const now = links.find((l) => l.id === id);
    if (now && now.choosing) continue;
    keepFresh(id, null);
    if (!now) await releaseFresh(at, hostId, left.link, left.name, left.remoteName).catch(() => {});
  }
}

function init(shell) {
  ctx = shell;
}

module.exports = {
  init,
  accountOf,
  makeRemoteWorkFolder,
  newRemoteFolder,
  trackOver,
  keepFresh,
  settleFreshLeft,
};
