// The pages of the extension directory, drawn from what the database holds.
// Every value comes from somebody's manifest, so each one is escaped.
export const REPO = 'https://github.com/tim4431/Gamma';
export const BRANCH = 'main';

export const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const SOURCE = '<a href="/extensions/index.json">Download the directory</a> · Looking for the browser extension? <a href="https://gammapdf.com/connector">Get Gamma Connector</a>.';

// `shell` is templates/page.html with its includes, as the build leaves it.
export const page = (shell, { path, title, description, content, pageClass = 'directory' }) => {
  const fields = { title: esc(title), description: esc(description), path, pageClass, source: SOURCE, content };
  return shell.replace(/{{(\w+)}}/g, (_, key) => fields[key]);
};

// Only this official listing has matching artwork in the site build.
const isDaily = (id, channel) => channel === 'official' && id === 'daily-arxiv';
const tile = (icon, daily) => daily ? `<span class="directory__tile directory__tile--daily" aria-hidden="true">
  <svg viewBox="0 0 32 32" width="34" height="34" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M5 8v18a2 2 0 0 0 2 2h15"/>
    <path d="M10 5a1 1 0 0 1 1-1h10l6 6v12a1 1 0 0 1-1 1H11a1 1 0 0 1-1-1zM20 4v7h7M14.5 14h8m-8 4h5"/>
  </svg></span>` : `<span class="directory__tile" aria-hidden="true">
  <svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
    ${icon === 'book' ? '<path d="M5 19V5a3 3 0 0 1 3-3h11v15H8a2.5 2.5 0 0 0 0 5h11v-5M9 6h6"/>'
      : '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>'}
  </svg></span>`;

// What a permission of the manifest is for. The reason is the author's.
const PERMISSIONS = { ai: 'Your AI model' };

function additions(m) {
  const locations = { tab: 'Workspace tab', dialog: 'Dialog', dock: 'Dock window' };
  return [
    ...(m.views || []).map(v => [v.title || m.name, locations[v.location || 'tab']]),
    ...(m.commands || []).map(c => [c.title || c.id, 'Command']),
    ...(m.layouts || []).map(l => [l.title || l.id, 'Layout preset']),
    ...(m.actions || []).map(a => [a.title || a.id, (a.schedule ? 'Background action with optional schedule'
      : a.background ? 'Background action' : 'Server action') + chat(a)]),
    ...(m.activate ? [['Activation hook', 'Runs when enabled']] : []),
  ];
}

// An action changes something unless its manifest says otherwise.
const chat = action => (!action.chat ? '' : `. For the assistant: ${action.chat.changes === false ? 'reads only' : 'can change something'}`);

const starred = entry => (entry.stars ? `★ ${entry.stars.toLocaleString('en')}` : '');
const line = parts => parts.filter(Boolean).join(' · ');

// What the row and the page of an extension both show.
const common = ({ manifest, repository }) => ({
  git: esc(repository), owner: esc(repository.split('/')[3]), name: esc(manifest.name), description: esc(manifest.description || ''),
  info: `v${esc(manifest.version)} · Extension API&nbsp;${esc(manifest.apiVersion)}`,
});

export function detailPage(shell, id, entry, channel) {
  const m = entry.manifest;
  const { git, owner, name, description, info } = common(entry);
  const { commit } = entry.releases[0];
  const asks = Object.entries(m.permissions || {});
  const pushed = entry.updated && new Date(entry.updated).toLocaleDateString('en', { dateStyle: 'long', timeZone: 'UTC' });
  return page(shell, { path: `/extensions/${esc(id)}/`, title: `${m.name} · Extensions`, description: m.description || m.name, content: `
  <a class="directory__back" href="/extensions/">← All extensions</a>
  <header class="directory__head">
    ${tile(m.icon, isDaily(id, channel))}<div><h1>${name}</h1><p>${channel === 'official' ? 'Official' : 'Community'} · by <a href="https://github.com/${owner}">${owner}</a> · ${info}</p>
    ${entry.stars || pushed ? `<p>${line([starred(entry) && `<span aria-label="${entry.stars} stars on GitHub">${starred(entry)}</span>`, pushed && `Last push ${pushed}`])}</p>` : ''}</div>
  </header>
  <p class="lead">${description}</p>
  ${entry.withdrawn ? `<div class="callout callout--caution"><p><b>Withdrawn from the directory.</b> ${esc(entry.withdrawn)}</p>
    <p>Gamma no longer installs or updates it. A server that has it keeps its copy until an admin removes it.</p></div>` : ''}
  <div class="directory__actions">
    ${entry.withdrawn ? '' : `<button class="btn btn--primary" type="button" hidden data-open-extension="${esc(id)}" aria-expanded="false" aria-controls="handoff">Open in your Gamma</button>`}
    <a class="btn btn--ghost" href="${git}/tree/${commit}">View source on GitHub ↗</a>
  </div>
  ${entry.withdrawn ? '' : `<div id="handoff" class="directory__form" hidden>
    <label for="server">Your Gamma server address</label>
    <div><input type="url" inputmode="url" id="server" spellcheck="false" autocomplete="off" placeholder="https://gamma.example.org" aria-describedby="server-hint server-error">
    <button type="button" class="btn btn--primary" data-visit>Open Gamma</button></div>
    <p id="server-error" role="alert"></p>
    <p id="server-hint">Your browser builds the link here. This site never receives or saves your address. Opening the listing won’t install or enable anything.</p>
  </div>
  <p class="directory__how">Open <b>Extensions…</b> from your account menu and search for <b>${name}</b>.
    An admin installs it once on a self-hosted server or the standalone desktop app.
    Each reader chooses <b>Enable and open</b>. <a href="/docs/#in-app-extensions">Installation guide</a></p>
  <p class="directory__how"><b>Open in your Gamma</b> requires Gamma 0.5.4 or later.</p>`}
  ${channel === 'community' && !entry.withdrawn ? `<div class="callout callout--important"><p><b>Community extension.</b> ${owner} publishes it, not the Gamma project. A check of the files passed and a maintainer approved the listing, which is no audit of the code. ${m.actions?.length
    ? 'It runs code on the server with the access Gamma itself has. Install it if you trust the publisher.'
    : 'Its code runs with your access to Gamma. Install it if you trust the publisher.'}</p></div>` : ''}
  <section><h2>What it adds</h2><dl>${additions(m).map(([title, type]) => `<div><dt>${esc(title)}</dt><dd>${type}</dd></div>`).join('')}</dl>
    <a href="${git}/tree/${commit}#readme">Read the documentation ↗</a>
  </section>
  ${asks.length ? `<section><h2>What it asks for</h2>
    <p>Gamma asks each person who turns it on. They can say no and change the answer later. The reason is the publisher’s.</p>
    <dl>${asks.map(([permission, reason]) => `<div><dt>${esc(PERMISSIONS[permission] || permission)}</dt><dd>${esc(reason)}</dd></div>`).join('')}</dl>
  </section>` : ''}
  <section><h2>Releases</h2>
    <p>Gamma selects the newest release compatible with your server’s extension API.</p>
    <dl>${entry.releases.map(r => `<div><dt>v${esc(r.version)}</dt><dd>API ${esc(r.apiVersion)}</dd>
      <dd><a href="${git}/commit/${r.commit}">${r.commit.slice(0, 8)} ↗</a></dd></div>`).join('')}</dl>
  </section>` });
}

function row(id, entry, channel) {
  const m = entry.manifest;
  const { git, owner, name, description, info } = common(entry);
  const keywords = [id, m.name, m.description, git, channel, ...additions(m).flat()];
  // Include the terms in the marketplace introduction as well as the manifest labels.
  if (m.views?.some(view => !view.location || view.location === 'tab')) keywords.push('tabs');
  if (m.commands?.length) keywords.push('commands');
  if (m.actions?.some(action => action.schedule)) keywords.push('scheduled tasks');
  const daily = isDaily(id, channel);
  return `<a class="directory__row${daily ? ' directory__row--featured' : ''}" href="/extensions/${esc(id)}/" data-listing="${esc(keywords.join(' '))}">
    <div class="directory__listing">
      <div class="directory__identity">
        ${tile(m.icon, daily)}
        <div><h3>${name}</h3><small>${line([`By ${owner}`, starred(entry)])}</small></div>
      </div>
      ${description ? `<p>${description}</p>` : ''}
      <div class="directory__links">
        <span class="btn btn--primary">View details <span aria-hidden="true">→</span></span>
        <small>${info}</small>
      </div>
    </div>
    ${daily ? `<div class="directory__preview"><img src="/media/daily-arxiv.webp" width="1604" height="1037" alt=""></div>` : ''}
  </a>`;
}

const rows = (entries, channel) => Object.entries(entries).filter(([, entry]) => !entry.withdrawn)
  .sort(([, a], [, b]) => (b.stars || 0) - (a.stars || 0) || a.name.localeCompare(b.name))
  .map(([id, entry]) => row(id, entry, channel)).join('\n');

export const listPage = (shell, { official, community }) => page(shell, {
  path: '/extensions/', title: 'Extension marketplace', pageClass: 'directory marketplace',
  description: 'Search Gamma extensions by name, publisher or feature. Install from GitHub or publish your own.',
  content: `
  <header class="marketplace__hero">
    <h1>Extension <span class="marker">marketplace</span></h1>
    <p class="lead">Add tabs, commands and scheduled tasks to Gamma. <a href="/docs/#in-app-extensions">How to install <span aria-hidden="true">↗</span></a></p>
    <div class="directory__search">
      <label hidden>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
          <circle cx="10.5" cy="10.5" r="7.5"/><path d="m16 16 5 5"/>
        </svg>
        <input type="text" role="searchbox" inputmode="search" enterkeyhint="search" aria-label="Search extensions" placeholder="Search extensions" aria-keyshortcuts="Control+k Meta+k" data-extension-search>
        <kbd aria-hidden="true">Ctrl K</kbd>
      </label>
      <button type="button" data-clear-search aria-label="Clear search" title="Clear search" hidden>×</button>
    </div>
  </header>
  <p class="directory__empty" hidden data-no-results role="status"><b>No matching extensions.</b> Try another name, publisher or feature.</p>
  <section data-listings>
    <h2><svg width="24" height="24" viewBox="0 0 24 24" fill="var(--accent)" aria-hidden="true">
      <path d="M9 3a4 4 0 0 1 6 0 4 4 0 0 1 5.2 4 4 4 0 0 1 1 6.3 4 4 0 0 1-3.3 5.5 4 4 0 0 1-5.9 2.1 4 4 0 0 1-5.9-2.1 4 4 0 0 1-3.3-5.5A4 4 0 0 1 3.8 7 4 4 0 0 1 9 3Z"/>
      <path d="m8 12 2.6 2.6L16 9.4" fill="none" stroke="var(--dark)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>Official extensions</h2>
    <p>Gamma’s maintainers approve official status. Updates from the registered repository are listed automatically after checks.</p>
    ${rows(official, 'official') || '<p class="directory__empty">No official extensions are listed yet.</p>'}
  </section>
  <section data-listings>
    <h2><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
      <circle cx="9" cy="8" r="3.5"/><path d="M2 20v-1a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v1M16 4.7a3.5 3.5 0 0 1 0 6.6M18.5 14.4A5 5 0 0 1 22 19v1"/>
    </svg>Community extensions</h2>
    <p>Each release passes file checks and requires maintainer approval. Install only from publishers you trust.</p>
    ${rows(community, 'community') || `<div class="directory__empty">
      <p><b>None yet.</b> Share an extension you’ve built for Gamma.</p>
      <a class="btn btn--ghost" href="/extensions/publish/"><span aria-hidden="true">+</span> Publish an extension</a>
    </div>`}
  </section>
  <div class="directory__columns">
    <section><h2>Install from GitHub</h2>
      <p>For an unlisted extension, go to <b>Settings → Extensions</b> and choose <b>Add from GitHub</b>. Paste the public repository URL and review the commit before installing.</p>
      <details><summary>Self-hosted servers</summary>
        <p>Ask an admin to turn on <b>Allow installs</b> in those settings first. On Gamma 0.5.4 or older, set <code>GAMMA_EXTENSION_INSTALL=1</code> on the server and restart it.</p>
      </details>
    </section>
    <section><h2>Build your own</h2>
      <p>Start with a <code>gamma.json</code> manifest. A layout needs only that file. Add JavaScript for a custom view or Python for a server action.</p>
      <p><a href="${REPO}/blob/${BRANCH}/docs/extensions/README.md">Developer guide ↗</a> · <a href="${REPO}/tree/${BRANCH}/examples/gamma-extension">Starter project ↗</a></p>
      <p><a href="/extensions/publish/">Publish an extension</a></p>
    </section>
  </div>`,
});
