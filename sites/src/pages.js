// The pages of the extension directory, drawn from what the database holds.
// Every value comes from somebody's manifest, so each one is escaped.
export const REPO = 'https://github.com/tim4431/Gamma';
export const BRANCH = 'main';

export const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const SOURCE = '<a href="/extensions/index.json">Download the directory</a> · Looking for the browser extension? <a href="https://gammapdf.com/connector">Get Gamma Connector</a>.';

// `shell` is templates/page.html with its includes, as the build leaves it.
export const page = (shell, { path, title, description, content }) => {
  const fields = { title: esc(title), description: esc(description), path, pageClass: 'directory', source: SOURCE, content };
  return shell.replace(/{{(\w+)}}/g, (_, key) => fields[key]);
};

const tile = icon => `<span class="directory__tile" aria-hidden="true">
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
    ${tile(m.icon)}<div><h1>${name}</h1><p>${channel === 'official' ? 'Official' : 'Community'} · by <a href="https://github.com/${owner}">${owner}</a> · ${info}</p>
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
  const keywords = [id, m.name, m.description, git, channel, ...additions(m).flat()].join(' ');
  return `<a class="directory__row" href="/extensions/${esc(id)}/" data-listing="${esc(keywords)}">
    ${tile(m.icon)}
    <div><h3>${name}</h3><p>${description}</p><small>${line([channel === 'community' && `By ${owner}`, starred(entry), info])}</small></div>
    <span class="directory__next">View details <span aria-hidden="true">→</span></span>
  </a>`;
}

const rows = (entries, channel) => Object.entries(entries).filter(([, entry]) => !entry.withdrawn)
  .sort(([, a], [, b]) => (b.stars || 0) - (a.stars || 0) || a.name.localeCompare(b.name))
  .map(([id, entry]) => row(id, entry, channel)).join('\n');

export const listPage = (shell, { official, community }) => page(shell, {
  path: '/extensions/', title: 'Extension marketplace',
  description: 'Search Gamma extensions by name, publisher or feature. Install from GitHub or publish your own.',
  content: `
  <h1>Extension marketplace</h1>
  <p class="lead">Add tabs, commands and scheduled tasks to Gamma. <a href="/docs/#in-app-extensions">Learn how extensions work</a></p>
  <div class="directory__search">
    <label hidden>
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
        <circle cx="10.5" cy="10.5" r="7.5"/><path d="m16 16 5 5"/>
      </svg>
      <input type="text" role="searchbox" inputmode="search" enterkeyhint="search" aria-label="Search extensions" placeholder="Search extensions" data-extension-search>
    </label>
    <button type="button" data-clear-search aria-label="Clear search" title="Clear search" hidden>×</button>
  </div>
  <p hidden data-no-results role="status">No matching extensions. Try another name, publisher or feature.</p>
  <section data-listings>
    <h2>Official extensions</h2>
    <p>Gamma’s maintainers review the code of every release.</p>
    ${rows(official, 'official')}
  </section>
  <section data-listings>
    <h2>Community extensions</h2>
    <p>Made by other people. Each release passes a check of its files and is listed at one exact commit. Nobody at Gamma audits the code, so install what you trust.</p>
    ${rows(community, 'community') || '<p class="directory__empty">None yet. <a href="/extensions/publish/">Publish the first one</a>.</p>'}
  </section>
  <div class="directory__columns">
    <section><h2>Install from GitHub</h2>
      <p>An extension need not be listed here. In <b>Settings → Extensions</b>, choose <b>Add from GitHub</b>, paste a public repository and review the commit before installing.</p>
      <p>On a self-hosted server, an admin turns on <b>Allow installs</b> there first. Gamma 0.5.4 and older have no such switch: set <code>GAMMA_EXTENSION_INSTALL=1</code> on the server and restart it.</p>
    </section>
    <section><h2>Build your own</h2>
      <p>Start with a <code>gamma.json</code> manifest. A layout needs only that file. Add JavaScript for a custom view or Python for a server action.</p>
      <p><a href="${REPO}/blob/${BRANCH}/docs/extensions/README.md">Developer guide ↗</a> · <a href="${REPO}/tree/${BRANCH}/examples/gamma-extension">Starter project ↗</a></p>
      <p><a href="/extensions/publish/">Publish an extension</a></p>
    </section>
  </div>`,
});
