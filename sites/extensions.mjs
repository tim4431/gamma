// The offline index, public catalog and pages refer to the same release
// commits. The build reads JSON only, never an extension's executable files.
// tools/extension_directory.py holds the rules of the two lists read here.
import fs from 'node:fs';
import path from 'node:path';

const MAX_INDEX = 4 << 20; // servers read 8 MiB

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

function review(id, entry) {
  if (!/^[a-z][a-z0-9.-]{0,62}[a-z0-9]$/.test(id) || id.includes('..')
      || !/^https:\/\/github\.com\/[a-z0-9-]+\/[a-z0-9._-]+$/i.test(entry.repository)) {
    throw new Error(`Invalid extension id or repository for ${id}`);
  }
  const m = entry.manifest;
  const release = entry.releases.find(r => r.version === m.version && r.apiVersion === m.apiVersion);
  if (m.id !== id || m.name !== entry.name || !release
      || entry.releases.some(r => !/^[a-f0-9]{40}$/.test(r.commit))) {
    throw new Error(`Review the manifest and release pins for ${id}`);
  }
  return release;
}

// GitHub's stars and last push. Without a token, or on any failure, the
// directory goes out without them.
async function addPopularity(entries) {
  const token = process.env.GITHUB_TOKEN;
  if (!token) return;
  await Promise.all(entries.map(async entry => {
    try {
      const response = await fetch(entry.repository.replace('https://github.com/', 'https://api.github.com/repos/'), {
        headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const { stargazers_count: stars, pushed_at: updated } = await response.json();
      if (Number.isInteger(stars)) entry.stars = stars;
      if (!Number.isNaN(Date.parse(updated))) entry.updated = updated;
    } catch (error) {
      console.log(`${entry.repository}: no stars (${error.message})`);
    }
  }));
}

export async function buildExtensions({ root, repo, branch, write, esc, template }) {
  const dir = path.join(root, 'backend/gamma/builtin_extensions');
  const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
  const official = read(path.join(dir, 'official.json'));
  const community = read(path.join(root, 'sites/community.json'));
  for (const [id, entry] of Object.entries(official)) entry.manifest ||= read(path.join(dir, id, 'gamma.json'));
  // Servers of before the community directory read this one, so it stays as
  // it was: no stars, nothing but official extensions.
  write('extensions/official.json', JSON.stringify(official, null, 2) + '\n');
  await addPopularity([...Object.values(official), ...Object.values(community)]);
  const index = JSON.stringify({ schema: 1, official, community });
  if (Buffer.byteLength(index) > MAX_INDEX) throw new Error('extensions/index.json exceeds 4 MiB');
  write('extensions/index.json', index + '\n');

  const guide = `${repo}/blob/${branch}/docs/extensions/README.md`;
  const publishing = `${repo}/blob/${branch}/docs/extensions/publishing.md`;
  const source = '<a href="/extensions/index.json">Download the directory</a> · Looking for the browser extension? <a href="https://gammapdf.com/connector">Get Gamma Connector</a>.';
  function page(url, title, description, content) {
    const fields = { title: esc(title), description: esc(description), path: url, pageClass: 'directory', source, content };
    write(url.slice(1) + 'index.html', template.replace(/{{(\w+)}}/g, (_, key) => fields[key]));
  }
  const starred = entry => (entry.stars ? `★ ${entry.stars.toLocaleString('en')}` : '');
  const line = parts => parts.filter(Boolean).join(' · ');

  function listing(id, entry, channel) {
    const release = review(id, entry);
    const m = entry.manifest;
    const url = `/extensions/${id}/`;
    const git = entry.repository;
    const owner = git.split('/')[3];
    const name = esc(m.name);
    const description = esc(m.description || '');
    const info = `v${esc(m.version)} · Extension API&nbsp;${esc(m.apiVersion)}`;
    const features = additions(m);
    const keywords = [id, m.name, m.description, git, channel, ...features.flat()].join(' ');
    const pushed = entry.updated && new Date(entry.updated).toLocaleDateString('en', { dateStyle: 'long', timeZone: 'UTC' });
    page(url, m.name + ' · Extensions', m.description || m.name, `
    <a class="directory__back" href="/extensions/">← All extensions</a>
    <header class="directory__head">
      ${tile(m.icon)}<div><h1>${name}</h1><p>${channel === 'official' ? 'Official' : 'Community'} · by <a href="https://github.com/${owner}">${owner}</a> · ${info}</p>
      ${entry.stars || pushed ? `<p>${line([starred(entry) && `<span aria-label="${entry.stars} stars on GitHub">${starred(entry)}</span>`, pushed && `Last push ${pushed}`])}</p>` : ''}</div>
    </header>
    <p class="lead">${description}</p>
    ${entry.withdrawn ? `<div class="callout callout--caution"><p><b>Withdrawn from the directory.</b> ${esc(entry.withdrawn)}</p>
      <p>Gamma no longer installs or updates it. A server that has it keeps its copy until an admin removes it.</p></div>` : ''}
    <div class="directory__actions">
      ${entry.withdrawn ? '' : `<button class="btn btn--primary" type="button" hidden data-open-extension="${id}" aria-expanded="false" aria-controls="handoff">Open in your Gamma</button>`}
      <a class="btn btn--ghost" href="${git}/tree/${release.commit}">View source on GitHub ↗</a>
    </div>
    ${entry.withdrawn ? '' : `<div id="handoff" class="directory__form" hidden>
      <label for="server">Your Gamma server address</label>
      <div><input type="url" inputmode="url" id="server" spellcheck="false" autocomplete="off" placeholder="https://gamma.example.org" aria-describedby="server-hint server-error">
      <button type="button" class="btn btn--primary" data-visit>Open Gamma</button></div>
      <p id="server-error" role="alert"></p>
      <p id="server-hint">Your browser builds the link here. This site never receives or saves your address. Opening the listing won’t install or enable anything.</p>
    </div>
    <p class="directory__how">${channel === 'official' && fs.existsSync(path.join(dir, id, 'gamma.json'))
      ? `This extension comes with Gamma. Enable <b>${name}</b> in <b>Settings → Extensions</b>.`
      : `In <b>Settings → Extensions → Browse extensions</b>, search for <b>${name}</b>. An admin of the server installs it.`}
      <b>Open in your Gamma</b> needs a Gamma newer than 0.5.2.</p>`}
    ${channel === 'community' && !entry.withdrawn ? `<div class="callout callout--important"><p><b>Community extension.</b> ${owner} publishes it, not the Gamma project. A check of the files passed and a maintainer approved the listing, which is no audit of the code. ${m.actions?.length
      ? 'It runs code on the server with the access Gamma itself has. Install it if you trust the publisher.'
      : 'Its code runs with your access to Gamma. Install it if you trust the publisher.'}</p></div>` : ''}
    <section><h2>What it adds</h2><dl>${features.map(([title, type]) => `<div><dt>${esc(title)}</dt><dd>${type}</dd></div>`).join('')}</dl>
      <a href="${git}/tree/${release.commit}#readme">Read the documentation ↗</a>
    </section>
    <section><h2>Releases</h2>
      <p>Gamma selects the newest release compatible with your server’s extension API.</p>
      <dl>${entry.releases.map(r => `<div><dt>v${esc(r.version)}</dt><dd>API ${esc(r.apiVersion)}</dd>
        <dd><a href="${git}/commit/${r.commit}">${r.commit.slice(0, 8)} ↗</a></dd></div>`).join('')}</dl>
    </section>`);
    return entry.withdrawn ? '' : `<a class="directory__row" href="${url}" data-listing="${esc(keywords)}">
      ${tile(m.icon)}
      <div><h3>${name}</h3><p>${description}</p><small>${line([channel === 'community' && `By ${owner}`, starred(entry), info])}</small></div>
      <span class="directory__next">View details <span aria-hidden="true">→</span></span>
    </a>`;
  }
  const rows = (entries, channel) => Object.entries(entries)
    .sort(([, a], [, b]) => (b.stars || 0) - (a.stars || 0) || a.name.localeCompare(b.name))
    .map(([id, entry]) => listing(id, entry, channel)).join('\n').trim();

  page('/extensions/', 'Extension marketplace', 'Search Gamma extensions by name, publisher or feature. Install from GitHub or publish your own.', `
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
        <p>On a self-hosted server, the operator can allow admins to install code by setting <code>GAMMA_EXTENSION_INSTALL=1</code> and restarting Gamma. Gamma 0.5.2 lists installed extensions only.</p>
      </section>
      <section><h2>Build your own</h2>
        <p>Start with a <code>gamma.json</code> manifest. A layout needs only that file. Add JavaScript for a custom view or Python for a server action.</p>
        <p><a href="${guide}">Developer guide ↗</a> · <a href="${repo}/tree/${branch}/examples/gamma-extension">Starter project ↗</a></p>
        <p><a href="/extensions/publish/">Publish an extension</a></p>
      </section>
    </div>`);

  page('/extensions/publish/', 'Publish an extension', 'List a public GitHub repository in the Gamma extension directory, so every Gamma server can find it.', `
    <a class="directory__back" href="/extensions/">← All extensions</a>
    <h1>Publish an extension</h1>
    <p class="lead">Your GitHub repository is the package. List it here and every Gamma server can find it.</p>
    <section><h2>What the repository needs</h2>
      <ul>
        <li>It is public, with <code>gamma.json</code>, a <code>README.md</code> and a license file at the top.</li>
        <li>The id in <code>gamma.json</code> starts with the GitHub name of its owner, such as <code>your-name.reading-tools</code>. A name that starts with a digit gets <code>github.</code> in front.</li>
        <li><code>gamma.json</code> has a description and is at most 16 KiB.</li>
        <li>A tag marks the version and matches it: <code>v1.0.0</code> for version <code>1.0.0</code>.</li>
        <li>You installed that tag on a test server with <b>Add from GitHub</b> and tried it.</li>
      </ul>
      <a href="${publishing}">Publishing guide ↗</a>
    </section>
    <section><h2>Check it first</h2>
      <p>The <a href="${repo}/tree/${branch}/examples/gamma-extension">starter project</a> has a GitHub workflow of a few lines that runs the same check on every push to your repository. It lists everything that is missing. When you push a version tag, its summary links to the form below with both fields filled in.</p>
      <a href="${publishing}#2-check-it">Add the check to your repository ↗</a>
    </section>
    <section><h2>Submit it</h2>
      <p data-publish-link><a href="${repo}/issues/new?template=extension_submission.yml">Fill in the form on GitHub ↗</a></p>
      <div id="publish" class="directory__form" hidden>
        <label for="repository">Repository</label>
        <div><input type="text" id="repository" inputmode="url" spellcheck="false" autocapitalize="off" autocomplete="off" placeholder="owner/repo" aria-describedby="publish-hint publish-error"></div>
        <label for="ref">Version tag</label>
        <div><input type="text" id="ref" spellcheck="false" autocapitalize="off" autocomplete="off" placeholder="v1.0.0" aria-describedby="publish-hint publish-error">
        <button type="button" class="btn btn--primary" data-submit>Continue on GitHub</button></div>
        <p id="publish-error" role="alert"></p>
        <p id="publish-hint">This opens an issue form with both filled in. You need a GitHub account, and the issue is public.</p>
      </div>
    </section>
    <section><h2>What happens next</h2>
      <ol>
        <li>A check reads the repository at that tag without running it, and posts the result on your issue within a few minutes. If something is missing, the result lists all of it and says <a href="${publishing}#if-the-check-refuses-it">how to correct it</a>.</li>
        <li>A maintainer looks at the exact commit the check found and approves it.</li>
        <li>The listing appears here once that approval is merged. A server fetches it when somebody opens the marketplace and its copy is over six hours old.</li>
      </ol>
    </section>
    <section><h2>Later versions</h2>
      <p>Push a new version tag. A daily check finds it and proposes it to the maintainers. A submission with the new tag is faster.</p>
      <p>To take an extension out of the directory, <a href="${repo}/issues">open an issue</a> with the reason.</p>
    </section>`);
}
