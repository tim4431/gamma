// The offline index, public catalog and pages refer to the same release
// commits. The build reads JSON only, never an extension's executable files.
import fs from 'node:fs';
import path from 'node:path';

const tile = icon => `<span class="directory__tile" aria-hidden="true">
  <svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
    ${icon === 'book' ? '<path d="M5 19V5a3 3 0 0 1 3-3h11v15H8a2.5 2.5 0 0 0 0 5h11v-5M9 6h6"/>'
      : '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>'}
  </svg></span>`;

function additions(m) {
  const locations = { tab: 'Workspace tab', dialog: 'Dialog', dock: 'Dock window' };
  return [
    ...(m.views || []).map(v => [v.title || m.name, locations[v.location || 'tab']]),
    ...(m.commands || []).map(c => [c.title || c.id, 'Command']),
    ...(m.layouts || []).map(l => [l.title || l.id, 'Layout preset']),
    ...(m.actions || []).map(a => [a.title || a.id, a.schedule ? 'Background action with optional schedule'
      : a.background ? 'Background action' : 'Server action']),
    ...(m.activate ? [['Activation hook', 'Runs when enabled']] : []),
  ];
}

export function buildExtensions({ root, repo, branch, write, esc, template }) {
  const dir = path.join(root, 'backend/gamma/builtin_extensions');
  const read = file => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  const index = read('official.json');
  const guide = `${repo}/blob/${branch}/docs/extensions/README.md`;
  const source = '<a href="/extensions/official.json">Download the release index</a> · Looking for the browser extension? <a href="https://gammapdf.com/connector">Get Gamma Connector</a>.';
  function page(url, title, description, content) {
    const fields = { title: esc(title), description: esc(description), path: url, pageClass: 'directory', source, content };
    write(url.slice(1) + 'index.html', template.replace(/{{(\w+)}}/g, (_, key) => fields[key]));
  }

  const rows = [];
  for (const [id, entry] of Object.entries(index)) {
    if (!/^[a-z][a-z0-9.-]{0,62}[a-z0-9]$/.test(id) || id.includes('..')
        || !/^https:\/\/github\.com\/[a-z0-9-]+\/[a-z0-9._-]+$/i.test(entry.repository)) {
      throw new Error(`Invalid extension id or repository for ${id}`);
    }
    const m = entry.manifest ||= read(id + '/gamma.json');
    const release = entry.releases.find(r => r.version === m.version && r.apiVersion === m.apiVersion);
    if (m.id !== id || m.name !== entry.name || !release
        || entry.releases.some(r => !/^[a-f0-9]{40}$/.test(r.commit))) {
      throw new Error(`Review the manifest and release pins for ${id}`);
    }
    const url = `/extensions/${id}/`;
    const git = entry.repository;
    const name = esc(m.name);
    const description = esc(m.description || '');
    const info = `v${esc(m.version)} · Extension API ${esc(m.apiVersion)}`;
    const features = additions(m);
    const keywords = [id, m.name, m.description, git, ...features.flat()].join(' ');
    rows.push(`<a class="directory__row" href="${url}" data-listing="${esc(keywords)}">
      ${tile(m.icon)}
      <div><h3>${name}</h3><p>${description}</p><small>${info}</small></div>
      <span class="directory__next">View details <span aria-hidden="true">→</span></span>
    </a>`);
    page(url, m.name + ' · Extensions', m.description || m.name, `
    <a class="directory__back" href="/extensions/">← All extensions</a>
    <header class="directory__head">
      ${tile(m.icon)}<div><h1>${name}</h1><p>Official · ${info}</p></div>
    </header>
    <p class="lead">${description}</p>
    <div class="directory__actions">
      <button class="btn btn--primary" type="button" hidden data-open-extension="${id}" aria-expanded="false" aria-controls="handoff">Open in your Gamma</button>
      <a class="btn btn--ghost" href="${git}/tree/${release.commit}">View source on GitHub ↗</a>
    </div>
    <div id="handoff" class="directory__handoff" hidden>
      <label for="server">Your Gamma server address</label>
      <div><input type="url" inputmode="url" id="server" spellcheck="false" autocomplete="off" placeholder="https://gamma.example.org" aria-describedby="server-hint server-error">
      <button type="button" class="btn btn--primary" data-visit>Open Gamma</button></div>
      <p id="server-error" role="alert"></p>
      <p id="server-hint">Your browser builds the link here. This site never receives or saves your address. Opening the listing won’t install or enable anything.</p>
    </div>
    <p class="directory__how">${fs.existsSync(path.join(dir, id, 'gamma.json'))
      ? `This extension comes with Gamma. Enable <b>${name}</b> in <b>Settings → Extensions</b>.`
      : `In <b>Settings → Extensions → Browse extensions</b>, search for <b>${name}</b>.`}
      <b>Open in your Gamma</b> requires a build with <b>Browse extensions</b>. Gamma 0.5.2 lists installed extensions only.</p>
    <section><h2>What it adds</h2><dl>${features.map(([title, type]) => `<div><dt>${esc(title)}</dt><dd>${type}</dd></div>`).join('')}</dl>
      <a href="${git}/tree/${release.commit}#readme">Read the documentation ↗</a>
    </section>
    <section><h2>Releases</h2>
      <p>Gamma selects the newest release compatible with your server’s extension API.</p>
      <dl>${entry.releases.map(r => `<div><dt>v${esc(r.version)}</dt><dd>API ${esc(r.apiVersion)}</dd>
        <dd><a href="${git}/commit/${r.commit}">${r.commit.slice(0, 8)} ↗</a></dd></div>`).join('')}</dl>
    </section>`);
  }
  write('extensions/official.json', JSON.stringify(index, null, 2) + '\n');
  page('/extensions/', 'Extension marketplace', 'Search official Gamma extensions by name, publisher or feature. Install from GitHub or build your own.', `
    <h1>Extension marketplace</h1>
    <p class="lead">Add a tab, change a layout or connect a service to Gamma.</p>
    <div class="directory__search">
      <label hidden>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
          <circle cx="10.5" cy="10.5" r="7.5"/><path d="m16 16 5 5"/>
        </svg>
        <input type="text" role="searchbox" inputmode="search" enterkeyhint="search" aria-label="Search extensions" placeholder="Search extensions" data-extension-search>
      </label>
      <button type="button" data-clear-search aria-label="Clear search" title="Clear search" hidden>×</button>
    </div>
    <section>
      <h2>Official extensions</h2>
      <p hidden data-no-results role="status">No matching extensions. Try another name, publisher or feature.</p>
      ${rows.join('\n')}
      <p class="directory__version">Using Gamma 0.5.2? Search here, then open <b>Settings → Extensions</b> in the app to enable installed extensions.</p>
    </section>
    <div class="directory__columns">
      <section><h2>Install from GitHub</h2>
        <p>In builds with <b>Browse extensions</b>, choose <b>Add from GitHub</b>. Paste a public repository and review the commit before installing.</p>
        <p>On a self-hosted server, the operator can allow admins to install code by setting <code>GAMMA_EXTENSION_INSTALL=1</code> and restarting Gamma.</p>
      </section>
      <section><h2>Build your own</h2>
        <p>Start with a <code>gamma.json</code> manifest. A layout needs only that file. Add JavaScript for a custom view or Python for a server action.</p>
        <a href="${guide}">Developer guide ↗</a> · <a href="${repo}/tree/${branch}/examples/gamma-extension">Starter project ↗</a>
      </section>
    </div>`);
}
