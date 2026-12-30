// The two files of the extension directory that never change between
// deployments: how to publish, and the frame the Worker (src/directory.js)
// draws every other page in. The listings themselves are in the database.
import { BRANCH, REPO, page } from './src/pages.js';

export function buildExtensions({ write, template }) {
  const publishing = `${REPO}/blob/${BRANCH}/docs/extensions/publishing.md`;
  write('extensions/_shell.html', template);
  write('extensions/publish/index.html', page(template, { path: '/extensions/publish/', title: 'Publish an extension',
    description: 'List a public GitHub repository in the Gamma extension directory, so every Gamma server can find it.', content: `
    <a class="directory__back" href="/extensions/">← All extensions</a>
    <h1>Publish an extension</h1>
    <p class="lead">Your GitHub repository is the package. List it here and every Gamma server can find it.</p>
    <section><h2>What the repository needs</h2>
      <ul>
        <li>It is public, with <code>gamma.json</code>, a <code>README.md</code> and a license file at the top.</li>
        <li>The id in <code>gamma.json</code> starts with the GitHub name of its owner and a dot, such as <code>your-name.reading-tools</code>. A name that starts with a digit gets <code>github.</code> in front.</li>
        <li><code>gamma.json</code> has a description and is at most 16 KiB.</li>
        <li>The tag matches the version in <code>gamma.json</code>. For version <code>1.0.0</code>, use <code>1.0.0</code> or <code>v1.0.0</code>.</li>
        <li>You installed that tag on a test server with <b>Add from GitHub</b> and tried it.</li>
      </ul>
      <a href="${publishing}">Publishing guide ↗</a>
    </section>
    <section><h2>Check it first</h2>
      <p>The <a href="${REPO}/tree/${BRANCH}/examples/gamma-extension">starter project</a> has a GitHub workflow of a few lines that runs the same check on every push to your repository. It lists everything that is missing. When you push a version tag, its summary links to the form below with both fields filled in.</p>
      <a href="${publishing}#2-check-it">Add the check to your repository ↗</a>
    </section>
    <section><h2>Submit it</h2>
      <p data-publish-link><a href="${REPO}/issues/new?template=extension_submission.yml">Fill in the form on GitHub ↗</a></p>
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
        <li>A maintainer reviews the exact commit for a first listing or a community update.</li>
        <li>Once approved, the listing appears here. A server fetches it when somebody opens the marketplace and its copy is over six hours old.</li>
      </ol>
    </section>
    <section><h2>Later versions</h2>
      <p>Gamma checks the newest version tag daily. After a successful check, Gamma lists official updates automatically and opens a review issue for community updates. To get feedback sooner, submit the tag yourself.</p>
      <p>To take an extension out of the directory, <a href="${REPO}/issues">open an issue</a> with the reason.</p>
    </section>` }));
}
