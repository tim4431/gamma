# gammapdf.com

The product website: the front page, the pricing page, the extension directory and the
repository's documents rendered as pages (the user guide and Help, the privacy policy,
the Gamma Cloud terms, the design pages), served by a Cloudflare Worker with static assets.
Nothing here is part of the app. The front page and `/pricing` are written by
hand. The front page shows four demos including Daily arXiv, six tiles and
the download and self-hosting sections. The README and the user guide keep the
full feature list. The hero's headline writes its word the ways a note takes
it (`site.js`): *papers* typed, *books* typed as `$\text{books}$` and
rendered as LaTeX, *documents* typed as `` `documents` `` and rendered as
code, *notes* handwritten, each deleted before the next, the line gliding to
stay centred. It stays on *papers* without script or under
`prefers-reduced-motion`. The site shares its artwork and badges with the
README and uses the app's font. The build renders the documentation from
Markdown, and the Worker reads extension listings from D1. The pricing page's
numbers follow the account server's plans
([docs/dev/billing.md](../docs/dev/billing.md) "The website").

```
sites/
  site/            the hand-written pages as deployed: index.html,
                   pricing.html, styles.css, site.js, docnav.js, 404.html,
                   robots.txt, _redirects, _headers, and media/ with the cuts of
                   the demos and their stills
  templates/       header and footer, pulled into every page by `<!--#include name -->`;
                   page.html wraps a Markdown page on its own (the privacy policy, the terms),
                   doc.html one with the documentation sidebar
  build.mjs        assembles dist/ (see below)
  extensions.mjs   writes the publishing page and the frame of the directory's pages
  src/index.js     the Worker: sends www and plain http to https://gammapdf.com,
                   serves everything but the extension directory from the assets binding
  src/directory.js, src/pages.js  the extension directory, read from the database
  migrations/      the tables of that database
  database.mjs     creates it, applies the migrations and fills a new one
  test/            the directory's tests, `npm test`
  wrangler.jsonc   the Worker config, custom domains gammapdf.com + www
  dist/            build output, ignored
```

## What the build does

`npm run build` runs `build.mjs`, which:

1. copies `site/` to `dist/`, expanding the includes in every `.html`, and
   each `<!--#repofile path -->` into that file of the repository, escaped
   for HTML, with LF line ends; a file that is missing fails the build. The
   self-hosting section's compose block is
   `<!--#repofile docker-compose.yml.example -->`: what the page shows is the
   repository's file, never a copy, so it is edited there;
2. copies what the pages use from the repository into `dist/media/`: the
   favicon (`frontend/public/media/icons/`), the logo and the hero PNG, which
   is the page's `og:image` (`docs/assets/branding/`), the Mac App Store,
   iPad App Store, Android and Chrome Web Store badges (`docs/assets/badges/`),
   the hero still (`docs/assets/screenshots/hero-app.webp`, shot by
   `tools/readme-media/shoot-hero.mjs`), the extension directory's Daily arXiv screenshot
   (`docs/assets/screenshots/daily-arxiv.webp`, from the
   [extension's feed screenshot](https://github.com/tim4431/gamma-daily-arxiv/blob/main/docs/feed.webp)),
   the app's Latin subset of Inter
   with its licence, `inter-OFL.txt` (`desktop/ui/fonts/`), KaTeX's main
   face with its licence, for the headline's rendered LaTeX, from the site's
   own `katex` dev dependency (`sites/node_modules/katex/`), and every clip's
   docs copy, `docs/user_guide/clips/<id>.svg`, at `/media/clips/<id>.svg`.
   A clip is a self-contained SVG that animates inside an `<img>` under the
   site's CSP, follows the visitor's colour scheme by itself, stops after
   three loops and stays still under `prefers-reduced-motion`; the copies are
   generated from the app's clips (`frontend/tools/helpClips.mjs`,
   [docs/dev/help.md](../docs/dev/help.md)), so the site still reads nothing
   under `frontend/`. A hand-written page and a document showing a clip both
   use that one URL.

   The homepage WebPs in `site/media/` have their own
   [rendering instructions](../tools/readme-media/README.md#website). The four
   animations and their stills fill an 8∶5 frame. The build adds a content
   hash to each demo URL so a new recording bypasses cached frames. Each preview links to its
   full-size image. For a demo, `site.js` uses the link's URL to animate the
   image in view. Leaving the viewport, hiding the tab or pressing **Stop demo**
   restores the still. With reduced motion, **Play demo** opts in. Without
   script, visitors can open the animation via the link. Each preview can also
   open in a dialog with a zoom control.
3. renders the Markdown documents listed in `DOCS` at the top of `build.mjs`:

   | Source | Page |
   |---|---|
   | `PRIVACY.md` | `/privacy/` |
   | `TERMS.md` | `/terms/` |
   | `DELETE_ACCOUNT.md` | `/delete-account/` (how to delete a Gamma Cloud account; the Play listing's Data safety form links it) |
   | `docs/user_guide/user_guide.md` | `/docs/` |
   | `docs/user_guide/help.md` | `/docs/help/` (the app's Help topics on one page, each with its clip, steps and a link to its user guide section; generated from `frontend/src/help/topics.js` by `npm run help-clips` in `frontend/`, so it is never edited by hand) |
   | `docs/design/README.md` and the other pages of `docs/design/` | `/docs/design/`, `/docs/design/<name>/` |

   Everything about a page comes from its Markdown: the title is the first
   heading, the description the first paragraph, heading ids follow GitHub's
   rules so an anchor written for the repository works on the site too. The
   sidebar lists the documentation's sections (the user guide, the design
   pages; Help is the user guide's second page), each with its pages, and the open page's headings; on a narrow screen `site/docnav.js`,
   which runs right after it in the page and is not deferred, folds it before
   the first paint. From 1280px the open page's headings move to an
   *On this page* column on the right, where `site.js` marks the section
   being read. A page has the trail Docs / its section above its title and
   the pages before and after it in its section below.

   The Markdown keeps GitHub's meaning, so a document reads the same in the
   repository. A `mermaid` fence, which GitHub draws itself, becomes an
   inline SVG at build time through
   [beautiful-mermaid](https://github.com/lukilabs/beautiful-mermaid) (a
   layout in plain JavaScript, no browser): the page runs no script for it
   and fetches nothing, its font import is dropped, its colours are `--dg-*`
   variables that `styles.css` sets from the site's tokens, so it follows
   light and dark, and its `accTitle`/`accDescr` label it. A diagram that
   does not render fails the build, and one wider than the column (720px),
   which would shrink until it reads badly, fails `--strict`. A `text`
   fence (a file tree, a layout drawn in characters) is a light box with no
   Copy button. GitHub's alerts (`> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`,
   `> [!WARNING]`, `> [!CAUTION]`) are callouts, and a two-column table
   whose every row starts with a link to a page of the site is shown as
   cards (the design pages' table of pages). The user guide's interactive demos
   (`docs/user_guide/demos/`, a page and its script each, since the site's
   CSP allows no inline script) are copied as they are under `/docs/demos/`,
   where the guide's links to them land. The design pages' pictures
   (`docs/design/assets/`) reach `/media/` like any picture a document shows.
   A document's pictures, Markdown or `<img>`, get `loading="lazy"
   decoding="async"`, since the user guide and Help show dozens of clips;
   they never get `data-clip`, which is `site.js`'s swap of a front-page
   still for its animation.
   The developer guide and the research
   notes are written for contributors and are not published: they stay on
   GitHub, where a link from the user guide to one of them lands. A relative
   link in a document becomes the page it points at when that document is
   rendered too, a copy under `/media/` when it is a picture, and otherwise a
   link to the file on GitHub, so a document can point at code. Each page
   ends with a link to its source file;

4. writes the two fixed files of the [extension directory](#extension-directory), `sitemap.xml` from every page in `dist/`, then checks that each
   internal link, picture and clip (`href`, `src`, `srcset`) lands on a
   page or a file and each anchor on an id in it.
   `node build.mjs --strict` (what CI runs) fails on a broken one; a plain
   build only warns.

The pages have no framework. They self-host Inter from the app's Latin
subset: `styles.css` declares `/media/inter.woff2` and `_headers` preloads
it, so no font comes from a third party. The pages make three kinds of outbound
request. On the front page `site.js` asks the GitHub API for the star count
and the releases that supply the version, standalone installers, Connector zip
and Android APK. When a request fails, the star count disappears and download
links keep their static destinations. On the pricing page it also
asks the account server which paid plans are on sale
(`https://account.gammapdf.com/api/plans`, [docs/dev/billing.md](../docs/dev/billing.md)
"The website") and turns the button of a plan not sold right now into a
disabled *Coming soon*; `_headers` lets that origin through `connect-src`.
The Windows card's badge is Microsoft's own image, from
`https://get.microsoft.com`, the one picture from outside the site: it is
lazy, so the browser fetches it as the section comes near, `_headers`
lets that origin through `img-src`, and `site.js` swaps a plain button in
when it cannot load. The two Apple badges are unmodified files from Apple.
There are no
cookies and no analytics, and `PRIVACY.md`'s "The website" section lists
these requests, so a new one is added there.

The main download button follows the visitor's card. Windows, macOS and
iPad use its store link. Apple lists both platforms under one ID, so keep
`?platform=mac` and `?platform=ipad` on all links, including the short links.
The standalone .exe and .dmg remain available to install extensions locally.
Linux and Android start at the matching card and switch to the corresponding
download once GitHub answers. The Android card always offers the APK.
When the latest stable release with an APK includes the public Google Play
link (`PLAY_URL` in [the release workflow](../.github/workflows/desktop.yml)),
the card also shows Google Play and the main button uses it. Keep the URL
in step with [the Android release guide](../android/STORE.md). Never use a
private testing link here.

The header's **Log in** link and the `/login`, `/account` and `/signup`
short links go to the Gamma Cloud account server at `account.gammapdf.com`
([docs/dev/cloud_accounts.md](../docs/dev/cloud_accounts.md)); the site
itself has no accounts. The header's **GitHub** link goes to the repository.
The hero's **Try the demo** button, the header's **Demo** link and the
`/demo` short link go to the public demo at
`demo.gammapdf.com`, a Gamma in demo mode where every visitor gets a
throwaway guest workspace ([docs/dev/guests.md](../docs/dev/guests.md)).

`_redirects` gives the short links (`/download/windows`,
`/connector` for the Chrome Web Store listing, `/ipad` for the iPad App Store
listing, `/android` for the Android card,
`/guide`, `/help` for the Help page, `/github`, …); its sources must be relative paths, so the
redirect from `www.` and plain `http://` to `https://gammapdf.com` is the
Worker script's job. It is one 301 hop, so search engines index only the
https apex. The pages themselves link to the targets, not to the short
links: the build's link check knows only the pages it built, so an
`href="/android"` fails `--strict`. `/download` is not a page: it goes to
the front page's `#download` section (`/#download`, a 302 that keeps the
fragment), because the account server's deployed pages link to it. The
section's cards link to the latest release and carry `data-asset`, which
`site.js` points at the file once a release has it.
`_headers` sets the security headers, a preload of the font on every page but
the guide's demos, which do not use it, and a one-day cache on `/media/*`.

## Run locally

```bash
cd sites
npm install
npm run dev        # build, then wrangler dev on http://localhost:8787
```

The extension directory has a local database here, filled once with what is
published. That takes Python 3.12 and the network, and stays empty without.

`wrangler dev` needs the `workerd` binary that npm's install scripts fetch;
if npm reports pending install scripts, run `npm approve-scripts` for
`workerd` and `esbuild` once. Without it, `npm run build` still works and any
static file server over `dist/` shows the site (serve `index.html` for a
directory URL, as the Worker's `auto-trailing-slash` handling does).

After building, run `node --test test/*.browser.mjs` with the frontend's
Playwright and Chromium installed. The tests serve the built files to an
intercepted test origin and check platform downloads, GitHub failure, Google
Play availability, demo playback and marketplace search without a network
connection.

## Extension directory

This site holds the one register of extensions, and every Gamma server asks
it which ones exist. The register is a database, and
[directory.js](src/directory.js) answers these addresses from it. A listing, a new version or a withdrawal is there at once, without a
deployment. Every value from a manifest is escaped.

| Path | Contents |
|---|---|
| `/extensions/` | Official and community listings, GitHub installation instructions and links for authors |
| `/extensions/<id>/` | Publisher, description, contributions, compatibility, source and releases for one extension. A withdrawn one keeps its page with the reason and leaves the list. |
| `/extensions/publish/` | What a package needs, and the form that opens a filled-in GitHub issue. A file of the build, as is `_shell.html`, the frame of the other pages |
| `/extensions/index.json` | The [directory](../docs/extensions/standard.md#the-directory) servers read: both parts, with the stars and the last push of each repository |
| `/extensions/official.json` | The official entries alone, for servers of before the community directory |

When the database cannot be read they answer 503, and a Gamma server goes on
with its own copy. Cloudflare applies `_headers` to files only, so the Worker
gives its pages the headers the frame came with.

### The database

It is a Cloudflare D1 database, `gammapdf-extensions`, bound to the Worker as
`DB`. [migrations/](migrations) has its tables: `extensions`, a row for
each package, and `releases`, a row for each version with its commit, its
manifest and a link to the issue or workflow run. Triggers refuse whatever would take
something out of the [directory](../docs/extensions/standard.md#the-directory).
A change of the tables is a new file there, which
[database.mjs](database.mjs) applies before the next deployment.

D1 counts the rows a query reads, 5 million a day on the free plan. So the
third table, `register`, has one row with a value that changes with every
change of the others. A request reads that row, and takes the rest from
Cloudflare's cache under this value. After a change, the first request in
each Cloudflare data center reads the whole register.

Nothing on the web can write to it. The
[extension-directory workflow](../docs/dev/github_actions.md#extension-directoryyml)
lists official updates automatically after checks. First listings, promotions
to official status and community updates require maintainer approval. Its
**Run workflow** form can also list or withdraw an extension by hand.
The rows come from
[tools/extension_directory.py](../tools/extension_directory.py), which reads
the published index, checks a package and prints SQL. A maintainer who is
logged in to Cloudflare can run it too, from `sites/`:

```bash
python ../tools/extension_directory.py add owner/repo --ref v1.0.0 --commit "<full reviewed SHA>" > /tmp/change.sql
npx wrangler d1 execute DB --remote --command "$(cat /tmp/change.sql)"
```

`--command` applies all statements or none.

The rows are in no file of this repository. Cloudflare can
[take the database back](https://developers.cloudflare.com/d1/reference/time-travel/)
to any minute of the last 7 days (30 on a paid plan). The daily run of the workflow also
keeps a full copy, `register.sql`, as an artifact for 90 days. When the
database itself is gone, the copy makes a new one, tables included:

```bash
gh run download <run-id> -n extension-register
npx wrangler d1 create gammapdf-extensions     # prints the new database_id
npx wrangler d1 execute DB --remote --file register.sql
```

Then add that `database_id` to `d1_databases` in [wrangler.jsonc](wrangler.jsonc)
and deploy. The Worker is still bound to the old database, and only an id in
the file replaces that binding. After the deployment the id can go again.
This is read from wrangler's code and was never needed so far.

### The pages

The header's **Extensions** link opens the marketplace on desktop and in
the phone menu. The directory and detail pages remain readable without
JavaScript. The official Daily arXiv listing reuses the homepage preview.
The preview belongs to the listing, so filtering or withdrawing it also
hides the preview. Other listings use a compact layout.

With JavaScript, search is available even for a single listing.
It filters the public catalog in the browser by name, id, description,
repository, publisher and contributions, and hides a section with no match. Queries stay on the device.
Ctrl+K or ⌘K focuses the field and selects the query.
**Clear search** and Escape restore the listings and keep focus in the
field. Use a text field with the searchbox role and a search keyboard.
The native search control caused WebKit to close the page when opening
a result with a query still in the field. Check a name, a publisher, a
feature and an empty result on both layouts, then open a filtered result.

**Open in your Gamma** accepts an HTTP or HTTPS server address and opens
`/?extension=<id>` at that origin. Only the browser sees the input. It
rejects embedded credentials, drops paths, queries and fragments, and
never stores the address. Test with a local server and confirm the linked
package stays disabled. The handoff needs an app with **Browse extensions**.
Gamma 0.5.2 can enable installed packages from **Settings → Extensions**.
Gamma 0.5.3 has the marketplace but cannot read the published index: it
sends Python's own User-Agent, which the site refuses with a 403.

The publishing form is not an HTML form, which the site's CSP refuses.
`site.js` checks the repository and the tag and opens
`github.com/tim4431/Gamma/issues/new` with them. Its parameters are the
field ids of [extension_submission.yml](../.github/ISSUE_TEMPLATE/extension_submission.yml),
and the app builds the same address. Without JavaScript the page links to
the empty form.

After a change here, run `npm test` and `node build.mjs --strict`.

## Deploy

Manually, from a machine that is logged in (`npx wrangler login` once) and has
Python 3.12:

```bash
cd sites
npm run deploy     # build, database.mjs --remote, wrangler deploy
```

From CI: `.github/workflows/site.yml` checks a PR that touches `sites/`, `docs/`, `desktop/ui/fonts/`, `docker-compose.yml.example`, `PRIVACY.md` or `TERMS.md` (a strict build, the key pages present, build directives
expanded, the extension directory's tests, a wrangler dry run), and checks + deploys on a push to `main`
touching them or on a manual dispatch from any branch — the `build-site`
skill (`gh workflow run site.yml --ref dev`), so the site ships without a
merge. Both ways run `database.mjs` first. It creates the extension database if
there is none, applies new migrations, and fills a new one with what is
published. When one of these fails, nothing is deployed. It never changes a
listing, so any branch can be deployed.
A documentation change on `main` therefore reaches the site by
itself. The app's `check.yml` and `docker.yml` skip site-only changes
([docs/dev/github_actions.md](../docs/dev/github_actions.md)). Deploying
needs two repository secrets:

| Secret | Value |
|---|---|
| `CLOUDFLARE_API_TOKEN` | an API token with the *Edit Cloudflare Workers* template (Workers Scripts: Edit, plus Zone → Workers Routes: Edit for the custom domains), with *Account → D1: Edit* added for the extension database. `extension-directory.yml` uses it too |
| `CLOUDFLARE_ACCOUNT_ID` | the account id from the Workers overview page |

### First-time setup of the domain

1. Add `gammapdf.com` as a zone on the Cloudflare account (change the
   registrar's nameservers to the ones Cloudflare assigns). The `routes` in
   `wrangler.jsonc` are Custom Domains, which Cloudflare can only create
   inside a zone it serves.
2. Deploy. Wrangler creates the Worker, uploads `dist/`, and attaches
   `gammapdf.com` and `www.gammapdf.com` as custom domains (DNS records and
   certificates are created automatically). The Worker script then sends
   `www` and plain http to `https://gammapdf.com`.
3. Until the zone exists, comment the `routes` block out; the deploy then
   lands on the `*.workers.dev` preview URL only.

## Editing the site

- The front page has three demos and a featured extension, then six tiles. The
  featured listing lives in the directory database. If it changes, update
  the hero link, story, screenshot and `DYNAMIC` in `build.mjs`. The
  README, the guide and the Store listing (`desktop/assets/store/listing.md`)
  keep the full list; when a feature changes, check the story or tile that
  names it.
- Its Gamma Cloud *Coming soon* label is static text
  ([docs/dev/billing.md](../docs/dev/billing.md) "The website").
- The download section's Server and assistant cards spell out their commands
  by hand: keep them in step with the README's install section and the user
  guide's "Connect an assistant". Only the compose block comes from the file
  itself, and the sentence beside it says its Watchtower service keeps Gamma
  upgraded.
- The front page's `id="selfhost"` and `id="download"` stay: the account
  server's pages link to the first and reach the second through `/download`,
  and the build's link check does not see those pages.
- The survey behind the page, and why it was cut in November 2026, are in
  [docs/research/website.md](../docs/research/website.md).
- The page must work without `site.js` (it does: every link has a static
  fallback, and at phone width the header shows its links, since nothing can
  open the menu) and in both color schemes (the screenshot and demos are shown
  as recorded, slightly dimmed in dark mode).
- Documentation pages are edited in `docs/`, never here. A document that
  should also be on the site is added to `DOCS` in `build.mjs`. A design
  page is listed instead in the table of pages of `docs/design/README.md`,
  whose order the sidebar follows; a page of `docs/design/` the table
  leaves out fails the build. Link between
  documents with relative paths to the `.md` files, as GitHub needs anyway.
- A new hand-written page: add a `.html` under `site/` with the two
  includes; the sitemap picks it up.
