# Daily arXiv for Gamma

Follow research from a button in Gamma. Read a short list of papers, see
which author or phrase matched, expand an abstract and add a paper to the
current library. A daily check can leave one private Inbox entry even when
all your browser tabs are closed. No Slack account, API key or build step
is required.

## Install

Gamma servers with extension API 2 can already include Daily arXiv. Look in
**Settings → Extensions** first. Enable it and press **Daily arXiv** in
the top bar. In the compact layout open **More → Daily arXiv**. This opens
a workspace tab. You can switch back to the list after importing a paper,
or split it beside an open document.

Use version 0.2 with Gamma extension API 2. For a server still using API 1,
pin this repository to commit `0c95daa` until you upgrade the server.

Version 0.2.1 keeps the existing data format. When another browser changes
your preferences, **Reload preferences** replaces your draft with the saved
settings. Copy any unsaved edits you want to keep before reloading. For a
rollback to 0.2.0, stop Gamma, restore that revision, restart the server
and reload the browser. Do not clear the account's data.

To install from GitHub, clone this repository into a dedicated directory
on the Gamma server. Review the code before starting the server.

```sh
export GAMMA_EXTENSIONS_DIR="$HOME/gamma-extensions"
mkdir -p "$GAMMA_EXTENSIONS_DIR"
git clone https://github.com/tim4431/gamma-daily-arxiv.git "$GAMMA_EXTENSIONS_DIR/daily-arxiv"
```

An unpacked copy of this directory works too. Set that environment variable
on the **Gamma server process** and restart it. It replaces the default
package directory, so include any other packages you want to keep. The
server reads the manifest and code once at startup. Reload Gamma after an
update. A read-only mount works.

Installed packages run as trusted code in the Gamma server and browser.
The checkout contains no credentials or reader data. Preferences and
recent editions belong to each reader’s account in the server’s
`users.db`. Updating or replacing the folder preserves them. To remove them,
disable the extension in Settings and choose **Clear data**. Papers saved
to a library remain there.

## Find papers

1. Choose up to ten case-sensitive arXiv categories. Start with the four
   physics categories or try `cs.LG, cs.AI`.
2. Enter authors, keywords and any phrases to mute. Separate entries with
   commas. For example, `optical tweezers, Rydberg atoms` finds either
   phrase in a title or abstract. A followed author qualifies a paper
   independently of the keywords. Muted phrases always win. Leave both
   positive lists empty for recent announcements across those categories.
3. Choose **Find papers**. Use the date picker for older lists. **Add to
   library** opens the normal Gamma import in the current workspace. Choose
   a private workspace first if you want to keep the paper private.
4. Under **Preferences** switch on **Daily Inbox reminder** and choose a
   local time and IANA zone such as `America/Los_Angeles`. Use an
   always-running server for unattended checks. Empty runs stay quiet.
   **Refresh** is manual and sends no reminder.

## How selection works

Daily arXiv reads the [arXiv Atom news feed](https://info.arxiv.org/help/rss.html)
for the selected categories. The request contains no watchlist names or
keywords. The extension considers new announcements and cross-listings,
skips revisions, merges duplicate base IDs and omits papers shown on earlier
dates in the retained history. A title match outranks a match only in the
abstract. Followed authors come first. Within a tie, newer arXiv IDs come
first. Up to 25 results are shown with their reasons. This is an interest
filter, with no model or citation-based quality assessment.

A refresh replaces that date’s list. The extension keeps 30 successful daily
editions, including empty ones. A failed request keeps the previous list.
Public responses can be reused for 15 minutes. The feed holds the current
announcement batch, so an offline server can miss announcements. A name
with initials can match several people. Enter a full name to narrow it.

## Develop

```sh
python -m unittest -v
```

Tests use synthetic feeds and the standard library. The manifest is
`gamma.json`. The `refresh` action in `server.py` handles selection,
history, deduplication and delivery. The component in `ui.js` uses the
host’s React and `ui.css` scopes styles to that view. Keep the id
`daily-arxiv` stable on updates.

The workflow was inspired by
[dailyarxiv_bot](https://github.com/AVKGitHub1/dailyarxiv_bot).
This implementation was written independently. Data is supplied by arXiv.
This extension is not affiliated with or endorsed by arXiv.
