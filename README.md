<img alt="Gamma PDF — read papers, keep what you learn: a highlighted paper next to its outliner notes with a live-rendered equation" src="./docs/assets/branding/gamma-hero-light.svg" width="100%">

# Gamma PDF Annotator

**Organize papers and knowledge in one place.** Read and annotate PDFs, link notes in a Logseq-inspired outliner, and [write LaTeX together](#collaborate-on-latex-and-code) in your browser. Gamma is self-hosted and supports multiple users.

[![Release](https://img.shields.io/github/v/release/tim4431/Gamma?filter=v%2A&style=flat&label=release&color=2563eb)](https://github.com/tim4431/Gamma/releases/latest)
[![GitHub stars](https://img.shields.io/github/stars/tim4431/Gamma?style=flat&logo=github&color=eab308)](https://github.com/tim4431/Gamma/stargazers)
[![GitHub forks](https://img.shields.io/github/forks/tim4431/Gamma?style=flat&logo=github&color=8b5cf6)](https://github.com/tim4431/Gamma/forks)

<a href="https://apps.apple.com/us/app/gamma-pdf-reader/id6814705181?platform=mac"><img src="./docs/assets/badges/mac-app-store.svg" alt="Download Gamma on the Mac App Store" width="172"></a>
<a href="https://apps.microsoft.com/detail/9N8WGWR2J2MV"><img src="https://get.microsoft.com/images/en-us%20dark.svg" alt="Download Gamma from the Microsoft Store" width="161"></a>
<a href="https://apps.apple.com/us/app/gamma-pdf-reader/id6814705181?platform=ipad"><img src="./docs/assets/badges/app-store.svg" alt="Download Gamma on the App Store for iPad" width="132"></a>
<a href="https://github.com/tim4431/Gamma/releases/latest"><img src="./docs/assets/badges/android-apk.svg" alt="Download the Gamma Android app (APK) from GitHub Releases" width="161"></a>
<a href="https://chromewebstore.google.com/detail/gamma-connector/njpeklephhndnpakmlaancinpnabcomn"><img src="./docs/assets/badges/chrome-web-store.png" alt="Get the Gamma Connector browser extension from the Chrome Web Store" width="146"></a>

**[Install](#install)** · **[User guide](./docs/user_guide/user_guide.md)** · [Extensions](#in-app-extensions) · [Design](./docs/design/README.md) · [Try the demo](https://demo.gammapdf.com) · [Website](https://gammapdf.com) · [Releases](https://github.com/tim4431/Gamma/releases)

Every picture below is clickable and opens the matching part of the [user guide](./docs/user_guide/user_guide.md).

## Ask an AI about your papers

<a href="./docs/user_guide/user_guide.md#ai-chat"><img alt="Ctrl+drag panels c and d of a figure into the chat and ask what they show; the answer cites page 2 and a click jumps to the marked passage. Then click a highlighted sentence that cites refs 3–5 and ask to compare them: the assistant searches for the three papers, fetches them and answers in a table that cites the reference list" src="./docs/assets/demos/demo-native-agentic.webp" width="100%"></a>

- **Chat with the open paper** — ask about it, Ctrl+drag a figure or table into the question, paste pictures, dictate by voice, or attach the whole PDF so the model sees tables and plots. Answers cite pages; a click jumps the PDF to the passage. Use Anthropic or OpenAI models, or sign in with your ChatGPT subscription — no API key.
- **Mention a paper** — type `@` to attach a library page; its text stays in context for follow-ups.
- **Put the agent to work** — ask it to search your library or the web for papers, read and compare them, save the ones you want, rename pages, file and label them, many at once, or tidy up folders and labels. It asks before each change, many pages on one card (once, or for the whole chat; deleting a folder or a label asks every time), each tool step expands to show what it did, and it never deletes a page. What it changed is listed under its answer, and a note change, a rename, move or label change, or a deleted folder or label can be reverted from there — note changes one at a time or all at once.

<a href="./docs/user_guide/user_guide.md#the-library-agent"><img alt="Paste a lecture slide into the chat and ask for its equation under the block you are on: after the approval card, the formula lands rendered in the note" src="./docs/assets/demos/demo-agentic-notes.webp" width="100%"></a>

- **Write into your notes** — paste a slide or a screenshot into the chat and ask: the new block goes where your cursor is, math as KaTeX, once you approve the edit.

→ Guide: [AI chat](./docs/user_guide/user_guide.md#ai-chat) · [The library agent](./docs/user_guide/user_guide.md#the-library-agent)

## Work with an agent on your computer

<a href="./docs/user_guide/user_guide.md#comments-and-inbox"><img alt="LaTeX lecture notes in a synced folder, open in Gamma as tabs. A comment on the empty section of a .tex file is sent to Codex on this computer, and the section appears in the source. Then a passage of the compiled PDF is commented and sent too, and the rebuilt PDF shows the equation divided by the square root of d_k with a sentence why; a region of a figure is commented, and the figure turns masked as Codex rebuilds it. Its three answers arrive in the Inbox: the one on the .tex asks about a footnote, a reply in the thread has Codex add it to the source and resolve the thread" src="./docs/assets/demos/demo-agent-collab.webp" width="100%"></a>

- **Chat with Gemini on your Google AI plan** — [install Antigravity CLI](https://antigravity.google/download/), then open **Settings → AI → Local agents** in Gamma Desktop. Choose **Sign in with Google**, turn on **Antigravity** and select it in the chat header. [Setup and privacy](./docs/user_guide/user_guide.md#agents-on-your-computer)
- **Comment where you read** — sync a folder of your LaTeX project, notes or code with the desktop app. Select a passage, a line of source or a region of a figure and send a comment to Codex, Claude Code or Antigravity.
- **Read the answers in your Inbox** — each reply names the agent and computer it ran on. Open a reply to return to the passage and continue the same conversation.
- **Control what can run** — choose the folders agents can work in. Codex can rebuild in its sandbox without network access. Claude Code and Antigravity can edit files. To let them request permission to run a command, select **Ask first**.

→ Guide: [Comments and inbox](./docs/user_guide/user_guide.md#comments-and-inbox) · [Working in a synced folder](./docs/user_guide/user_guide.md#working-in-a-synced-folder)

## Read from any place

<a href="./docs/user_guide/user_guide.md#offline-copies"><img alt="One library on the lab server, open on a desktop, an iPad and a phone; a note typed from the iPad appears on every other device as the sync between them runs" src="./docs/assets/branding/gamma-anywhere-light.svg" width="100%"></a>

Your library lives on your server and opens from any browser: the office desktop, the iPad (with the Pencil), your phone. Reading position, open tabs and zoom follow your account from device to device.

- **Offline copy** — keep a full copy of a workspace on your laptop, iPad or Android device with the Gamma app (one click on the workspace's *clone* chip) or on any second Gamma. Read and write it on the train; it syncs itself when the connection returns — edits merge block by block, and the rare conflict is shown on its block with both versions rather than lost.
- **Install it** — get the [iPad app](https://apps.apple.com/us/app/gamma-pdf-reader/id6814705181?platform=ipad), [Android app](https://gammapdf.com/#android) or [desktop app](#downloads) for Windows, macOS and Linux. In a browser, use Safari’s *Add to Home Screen* or *Install Gamma* in Chrome or Edge.

→ Guide: [Offline copies](./docs/user_guide/user_guide.md#offline-copies) · [Install as an app](./docs/user_guide/user_guide.md#install-as-an-app)

## Highlight, annotate and draw

<a href="./docs/user_guide/user_guide.md#draw-and-type-on-the-page"><img alt="Import a Notability note: the review lists the new page, and the paper opens with the pencil marks made on the iPad and their ink cards in the notes; then Gamma's pen circles a phrase and draws an arrow to a margin note" src="./docs/assets/demos/demo-ink-import.webp" width="100%"></a>

Open a paper by pasting any link — arXiv, DOI, or a publisher page; Gamma finds the PDF and falls back to a legal open-access copy when the DOI is paywalled — or drag the file in. Then:

- **Highlight** — select text or drag a box around a figure, pick a color, add a note. Each highlight becomes a block in your notes. Highlights already saved in the file by Acrobat, Preview or SumatraPDF come in as blocks too.
- **Draw** — with a stylus or the mouse: circle a claim, sketch an arrow, highlight freely. Lasso strokes to move, resize, rotate or recolor them; erase whole strokes or part of one. Ink is a note block linked to its place on the page. Notes from Notability come in with their handwriting as live ink you can keep writing on.
- **Type on the page** — the Text tool puts a text box on a PDF page or a notebook sheet, like Acrobat's, with Markdown and math inside. Boxes are notes too, and export as real text boxes in the annotated PDF.
- **Follow citations** — rest the pointer on a citation, a figure or an equation number to preview it, click to go there; a global **← Back** unwinds jumps across documents, and a cited arXiv/DOI paper is one click from your library.
- **Translate** — redraw a page in your language in place, figures untouched, or translate just a selected sentence. Microsoft's free service works with no setup; a chat model, Google or Youdao are one setting away.

→ Guide: [Highlight and annotate](./docs/user_guide/user_guide.md#highlight-and-annotate) · [Draw and type on the page](./docs/user_guide/user_guide.md#draw-and-type-on-the-page) · [Follow links and translate](./docs/user_guide/user_guide.md#follow-links-and-translate)

## Take notes

<a href="./docs/user_guide/user_guide.md#notes"><img alt="Type markdown, a page link and a live LaTeX equation, then /note drops a sheet of paper into the notes and a pen sketches the result on it" src="./docs/assets/demos/demo-notes.webp" width="100%"></a>

Highlights and free notes are the same kind of block, so a paper's notes and a plain page are edited the same way:

- **Outliner** — Enter for a new block, Tab / Shift+Tab to nest, drag to reorder, one undo history for the whole page.
- **Live preview, Obsidian-style** — markdown, `$…$` / `$$…$$` math, code fences, callouts, tables, Mermaid diagrams and SVG figures render in place while the block you're on stays raw. Math gets bracket-pair coloring, `\command` autocomplete, and Tab hops between `{}` arguments.
- **Pictures, tables and diagrams** — paste a screenshot and drag its edge to size it; tables are edited cell by cell, never as raw markdown; double-click a diagram to edit its source.
- **Pages to write on** — type `/note` and a sheet of paper opens among your notes; write on it with a stylus or the mouse, or show a page's sheets large as a notebook.
- **Link and embed** — `[[page]]` mentions (`[[page|your words]]` to show your own text), `/page` for a new page linked where you type, `![[block]]` embeds that edit the source in place, backlinks, and a "/" menu for everything else.

→ Guide: [Notes](./docs/user_guide/user_guide.md#notes)

## Link and organize

<a href="./docs/user_guide/user_guide.md#library"><img alt="Gamma fills metadata when a paper is downloaded, organizes papers with folders and labels, searches titles, notes and PDF text, and follows references to other papers with Back returning to the previous reading position" src="./docs/assets/branding/gamma-library-light.svg" width="100%"></a>

- **Labels and folders** — a label is a word you'll search for; a folder is a label that nests, for a topic or a talk. One paper can sit in several folders without a copy ([which to use](#labels-or-folders)).
- **Metadata** fills itself on open (arXiv → DOI → AI) and is editable; one click copies BibTeX or a slide-ready citation with real italics.

<a href="./docs/user_guide/user_guide.md#search"><img alt="In an open paper Ctrl+F finds a word and steps through its matches in the page, then Ctrl+P finds the quantum computing label and opens its papers" src="./docs/assets/demos/demo-search.webp" width="100%"></a>

- **Find in a paper or source file** — press `Ctrl+F` and step through matches with Enter. In the code editor, search for a LaTeX command like `\section` or switch on regular expressions.
- **Jump anywhere** — `Ctrl+P` finds pages, folders and labels as you type, typos forgiven. Open a synced file by name or path, like `sections/methods.tex`. Press `Ctrl+Enter` to search the library or `Ctrl+Shift+P` to run a command by name.
- **Search everything** — `Ctrl+Shift+F` searches notes, highlights, PDFs and text files at once. Filter by label or folder, or click a match under **Files** to jump to that line in the editor. Even "3000" finds "3,000-qubit" across a line break.

### Labels or folders?

Neither one copies a paper, and a paper can have as many labels and folders as you like. The difference is how you'll come back to it.

**A label is a word you'll search for.** A paper on PDH locking gets the label `pdh`. A paper from Vladan's lab on PGC cooling gets `vladan` and `pgc`. Labels are flat, so keep them short: a technique, an author, a lab, a keyword. Click one, or type it after `Ctrl+P`, to list every paper that has it.

**A folder is a label that nests, for a topic or a talk.** If you're studying quantum computing, make a folder **Quantum computing** with **Neutral atom**, **Superconducting qubits** and **Ion trap** inside it. A paper filed in Neutral atom shows *Quantum computing / Neutral atom* next to its labels. If you're giving group meetings, make **gm1**, then **gm2**. A paper you present at both sits in both folders, and it is still one paper with one set of notes. You can also use a folder as a whole: share it, export its bibliography, or ask the AI about every paper in it.

A simple test: if you'd type it into search, make it a label. If you'd open it and work through it, make it a folder.

Coming from Zotero? A folder is a collection and a label is a tag. Importing or exporting a Zotero library keeps them that way.

→ Guide: [Library](./docs/user_guide/user_guide.md#library) · [Labels or folders](./docs/user_guide/user_guide.md#labels-or-folders) · [Search](./docs/user_guide/user_guide.md#search) · [Metadata and citations](./docs/user_guide/user_guide.md#metadata-and-citations)

## Share and work together

<a href="./docs/user_guide/user_guide.md#workspaces"><img alt="Personal workspaces next to a shared research library where an owner and an editor type into two blocks of the same page at the same time and a viewer reads along" src="./docs/assets/branding/gamma-workspaces-light.svg" width="100%"></a>

- **Workspaces** — keep separate personal libraries, or collaborate in a shared library created by a server administrator: owners manage members, editors change pages, viewers read.
- **Share a page or a folder** — send a link to an annotated paper, or to a whole folder of them; invite people with view or edit rights, or open it to anyone with the link.

<a href="./docs/user_guide/user_guide.md#workspaces"><img alt="Three people on one page of a shared workspace: Maya types a question and Sam adds to the takeaway, each caret labeled with its writer's name, while the owner pastes a figure from the paper and drags it larger" src="./docs/assets/demos/demo-collab.webp" width="100%"></a>

- **Edit notes together** — see each other's cursors and changes as you type. Edits to different blocks coexist, and edits to the same block merge.
- **Comments and an inbox** — comment on a note, a highlight or the whole page, @mention people, reply and resolve; viewers comment too. The bell gathers the mentions, replies, shares and invitations of every workspace and share you can open, and opens each one at its note with the thread showing.

→ Guide: [Share a page](./docs/user_guide/user_guide.md#share-a-page) · [Workspaces](./docs/user_guide/user_guide.md#workspaces) · [Comments and inbox](./docs/user_guide/user_guide.md#comments-and-inbox)

### Collaborate on LaTeX and code

Three coauthors, one `main.tex`. Maya corrects a measurement, Sam calculates the pendulum's period, and you finish the equation and review all three changes.

<a href="./docs/user_guide/user_guide.md#code-editor"><img alt="In main.tex, Maya replaces “about forty” with 40.2 seconds and Sam adds the period of 2.01 seconds. Alex types the result for gravity, 9.8 m/s², then clicks Accept all to keep the three named suggestions." src="./docs/assets/demos/demo-code-collab.webp" width="100%"></a>

- **Open a [GitHub repository](./docs/user_guide/user_guide.md#github-repositories)** — connect GitHub once, pick a repository in **Add → Add GitHub repository…**, edit together, review incoming changes and push selected files in one commit.
- **Write in the same file** — sync your project folder to a shared workspace and invite coauthors as editors. Open a `.tex` file, a `.bib` file or a script in the code editor with syntax highlighting and line numbers. Select a passage to comment on it.
- **Review each other's edits** — choose **Editing** to edit directly or **Reviewing** to show who changed what. Coauthors see your suggestions when you save. Review them inline or line by line, then accept or reject changes individually or for the whole file.
- **Resolve overlapping edits** — Gamma autosaves when you pause and combines independent edits. If changes overlap, saving pauses. Open **Compare** to choose which version to keep for each difference.

For browser editing on a server, turn on **Choose files… → Edits made online** on the computer that syncs the folder. Changes reach that computer at the next sync. Share links open the source read-only.

→ [Code editor](./docs/user_guide/user_guide.md#code-editor) · [Working in a synced folder](./docs/user_guide/user_guide.md#working-in-a-synced-folder) · [Compare versions and recover edits](./docs/user_guide/user_guide.md#compare-versions-and-recover-edits)

## In-app extensions

Extensions add tabs, commands and scheduled tasks to Gamma. The official **[Daily arXiv](https://gammapdf.com/extensions/daily-arxiv/)** extension opens a feed of new papers in a Gamma tab. The feed explains each recommendation and learns from what you like and save.

<a href="./docs/user_guide/user_guide.md#in-app-extensions"><img alt="Daily arXiv recommends a paper because it matches a followed author and the keyword optical tweezers. Its figure, AI summary and Add to library button appear together in the feed." src="./docs/assets/screenshots/daily-arxiv.webp" width="100%"></a>

1. Open **Extensions…** from your account menu and select **Daily arXiv**. On a self-hosted server or the standalone desktop app, an admin [installs it once](./docs/dev/extensions.md#install-from-the-marketplace). Each reader chooses **Enable and open**.
2. Pick a category like `quant-ph`, follow an author or a keyword like `optical tweezers`, then choose **Find papers**. Turn on **Daily Inbox reminder** to hear about new matches.
3. **Save** keeps a paper on your private reading list. **Add to library** brings the PDF into your current workspace for annotation.

→ [Browse official and community extensions](https://gammapdf.com/extensions/) · [Daily arXiv source](https://github.com/tim4431/gamma-daily-arxiv) · [Build an extension](./docs/extensions/README.md) · [Publish it](./docs/extensions/publishing.md)

## Connect your research

<a href="./docs/user_guide/user_guide.md#assistants"><img alt="Gamma in the middle of an assistant prompt that mentions @Gamma and a paper, the Obsidian, Notion and Zotero import and export arrows, and the Gamma Connector saving a paper with the publisher sign-in kept per journal" src="./docs/assets/branding/gamma-connections-light.svg" width="100%"></a>

- **Assistants** — connect [Codex, Claude Code or DeepSeek Harness](./plugins/gamma/) from **Settings → AI → Integrations**, or use the same URL with another MCP client. Choose which workspaces it can read, comment on or edit. Try asking *“@Gamma, in the Rydberg arrays paper, how is the blockade radius measured?”*

<a href="./docs/user_guide/user_guide.md#gamma-connector"><img alt="On a Physical Review Letters article page, the Gamma Connector's toolbar badge has found the paper; its popup shows the title and authors, files it under Quantum/Neutral atoms with a label, saves it, and the PDF opens in Gamma with its folder and label" src="./docs/assets/demos/demo-connector.webp" width="100%"></a>

- **Gamma Connector** — the browser extension ([Chrome Web Store](https://chromewebstore.google.com/detail/gamma-connector/njpeklephhndnpakmlaancinpnabcomn) · [source](./extension/)) saves the paper you're reading in one click — PDF, metadata, folder, labels — from the arXiv / DOI / publisher tab, and clips links or selections into your notes. Its cookie button saves your **publisher sign-in per journal**, so the server can fetch that journal's PDFs on its own from then on.
- **Import** — Zotero libraries, Logseq exports, Notability notes and GoodNotes notebooks with their annotations and handwriting; Obsidian vaults, Notion exports (Markdown or HTML) and Markdown folders as notes. **Export** — annotated PDF, Markdown, an Obsidian vault, a Logseq graph, a Zotero library, a Notability note, a GoodNotes notebook, a zip for Notion's importer, or a Gamma zip another Gamma can merge.

→ Guide: [Assistants](./docs/user_guide/user_guide.md#assistants) · [Gamma Connector](./docs/user_guide/user_guide.md#gamma-connector) · [Import and export](./docs/user_guide/user_guide.md#import-and-export) · [Backups and upgrades](./docs/user_guide/user_guide.md#backups-and-upgrades)

---

## Install

### Downloads

Get the Mac app from the [**Mac App Store**](https://apps.apple.com/us/app/gamma-pdf-reader/id6814705181?platform=mac), the Windows app from the [**Microsoft Store**](https://apps.microsoft.com/detail/9N8WGWR2J2MV), the iPad app from the [**App Store**](https://apps.apple.com/us/app/gamma-pdf-reader/id6814705181?platform=ipad), or download standalone installers and the Android APK from [**GitHub Releases**](https://github.com/tim4431/Gamma/releases/latest).

- **Desktop app** — a self-contained Gamma with local libraries on your disk, no Docker, Python or Node. It also opens any Gamma server you host (the NAS, a VPS) and keeps [offline copies](./docs/user_guide/user_guide.md#offline-copies) of its workspaces. Its own libraries answer only the computer it runs on until you [open one to your home network](./docs/user_guide/user_guide.md#from-your-computer-to-your-phone), for your phone or another computer. Details: [desktop/](./desktop/).
  - **macOS** (13 or later, Apple silicon) — the [**Mac App Store**](https://apps.apple.com/us/app/gamma-pdf-reader/id6814705181?platform=mac) keeps Gamma up to date. Use the standalone DMG from GitHub Releases to install local extensions. The two builds keep separate libraries. See the release notes for first-launch instructions.
  - **Windows** (10 or 11, x64) — get Gamma from the [**Microsoft Store**](https://apps.microsoft.com/detail/9N8WGWR2J2MV) or use the standalone installer from GitHub Releases for local extensions. Both update themselves.
  - **Debian/Ubuntu** — `sudo apt install ./Gamma-<version>-linux-amd64.deb` (`-linux-arm64.deb` on 64-bit ARM); it updates itself.
- **iPad app** — download Gamma from the [**App Store**](https://apps.apple.com/us/app/gamma-pdf-reader/id6814705181?platform=ipad) on iPadOS 17.5 or later. Annotate with Apple Pencil and keep a workspace on the iPad for offline use. [TestFlight beta](https://testflight.apple.com/join/nTmSHDx6) · [Build instructions](./ipad/)
- **Android app** — for Android 10 or later on 64-bit ARM phones and tablets. See [Android downloads](https://gammapdf.com/#android) for Google Play availability or get `Gamma-<version>-android-arm64.apk` from [**GitHub Releases**](https://github.com/tim4431/Gamma/releases/latest). Open the APK on the device and allow installation when prompted. Install a newer APK over the existing app to update. Work offline and write with an S Pen, USI or Wacom stylus. [Build instructions](./android/)
- **iPad, phone, any browser** — open your server and install it from the browser; see [Install as an app](./docs/user_guide/user_guide.md#install-as-an-app).
- **Gamma Connector** browser extension — from the [**Chrome Web Store**](https://chromewebstore.google.com/detail/gamma-connector/njpeklephhndnpakmlaancinpnabcomn) for Chrome, Edge and other Chromium browsers; it updates itself. Or take `gamma-connector-<version>.zip` from the [GitHub release](https://github.com/tim4431/Gamma/releases/latest), unzip it, then `chrome://extensions` → *Developer mode* → *Load unpacked*.
- **Server** — the Docker image below, built from `main` on every merge.

### Quickstart

```bash
docker run -d --name gamma -p 9001:9001 -v gamma-data:/data ghcr.io/tim4431/gamma:latest
```

Open <http://localhost:9001> and log in as `admin` — a fresh instance seeds the account itself and prints its password once to the log (`docker logs gamma`). No environment variables needed.

### Docker Compose (recommended)

Copy the template (the real file is gitignored, so local tweaks never land in commits) and start:

```bash
cp docker-compose.yml.example docker-compose.yml
docker compose up -d
```

Open <http://localhost:9001> and log in with the seeded `admin` password from `docker logs gamma` (printed once on first start). Accounts, notes and uploaded PDFs live under the container's `/data` volume and survive upgrades. Behind a reverse proxy, set `FORWARDED_ALLOW_IPS` to the proxy (the template shows how), or every visitor shares the proxy's rate limits.

Upgrades: the template runs [Watchtower](https://github.com/nicholas-fedor/watchtower) beside Gamma, which pulls each new image and restarts the container; Gamma then upgrades its data directory as it starts, and each workspace as it is first opened, after snapshotting the databases. Remove that service to update by hand (`docker compose pull && docker compose up -d`). A very old data directory may need one intermediate release first; if so, the server shows a page at its usual address saying exactly which image to run once, and nothing is changed until you do ([how upgrades work](./docs/dev/migrations.md)).

Backups: a workspace exports as one zip from Settings → Workspaces, and snapshots live in Settings → Backups. Administrators snapshot the whole instance from Settings → Server (restore those with the server stopped: `manage.py backups --restore`) and can keep off-site copies of the databases and uploaded files in an S3-compatible bucket (Settings → Backups → *Off-site copies*). See [Backups and upgrades](./docs/user_guide/user_guide.md#backups-and-upgrades) and the [backup internals](./docs/dev/workspaces.md#export-and-backups). If you bind-mount `/data` to a host folder, set `PUID`/`PGID` to your user's ids (`id -u` / `id -g`) so the files belong to you instead of root.

Users are managed in the app: sign in with an admin account → Settings → Users (create/delete accounts, reset passwords, grant or revoke the admin privilege — admin is a flag, not a special name). The CLI equivalent still works:

```bash
docker exec gamma python manage.py create-user alice her-password
docker exec gamma python manage.py set-admin alice on
docker exec gamma python manage.py list-users
```

For assistants (Codex, Claude Code) signing in to a remotely hosted Gamma, an administrator confirms the **Public server URL** once in Settings → Server; it applies immediately, without environment variables or a restart.

<details>
<summary><b>Run from source (development)</b></summary>

Requires Python 3.11+ and Node 22+.

**Backend**

```bash
cd backend
python -m venv venv && source venv/bin/activate   # Windows: venv\Scripts\activate
pip install -r requirements.txt
python manage.py create-user admin yourpassword
python manage.py set-admin admin on                 # admin privilege → GUI user management
python manage.py setup                              # seeds the guest account
uvicorn app:app --host 127.0.0.1 --port 9001
```

**Frontend**

```bash
cd frontend
npm install
npm run dev        # :5173, proxies /api → :9001
```

Frontend source is grouped by function (`editor/`, `pdf/`, `settings/`, and
others), with startup/session code in `app/` and reused code in `shared/`.
See the [frontend source map](./frontend/src/README.md) for file locations and
naming conventions, and the [developer guide](./docs/dev/README.md) for
architecture, shared rules, and topic documentation.

**Tests**

For local changes, run tests for the affected modules and their direct consumers;
see the [test selection policy](docs/dev/debugging.md#local-changes-test-the-affected-modules)
for targeted backend, frontend, and browser commands. The commands below run
full suites, which also run in PR CI.

```bash
cd backend
pip install -r requirements-dev.txt
python -m pytest tests -q
```

In-process API tests against a throwaway data dir — auth, the block tree, metadata/BibTeX, PDF-annotation import, full-text search, sync, and export.

Frontend checks, from `frontend/`: `npm run lint` for the Biome lint
([docs/dev/debugging.md](docs/dev/debugging.md#frontend-lint)), `npm test` for
module tests, `npm run build` for the production bundle, and `npm run e2e` for
the browser suite against an isolated backend (requires backend dependencies
and Playwright Chromium).

**Production without Docker** — build the frontend and let the backend serve it:

```bash
cd frontend && npm run build
cd ../backend
GAMMA_STATIC_DIR=../frontend/dist uvicorn app:app --host 127.0.0.1 --port 9001
```

Put a TLS-terminating reverse proxy (Caddy, nginx) in front of 9001 for a domain, at the root of a host name of its own (a subdomain such as `gamma.example.com`), not under a path. Send the full certificate chain (`fullchain.pem`): a certificate without its intermediate loads in a browser but fails Gamma servers syncing from Linux and the mobile apps. Keep the proxy's read timeout above 25 s, since a desktop app's computer holds a poll open that long. Gamma sends HSTS (one year, without `includeSubDomains`) only over https to a public name, never to an IP address or a `.lan` name, and leaves a proxy's own HSTS header alone. A self-signed certificate works in the desktop app, which trusts it by its fingerprint after you check it. To move a server from http:// to https://, change its address in the desktop launcher's server settings: the synced vaults, the computer and the offline copies move with it, and a same-host redirect from http to https is followed by such a move on its own ([HTTPS for a NAS](docs/dev/https.md)). The proxy must keep the `Host` header (nginx: `proxy_set_header Host $http_host;`), or making tokens and changing some server settings is refused as cross-origin. It must also pass WebSocket upgrades on `/api/ws/`: Caddy does by itself; nginx needs `proxy_http_version 1.1;`, `proxy_set_header Upgrade $http_upgrade;` and `proxy_set_header Connection "upgrade";` in that location; Synology's reverse proxy needs its WebSocket custom header (Custom Header → Create → WebSocket). Without them edits still save, and other people's edits arrive every couple of seconds, but nobody sees anyone's cursor, and the server log says so once an hour (Settings → Server). If you use HTTP/3, consider limiting Caddy to `protocols h1 h2` — a Chrome QUIC bug can make large PDFs crawl. A proxy's request-body limit (Cloudflare's 100 MB, nginx's `client_max_body_size`) does not cap your PDFs: a file past 32 MiB goes up in parts of that size, so the proxy only has to allow that much per request. Gamma itself caps no file's size, only an account's total storage when an admin sets a quota (Settings → Users). An upload a proxy does refuse says so in its error instead of looking like Gamma's refusal. Gamma's login throttle counts per client address, which it takes from the proxy's `X-Forwarded-For` only when the proxy's own address is in `FORWARDED_ALLOW_IPS` (below). Behind a proxy, set it to the proxy's address, or in Docker to the subnet of the compose network the proxy container shares with Gamma (pin that subnet in the compose file). Otherwise every visitor shares the proxy's rate-limit bucket. The build ships Brotli and gzip copies of its assets. The backend serves them itself, and a proxy that serves `dist` directly can too ([serving the build](docs/dev/debugging.md#serving-the-build)).

</details>

<details>
<summary><b>Environment variables</b></summary>

| Variable | Required | Default | Description |
|---|---|---|---|
| `GAMMA_DATA_DIR` | No | `data/` at the repo root (`/data` in Docker) | Where `users.db` and the per-workspace data live |
| `GAMMA_EXTENSIONS_DIR` | No | unset | A directory of [trusted server-installed extensions](./docs/dev/extensions.md#operator-folders). An empty value turns extensions off. |
| `GAMMA_EXTENSION_INSTALL` | No | unset | Overrides the admins' switch **Settings → Extensions → Allow installs**: `0` never lets them [install extensions](./docs/dev/extensions.md#install-from-the-marketplace), whose code runs with the server's access, and `1` always does |
| `GAMMA_STATIC_DIR` | No | unset (`/app/static` in Docker) | Built frontend to serve as SPA; unset = API only |
| `GAMMA_PORT` | No | `9001` | Listen port (Docker entrypoint only) |
| `FORWARDED_ALLOW_IPS` | Behind a reverse proxy | `127.0.0.1` (Docker too) | Addresses of reverse proxies whose `X-Forwarded-For` / `-Proto` headers are believed (uvicorn's setting; comma list, networks allowed, `*` for any — only when nothing but the proxy can reach the port). Rate limits key on the client address this yields: behind a proxy that is not listed, every visitor shares the proxy's |
| `GAMMA_ADMIN_USER` / `GAMMA_ADMIN_PASSWORD` | No | `admin` / random, printed to the log once | Overrides the account a **fresh** instance seeds itself at startup (only while no real accounts exist; never touched afterwards). Admins manage users from the GUI (Settings → Users) |
| `GAMMA_TRUSTSTORE` | No | on | `0` verifies outbound HTTPS with OpenSSL's certificate authorities instead of the system's trust store (an escape hatch; read at start) |

AI is configured in the app, not the environment: each user adds connections under Settings → Models → Connections (pick the API format — Anthropic Messages or OpenAI Chat Completions — then a key, plus optional label, base URL, and model list), or connects a ChatGPT Plus/Pro subscription with *Sign in with ChatGPT* — OAuth, no key at all. Keys are stored server-side per user and never sent back to the browser. The rest of a server's settings are in the app too: an admin sets the search services every account shares, whether the server looks papers up and reads the model catalog (Settings → Server → Online services), and the backup stores (Settings → Backups).

</details>

<details>
<summary><b>Docker image</b></summary>

Published to GitHub Container Registry on every push to `main` (`latest`) and on version tags (`v1.2.3` → `1.2.3`, `1.2`), for `linux/amd64` and `linux/arm64`:

```
ghcr.io/tim4431/gamma
```

Multi-stage build: a Node stage compiles the frontend, the final Python image runs FastAPI serving both the API and the SPA on port 9001. See [Dockerfile](./Dockerfile) and [.github/workflows/docker.yml](./.github/workflows/docker.yml).

</details>

## License

Gamma is licensed under the [GNU Affero General Public License v3.0 only](LICENSE)
(`AGPL-3.0-only`). Third-party components and assets retain their respective licenses.

## Friends

- [Perfect Pixel](https://github.com/theamusing/perfectPixel) — detects the real grid behind AI-generated pixel art and resamples it into clean, perfectly aligned pixels.
