package com.gammapdf.gamma.app

import com.gammapdf.gamma.shell.Origin
import com.gammapdf.gamma.shell.UrlParts

/**
 * What the chrome pages (desktop/ui/bar.html and launcher.html) read of the
 * shell, built as the desktop builds its barState and fullState
 * (desktop/main.js) and the iPad its own (ipad/GammaIPad/App/ShellState.swift),
 * with only what the app has: no `update` or `settings`, so the pages hide
 * the update pill and the Settings block. Two keys are the apps' own:
 * `barHideable`, which shows the bar's hide button, and `kept`, the rows
 * this device's own server keeps (Keeping: its clones and Zotero links, as
 * it answered them), which the bar words into the desktop's `keeping` for
 * its sync button, its panel and the clone chips (desktop/ui/kept.js). The
 * workspaces carry the desktop's cross-links (annotateWorkspace): `copy`
 * on a remote's workspace this device holds a clone of, `original` on a
 * clone here whose remote is listed. Pure, over plain values; every value
 * in it is one JSON carries. `current`, `busy` and `gamma` are JSON null
 * when unset; `lastOpened`, the local card's `url` and `sizeBytes`, and a
 * remote's `reachable` are left out.
 */
object ShellState {
    /** This device's data folder, as the launcher's card names it. */
    const val DATA_DIR = "App storage › Gamma › local"

    /** What the credentials show when this device keeps no password for the account. */
    const val NO_PASSWORD = "This device keeps no password for this account. A password the server made itself is in its log."

    /**
     * [session] is what the page's server answered `/api/session`
     * (shell/Session.kt), read only while [page], the shell's address, is on
     * the chosen server; [sizeBytes] is this device's data folder, which only
     * the launcher asks for; [barHideable] is whether the bar's hide button
     * would hide it now (!AppModel.barNeeded); [kept] the rows of this
     * device's server as read (Keeping.Rows.state), [clones] its clones,
     * and [cloning] the workspace being cloned onto it, by name.
     */
    fun make(
        version: String,
        theme: String,
        servers: SavedServers,
        reachable: Map<String, Boolean>,
        local: LocalState,
        slowStart: Boolean,
        login: Credentials?,
        session: Map<String, Any?>?,
        page: String?,
        barHideable: Boolean,
        sizeBytes: Long? = null,
        kept: Map<String, Any?>? = null,
        clones: List<Keeping.Clone> = emptyList(),
        cloning: String? = null,
    ): Map<String, Any?> {
        val localUrl = (local as? LocalState.Running)?.url
        val state = linkedMapOf<String, Any?>(
            "version" to version, "theme" to theme, "current" to null, "busy" to null, "gamma" to null,
            "barHideable" to barHideable,
        )

        val current = servers.current
        var shown: String? = null
        if (current != null) {
            state["current"] = mapOf("id" to current.id, "name" to servers.name(current),
                                     "type" to if (current == Server.Local) "local" else "remote")
            state["lastOpened"] = current.id
            shown = when (current) {
                Server.Local -> localUrl
                is Server.Remote -> current.url
            }
        }
        if (cloning != null) {
            state["busy"] = "Cloning $cloning…"
        } else if (current == Server.Local && local == LocalState.Starting) {
            val name = servers.name(Server.Local)
            state["busy"] = if (slowStart) {
                "Still starting $name… the first start after an install or an update can take a few minutes"
            } else {
                "Starting $name…"
            }
        }
        // The workspaces of the server the page is on, as it sent them, and
        // the one the page shows (its ?ws=), else the account's default.
        val user = session?.get("user")
        val origin = Origin.of(shown)
        if (session != null && user != null && page != null && origin != null && Origin.of(page) == origin) {
            val list = session["workspaces"] as? List<*>
            state["gamma"] = mapOf(
                "user" to user,
                "guest" to (session["is_guest"] == true),
                "list" to (list?.map { crossLinked(it, current, servers, clones, localUrl != null) } ?: session["workspaces"] ?: emptyList<Any?>()),
                "current" to (UrlParts.parse(page)?.queryValue("ws") ?: session["default_workspace"]),
            )
        }
        if (kept != null) state["kept"] = kept

        val thisDevice = linkedMapOf<String, Any?>(
            "id" to Server.Local.id, "name" to servers.name(Server.Local), "type" to "local",
            "running" to (localUrl != null), "dataDir" to DATA_DIR,
            "adminUser" to (login?.username ?: Credentials.ACCOUNT),
            "adminPassword" to (login?.password ?: NO_PASSWORD),
        )
        if (localUrl != null) thisDevice["url"] = localUrl
        if (sizeBytes != null) thisDevice["sizeBytes"] = sizeBytes
        val others = servers.remotes.map { url ->
            val remote = Server.Remote(url)
            linkedMapOf<String, Any?>("id" to remote.id, "name" to servers.name(remote), "type" to "remote", "url" to url)
                .also { entry -> reachable[url]?.let { entry["reachable"] = it } }
        }
        state["servers"] = listOf(thisDevice) + others
        return state
    }

    /**
     * A workspace of the page's server with its cross-link, as the desktop's
     * annotateWorkspace makes it: on a remote, the clone this device holds of
     * it (`copy`); on this device, the remote workspace a clone follows
     * (`original`), when that server is listed.
     */
    private fun crossLinked(workspace: Any?, current: Server?, servers: SavedServers, clones: List<Keeping.Clone>,
                            localRunning: Boolean): Any? {
        @Suppress("UNCHECKED_CAST")
        val w = workspace as? Map<String, Any?> ?: return workspace
        val id = w["id"] as? String ?: return w
        return when (current) {
            is Server.Remote -> Keeping.cloneOf(clones, Origin.of(current.url), id)?.let {
                w + ("copy" to linkedMapOf("server" to Server.Local.id, "serverName" to servers.name(Server.Local),
                                          "workspace" to it.workspace, "running" to localRunning))
            } ?: w
            Server.Local -> clones.firstOrNull { it.workspace == id }?.let { clone ->
                val origin = Origin.of(clone.remoteUrl)
                origin?.let { o -> servers.remotes.firstOrNull { Origin.of(it) == o } }?.let { url ->
                    val remote = Server.Remote(url)
                    w + ("original" to linkedMapOf("server" to remote.id, "serverName" to servers.name(remote),
                                                  "workspace" to clone.remoteWs, "name" to clone.remoteName))
                }
            } ?: w
            null -> w
        }
    }
}
