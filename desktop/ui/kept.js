// The words of what a local server keeps of other servers: a clone's row
// and a Zotero link's in the bar's sync panel, the failure of a round on
// the way to another server, and the sync button's summary (desktop/docs/
// architecture.md "The sync panel"). One copy for every shell that shows
// the bar: the desktop's main process requires it (lib/keeping.js, which
// adds the synced vaults), and bar.html loads it as window.gammaKept for
// the iPad and Android apps, whose state hands it their own server's rows
// as read (`kept`; docs/dev/ipad.md "The state"). Pure and plain: no
// imports, nothing of Node's or of a page's but URL and Date. `device` is
// the one that keeps them, "this computer" unless a shell names its own
// ("this iPad", "this device").
//
// A clone and a Zotero link read as Gamma's own sync pill reads them
// (mirrorState in frontend/src/collaboration/MirrorPopover.jsx, a link's
// errors and waiting files in collaboration/syncLinks.js): the same states,
// checked in the same order, so the bar and the page never disagree.
// Change both.
(function (root, words) {
  if (typeof module === 'object' && module.exports) module.exports = words;
  else root.gammaKept = words;
})(typeof globalThis === 'object' ? globalThis : this, (() => {
  'use strict';

  const COMPUTER = 'this computer';

  // How much a state asks of the user, least first; the button shows the
  // worst. A detached clone or link or a paused vault is the user's own
  // choice and never raises it; PDFs that wait on Zotero's side (a full
  // storage, files Zotero does not serve), a link's changes queued for a
  // later round and a vault whose directory is not there only say so. A vault
  // held by its guard waits for the user's word.
  const RANK = { ok: 0, new: 1, waiting: 1, queued: 1, pending: 2, busy: 3, conflicts: 4, held: 4, outdated: 4, error: 5 };
  const QUIET = ['detached', 'paused'];

  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

  // "a", "a and b", "a, b and c".
  const listed = (parts) => (parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts.join(''));

  // A stamp as the bar shows it: the time today, the day before that.
  function clock(iso) {
    const d = iso ? new Date(iso) : null;
    if (!d || Number.isNaN(d.getTime())) return '';
    return d.toDateString() === new Date().toDateString()
      ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  }

  // A server's name for an address: the registered remote's, else its host.
  function nameOf(url, servers) {
    let origin = '';
    try { origin = new URL(url).origin; } catch { return url || ''; }
    const known = (servers || []).find((s) => s.type === 'remote' && s.url === origin);
    return known ? known.name : new URL(origin).host;
  }

  // --- how a server of another address failed -------------------------------
  // A vault, a clone or a computer link of another server whose last round
  // failed on the way there says why by its status's `error_kind`
  // (docs/dev/https.md "Failures worded"; backend/gamma/gamma_sync.py
  // status_fields): a redirect (`move_to`, where it pointed), something in
  // front of the server that refused (`blocked`), a certificate not trusted
  // or changed (`cert`, what it said of itself), or an https:// address that
  // answered without TLS. The row's text and its title's tail come from the
  // kind; `last_error` stays the title's start, so the server's words are
  // always there in full. `net` is what lib/addresses.js knows beside the status (netState):
  // `accepted`, the digest of the certificate the window accepted, by bare
  // host name; `pinned` and `httpsSeen`, origins with a pinned certificate
  // and those that loaded over https; `moveFailed`, the origins whose
  // automatic move to https failed this session (lib/addresses.js autoUpgrade).

  // The https:// origin a redirect of `remoteUrl` to `moveTo` moves to by
  // itself, or '': the same host name (a URL's hostname: lowercase, IDN in
  // punycode), http:// to https://, no user in it, and no path beyond the
  // row's own (R2: the one move nobody is asked about, which the backend's
  // probe then requires a verified certificate for).
  function upgradeOf(remoteUrl, moveTo) {
    let a;
    let b;
    try {
      a = new URL(remoteUrl);
      b = new URL(moveTo);
    } catch {
      return '';
    }
    if (a.protocol !== 'http:' || b.protocol !== 'https:' || a.hostname !== b.hostname) return '';
    if (b.username || b.password || b.search || b.hash) return '';
    const own = a.pathname.replace(/\/+$/, '');
    return b.pathname.replace(/\/+$/, '') === own ? b.origin : '';
  }

  const hostOfUrl = (url) => {
    try { return new URL(url).hostname; } catch { return String(url || ''); }
  };

  // What a failure of kind `s.error_kind` reads as, for a row of another
  // server at `remoteUrl`: `{ text, more, fix }`, `fix` the action the row
  // offers (`{ action, button }`: trust-sync, open-server, use-https), or
  // null for a failure of no such kind.
  function failureOf(s, remoteUrl, servers, net = {}, device = COMPUTER) {
    const kind = s.error_kind;
    if (!kind || !remoteUrl) return null;
    const origin = originOf(remoteUrl);
    const host = hostOfUrl(remoteUrl);
    const known = (servers || []).find((x) => x.type === 'remote' && x.url === origin);
    const open = known ? { action: 'open-server', button: `Open ${known.name}` } : null;
    const server = known ? known.name : host;
    if (kind === 'redirected') {
      const to = upgradeOf(remoteUrl, s.move_to || '');
      if (to) {
        return { text: 'Moved to https', more: ' It is the same server over https.',
          fix: (net.moveFailed || []).includes(origin) ? { action: 'use-https', button: `Use ${to}` } : null };
      }
      return { text: 'Redirected', more: ' If the server moved, change its address in the launcher.', fix: null };
    }
    if (kind === 'blocked' && s.blocked === 'gateway') {
      return { text: 'Server not answering', fix: null,
        more: ` The proxy in front of ${host} answered and Gamma behind it did not: it may be stopped, or on another port. Syncing goes on once it answers.` };
    }
    if (kind === 'blocked') {
      return s.blocked === 'signin'
        ? { text: 'Sign-in in the way', fix: null,
          more: ` A sign-in page in front of ${host} answered instead of Gamma: let ${device}'s requests to /api/ through it (a bypass rule for /api/, or a service token).` }
        : { text: 'Blocked by a proxy', fix: null,
          more: ` If it asks you to sign in (Cloudflare Access and the like), let ${device}'s requests to /api/ through it.` };
    }
    if (kind === 'certificate') {
      const digest = s.cert && s.cert.sha256;
      if (digest && (net.accepted || {})[host.replace(/^\[(.*)\]$/, '$1')] === digest) {
        return { text: 'Certificate not trusted for syncing', more: ` This window trusts it; Gamma's server on ${device} does not.`,
          fix: { action: 'trust-sync', button: 'Trust it for syncing too' } };
      }
      return { text: 'Certificate not trusted', more: ` Open ${server} in Gamma to check it.`, fix: open };
    }
    if (kind === 'certificate_changed') {
      return { text: 'Certificate changed', more: ` Open ${server} in Gamma to check the new one.`, fix: open };
    }
    if (kind === 'not_https') {
      const before = (net.pinned || []).includes(origin) || (net.httpsSeen || []).includes(origin);
      return { text: 'Not HTTPS', fix: null, more: before ? ` ${host} answered without TLS where it used HTTPS before: someone may be in between.`
        : ' If it has no TLS proxy, change its address to http:// in the launcher.' };
    }
    return null;
  }

  // A row whose last round failed by one of failureOf's kinds, as it reads.
  function failedState(item, s, failure, extra = '') {
    const when = clock(s.last_attempt || s.last_sync);
    return { ...item, state: 'error', text: `${failure.text}${when ? ` · ${when}` : ''}`, title: `${s.last_error}${failure.more}${extra}`,
      ...(failure.fix ? { fix: failure.fix } : {}) };
  }

  // A byte count as the frontend's fmtBytes writes it ("4.2 MB").
  function size(n) {
    if (n < 1024) return `${n} B`;
    if (n < 1048576) return `${(n / 1024).toFixed(0)} KB`;
    if (n < 1073741824) return `${(n / 1048576).toFixed(1)} MB`;
    return `${(n / 1073741824).toFixed(1)} GB`;
  }

  // A clone of local server `server`: one row of its `GET /api/mirrors`.
  // `paused`: detached, which the panel's pause and resume do.
  function clone(server, info, servers, net = {}, device = COMPUTER) {
    const s = info.status || {};
    const p = s.progress || {};
    const item = {
      kind: 'clone', key: `clone:${server.id}:${info.workspace_id}`, server: server.id,
      id: info.workspace_id, name: info.name || info.remote_name || 'Clone',
      where: `Clone of ${info.remote_name || 'a workspace'} on ${nameOf(info.remote_url, servers)}`,
      paused: Boolean(info.detached || info.mode === 'off'),
    };
    if (item.paused) {
      return { ...item, state: 'detached', text: 'Detached', title: 'Nothing is pulled or pushed until you resume it; what both sides did meanwhile merges then.' };
    }
    if (s.running || s.asked_at) {
      const first = p.first ?? !s.last_sync;
      const text = `${first ? 'Cloning' : 'Syncing'}${p.total ? ` ${count(p.done)} / ${count(p.total)}` : '…'}`;
      const f = p.file;
      const file = f ? `${f.dir === 'up' ? '↑' : '↓'} ${size(f.done)}${f.total ? ` / ${size(f.total)}` : ''} · ${f.name}` : '';
      return { ...item, state: 'busy', text, progress: { first, done: p.done, total: p.total, file: f },
        file, title: [text, p.page, file].filter(Boolean).join(' · ') };
    }
    // The two servers keep the workspace's data in different shapes (one
    // runs a release with a migration the other lacks): paused until the
    // older one is updated (MirrorPopover versionGap).
    const gap = s.version_gap;
    if (gap) {
      return gap.here < gap.remote
        ? { ...item, state: 'outdated', text: 'Paused · update Gamma',
          title: 'The remote runs a newer version of Gamma. Sync is paused until you update this one; your edits stay here and go out then.' }
        : { ...item, state: 'outdated', text: 'Paused · the remote needs an update',
          title: 'The remote runs an older version of Gamma. Sync is paused until it is updated; your edits stay here and go out then.' };
    }
    if (info.conflicts_open) {
      return { ...item, state: 'conflicts', text: plural(info.conflicts_open, 'conflict'), title: 'Blocks both sides changed wait for a decision: open the clone to settle them.' };
    }
    const failure = s.last_error ? failureOf(s, info.remote_url, servers, net, device) : null;
    if (failure) return failedState(item, s, failure, ' Your edits stay here and are pushed once it syncs again.');
    if (s.last_error) {
      const unreachable = /cannot reach|timed out|refused|unreachable/i.test(s.last_error);
      const when = clock(s.last_attempt || s.last_sync);
      return { ...item, state: 'error', text: `${unreachable ? 'Remote unreachable' : 'Sync problem'}${when ? ` · ${when}` : ''}`,
        title: `${s.last_error}${unreachable ? ' Your edits stay here and are pushed once the remote is reachable again.' : ''}` };
    }
    if (!s.last_sync) {
      return { ...item, state: 'new', text: s.interrupted ? 'Interrupted · resuming' : 'Not cloned yet',
        title: s.interrupted ? 'The clone was interrupted; it continues in a moment.' : 'The clone starts in a moment.' };
    }
    if (info.pending_local) {
      return info.on_change
        ? { ...item, state: 'busy', text: 'Syncing your edits…', title: 'A round follows every edit; your changes are on their way.' }
        : { ...item, state: 'pending', text: 'Local edits not synced yet', title: 'Sync sends them, or the next automatic round does.' };
    }
    return { ...item, state: 'ok', text: `Up to date · ${clock(s.last_sync)}`, title: `Up to date since ${clock(s.last_sync)}.` };
  }

  // A Zotero library's name: My Library for the personal one, a group by its own.
  const libraryOf = (info) => (String(info.library || '').startsWith('users/') ? 'My Library' : info.library_name || 'a Zotero library');

  // A count as the pill writes it ("2,000").
  const count = (v) => Number(v || 0).toLocaleString();

  // The annotations' reasons for waiting that are a link's ordinary course
  // (the engine's sentences: a PDF not downloaded yet, one being placed in
  // its new file); the others ask for a look.
  const IN_COURSE = ['the PDF is not here yet', 'being placed in the new PDF'];

  // What waits on something outside Gamma (`status.waiting`) as the pill
  // words it, or null: a full storage at Zotero, then here, a key without
  // file access, the PDFs Zotero does not serve, failed transfers, then
  // annotations held for a look.
  function waitingOf(s) {
    const w = s.waiting || {};
    const f = w.files || {};
    const num = (v) => (Number.isFinite(v) ? v : 0);
    const pdfs = (n) => `${count(n)} ${n === 1 ? 'PDF waits' : 'PDFs wait'}`;
    const given = w.annotations && w.annotations.reasons;
    const reasons = given && typeof given === 'object' && !Array.isArray(given)
      ? Object.entries(given).filter(([why, n]) => !IN_COURSE.includes(why) && num(n) > 0) : [];
    const asking = reasons.reduce((sum, [, n]) => sum + n, 0);
    const missing = num(f.linked) + num(f.unavailable);
    if (num(f.quota)) {
      return { text: `Zotero storage is full · ${pdfs(num(f.quota))}`, title: 'Zotero\'s storage is full, so the PDFs it lacks are not sent; Gamma tries again later.' };
    }
    if (num(f.storage)) {
      return { text: `Storage here is full · ${pdfs(num(f.storage))}`, title: 'This server\'s storage is full, so PDFs from Zotero wait; they come once space frees.' };
    }
    if (num(f.no_access)) {
      return { text: `${pdfs(num(f.no_access))} for file access`, title: 'Your Zotero key cannot read this library\'s files: connect again in Gamma (Settings › Account & sync) with a key that has file access.' };
    }
    if (missing) {
      return { text: `${count(missing)} ${missing === 1 ? 'PDF' : 'PDFs'} not in Zotero Storage`, title: 'Linked files and files not in Zotero Storage (WebDAV) cannot be downloaded; they and their annotations stay in Zotero.' };
    }
    if (num(f.failed)) {
      return { text: `${count(num(f.failed))} ${num(f.failed) === 1 ? 'PDF transfer' : 'PDF transfers'} failed`, title: 'Gamma tries a few times, then waits until the file changes in Zotero.' };
    }
    if (asking) {
      return { text: `${count(asking)} ${asking === 1 ? 'annotation waits' : 'annotations wait'}`,
        title: `Held for a look in Gamma: ${reasons.map(([why, n]) => `${why} (${count(n)})`).join(', ')}.` };
    }
    return null;
  }

  // What a link's round at work is, in the pill's words: a force, the first
  // fill, or a sync; and whether the next round follows at once (the last
  // stopped at its bounds with work due, `status.fill`; not once a restart
  // cut it short, `status.interrupted`).
  const runLabel = (s) => (s.forced === 'pull' ? 'Force pull' : s.forced === 'push' ? 'Force push'
    : s.progress && s.progress.phase === 'first' ? 'First sync' : 'Syncing');
  const following = (s) => Boolean(s.fill) && Number(s.backlog) > 0 && !s.running && !s.last_error && !s.interrupted;
  // A failed round only connecting again mends: it reads before the conflicts.
  const HALTING = ['auth', 'not_connected', 'library_gone'];

  // A Zotero link of local server `server`: one row of its `GET
  // /api/zotero/links`, its error read by `status.error_kind`, never by the
  // sentence. `paused`: detached, which the panel's pause and resume do.
  function zotero(server, info) {
    const s = info.status || {};
    const p = s.progress || {};
    const library = libraryOf(info);
    const item = {
      kind: 'zotero', key: `zotero:${server.id}:${info.workspace_id}`, server: server.id,
      id: info.workspace_id, name: info.name || library, where: `Linked to Zotero · ${library}`,
      paused: Boolean(info.detached || info.mode === 'off'),
    };
    if (item.paused) {
      return { ...item, state: 'detached', text: 'Detached', title: 'Nothing goes to or comes from Zotero until you resume it; what both sides did meanwhile merges then.' };
    }
    if (s.running) {
      return { ...item, state: 'busy', text: `${runLabel(s)}${p.total ? ` ${count(p.done)} / ${count(p.total)}` : '…'}`, title: 'A round is running.' };
    }
    if (following(s)) {
      return { ...item, state: 'busy', text: `${runLabel(s)} · ${count(s.backlog)} left`, title: 'A round has just ended; the next one follows at once.' };
    }
    if (info.conflicts_open && !(s.last_error && HALTING.includes(s.error_kind))) {
      return { ...item, state: 'conflicts', text: plural(info.conflicts_open, 'conflict'), title: 'Changes both sides made wait for a decision: open the workspace to settle them.' };
    }
    if (s.last_error) {
      const when = clock(s.last_attempt || s.last_sync);
      const text = {
        offline: 'Zotero unreachable · your edits wait here',
        auth: 'Reconnect Zotero',
        not_connected: 'Reconnect Zotero',
        library_gone: `This key no longer reaches ${library}`,
        busy: 'Zotero is busy · retrying',
      }[s.error_kind] || `Sync problem${when ? ` · ${when}` : ''}`;
      const more = {
        offline: ' Your edits stay here and go to Zotero once it answers again.',
        auth: ' Connect your Zotero account again in Gamma: Settings › Account & sync.',
        not_connected: ' Connect your Zotero account in Gamma: Settings › Account & sync.',
        busy: ' Gamma tries again by itself.',
      }[s.error_kind] || '';
      return { ...item, state: 'error', text, title: `${s.last_error}${more}` };
    }
    if (!s.last_sync) {
      return { ...item, state: 'new', text: s.interrupted ? 'Interrupted · resuming' : 'Not synced yet',
        title: s.interrupted ? 'The first sync was interrupted; it continues in a moment.' : 'The first sync starts in a moment.' };
    }
    const backlog = Number(s.backlog) || 0;
    // (pending_local counts a page queued whatever it waits for: with a backlog, those wait with the queue)
    if (info.pending_local && !backlog) {
      return info.on_change
        ? { ...item, state: 'busy', text: 'Syncing your edits…', title: 'A round follows every edit; your changes are on their way.' }
        : { ...item, state: 'pending', text: 'Local edits not synced yet', title: 'Sync sends them, or the next automatic round does.' };
    }
    const since = backlog > 0 ? `Last round ${clock(s.last_sync)}.` : `Up to date since ${clock(s.last_sync)}.`;
    const waiting = waitingOf(s);
    if (waiting) return { ...item, state: 'waiting', text: waiting.text, title: `${since} ${waiting.title}` };
    if (backlog > 0) {
      return { ...item, state: 'queued', text: `${count(backlog)} ${backlog === 1 ? 'change' : 'changes'} queued · ${clock(s.last_sync)}`,
        title: `${since} ${backlog === 1 ? 'A queued change waits' : `${count(backlog)} queued changes wait`} for a later round: a retry, a PDF on its way, or a page still being edited.` };
    }
    return { ...item, state: 'ok', text: `Up to date · ${clock(s.last_sync)}`, title: `Up to date since ${clock(s.last_sync)}.` };
  }

  const originOf = (url) => {
    try { return new URL(url).origin; } catch { return url || ''; }
  };

  // The sync button's reading of all of it: the worst state, a word or two,
  // and a tooltip with the counts (a folder's vault a synced folder, a file's
  // a synced vault).
  function summarize(items, device = COMPUTER) {
    const kinds = (kind, scope) => items.filter((i) => i.kind === kind && (!scope || i.scope === scope)).length;
    const [clones, links, folders, files] = [kinds('clone'), kinds('zotero'), kinds('vault', 'folder'), kinds('vault', 'file')];
    const what = listed([clones && plural(clones, 'clone'), links && plural(links, 'Zotero link'),
      folders && plural(folders, 'synced folder'), files && plural(files, 'synced vault')].filter(Boolean));
    if (!items.length) return { state: 'none', text: '', title: `Nothing syncs with ${device} yet` };
    const live = items.filter((i) => !QUIET.includes(i.state));
    if (!live.length) return { state: 'paused', text: 'Paused', title: `${what} on ${device}: paused` };
    const state = live.reduce((worst, i) => (RANK[i.state] > RANK[worst] ? i.state : worst), 'ok');
    const n = live.filter((i) => i.state === state).length;
    // busy only because agents work (no round runs): say so, not "Syncing…"
    const agentsOnly = state === 'busy' && live.filter((i) => i.state === 'busy').every((i) => i.agentBusy);
    const text = agentsOnly ? 'Agent working' : {
      error: plural(n, 'problem'),
      conflicts: 'Conflicts',
      outdated: 'Update needed',
      held: 'Held',
      busy: 'Syncing…',
      pending: 'Not synced yet',
      new: 'Starting…',
      waiting: 'Waiting',
      queued: 'Changes queued',
      ok: 'Synced',
    }[state];
    // the first word in lower case, an acronym (PDFs) as it is
    return { state, text, title: `${what} on ${device}: ${text.replace(/^[A-Z][a-z]/, (s) => s.toLowerCase())}` };
  }

  // Every clone and Zotero link one local server keeps (`server`, its `id`
  // the rows' own): its answers to `GET /api/mirrors` and `GET
  // /api/zotero/links` (none from a server without such a list).
  function rowsOf(server, { mirrors = [], zotero: links = [] } = {}, servers = [], net = {}, device = COMPUTER) {
    return [...(mirrors || []).filter((m) => !isPublication(m)).map((m) => clone(server, m, servers, net, device)),
      ...(links || []).map((z) => zotero(server, z))];
  }

  // A mirror with a page filter (an empty one too) publishes pages to a
  // share host: no clone (MirrorPopover isPublication).
  const isPublication = (info) => Array.isArray(info && info.page_filter);

  // What the bar says once a row's pause, resume or sync was asked for
  // (`kind` clone or zotero), or '' for any other action.
  function actionSaid(kind, action, name) {
    if (kind === 'clone') {
      return { pause: `${name} is paused: nothing is pulled or pushed until you resume it.`,
        resume: `${name} follows its origin again; what both sides did meanwhile merges.`,
        sync: `Syncing ${name}…` }[action] || '';
    }
    if (kind === 'zotero') {
      return { pause: `${name} is paused: nothing goes to or comes from Zotero until you resume it.`,
        resume: `${name} syncs with Zotero again; what both sides did meanwhile merges.`,
        sync: `Syncing ${name} with Zotero…` }[action] || '';
    }
    return '';
  }

  return { COMPUTER, RANK, QUIET, plural, listed, clock, nameOf, originOf, hostOfUrl, upgradeOf, failureOf, failedState, count, size,
    clone, zotero, rowsOf, isPublication, summarize, actionSaid };
})());
