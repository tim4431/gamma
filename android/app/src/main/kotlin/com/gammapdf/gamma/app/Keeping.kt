package com.gammapdf.gamma.app

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import com.gammapdf.gamma.json.Json
import com.gammapdf.gamma.shell.Origin

/**
 * What this device keeps of other servers: the clones and the Zotero links
 * its own server holds, as the bar's sync button, its panel and the
 * workspace rows' chips read them (docs/dev/android.md "Offline use:
 * clones"), ported from ipad/GammaIPad/App/Keeping.swift; the desktop's
 * lib/syncPanel.js for its one local server.
 *
 * [rows] are the last reading's (GET /api/mirrors' `mirrors`, GET
 * /api/zotero/links' `links`, as the server sent them: the bar words them,
 * desktop/ui/kept.js), read while this device's server runs: when it starts
 * running, every [IDLE_MS], every [BUSY_MS] while a round runs or a clone is queued, and when
 * asked ([readNow], [refresh]). Only a reading for a clone the person asked
 * for signs in (`signIn`, server/LocalApi.kt): the others find the rows of
 * whoever the page has signed in there, and none once no one is. Each reading has a number,
 * and only one newer than the last applied applies, so a slower reading
 * that began first never undoes what a later one said; a failed one drops
 * the rows, as the desktop leaves out a server that does not answer, and so
 * does the server stopping. The clones of the last reading ([clones], the
 * workspace rows' cross-links and the one-copy rule, the desktop's
 * registry.mirrors) and whether this device holds a mirror (a clone or a
 * publication) or a Zotero link not detached ([hosts]: its server then
 * starts at launch, as the desktop starts its hosts) are kept between
 * launches. [read] asks the server, signing in when told to, and throws
 * when it could not. Main-thread confined.
 */
class Keeping(
    private val prefs: Prefs,
    private val local: LocalHost,
    private val read: suspend (signIn: Boolean) -> Rows,
    private val scope: CoroutineScope,
    private val sleep: suspend (Long) -> Unit = { delay(it) },
) {
    /** One reading of this device's server. */
    data class Rows(val mirrors: List<Map<String, Any?>>, val zotero: List<Map<String, Any?>>) {
        /** The rows as the chrome's state carries them, `kept`. */
        val state: Map<String, Any?> get() = linkedMapOf("mirrors" to mirrors, "zotero" to zotero)

        companion object {
            val NONE = Rows(emptyList(), emptyList())
        }
    }

    /** A clone of a remote's whole workspace: [workspace] here, [remoteWs] there. */
    data class Clone(val workspace: String, val name: String, val remoteUrl: String, val remoteWs: String, val remoteName: String)

    var rows: Rows = Rows.NONE
        private set

    var clones: List<Clone> = load(prefs)
        private set

    /** This device holds a mirror, or a Zotero link that is not detached, as last read. */
    val hosts: Boolean get() = prefs.bool(HOSTS_KEY, false)

    var onChange: (() -> Unit)? = null

    private var loop: Job? = null
    private var waitingIdle = false
    private var started = 0L
    private var applied = 0L

    /** The local server's state changed: its rows are read while it runs, and dropped when it stops. */
    fun localChanged() {
        if (local.state is LocalState.Running) {
            if (loop?.isActive != true) poll(now = true)
            return
        }
        loop?.cancel()
        loop = null
        waitingIdle = false
        applied = ++started // a reading of the server before it stopped is no one's
        drop()
    }

    /** Replace a long wait after a clone was made or a panel reading found work. */
    private fun poll(now: Boolean) {
        loop?.cancel()
        waitingIdle = false
        loop = scope.launch {
            if (now) tick()
            while (isActive) {
                waitingIdle = !busy(rows)
                sleep(if (waitingIdle) IDLE_MS else BUSY_MS)
                waitingIdle = false
                tick()
            }
        }
    }

    /** A reading now, its rows applied when no newer reading was; throws when it failed. */
    suspend fun readNow(signIn: Boolean = false): Rows {
        val mine = ++started
        val got = try {
            read(signIn)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (mine > applied) {
                applied = mine
                drop()
            }
            throw e
        }
        if (mine > applied) {
            applied = mine
            take(got)
            if (waitingIdle && busy(got)) poll(now = false)
        }
        return got
    }

    /** A reading soon, whatever it finds (after a row's action). */
    fun refresh() {
        scope.launch { tick() }
    }

    /** A clone was made, or a clone or a link resumed: this device starts at launch from now on. */
    fun hosting(clone: Clone? = null) {
        prefs.putBool(HOSTS_KEY, true)
        if (clone == null) return
        applied = ++started // a reading begun before creation cannot erase the new clone
        if (clones.none { it.workspace == clone.workspace }) {
            clones = clones + clone
            save()
            changed()
        }
        if (loop != null) poll(now = true)
    }

    private suspend fun tick() {
        try {
            readNow()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            // left out of this reading, as on the desktop
        }
    }

    private fun take(got: Rows) {
        rows = got
        clones = clonesOf(got.mirrors)
        save()
        // a publication syncs only while its server runs, as a clone does
        prefs.putBool(HOSTS_KEY, got.mirrors.isNotEmpty() || got.zotero.any { !detached(it) })
        changed()
    }

    private fun drop() {
        if (rows == Rows.NONE) return
        rows = Rows.NONE
        changed()
    }

    private fun save() = prefs.putString(CLONES_KEY, Json.write(clones.map {
        linkedMapOf("workspace" to it.workspace, "name" to it.name, "remoteUrl" to it.remoteUrl, "remoteWs" to it.remoteWs,
                    "remoteName" to it.remoteName)
    }))

    private fun changed() {
        onChange?.invoke()
    }

    companion object {
        const val CLONES_KEY = "gamma.local.clones"
        const val HOSTS_KEY = "gamma.local.hosts"
        const val IDLE_MS = 15_000L
        const val BUSY_MS = 2_000L

        /** A mirror with a page filter (an empty one too) publishes pages to a share host: no clone (kept.js isPublication). */
        fun publication(row: Map<String, Any?>): Boolean = row["page_filter"] is List<*>

        fun detached(row: Map<String, Any?>): Boolean = row["detached"] == true || row["mode"] == "off"

        /** Poll through the wait for a clone's first progress report as well as a running round. */
        fun busy(rows: Rows): Boolean = rows.mirrors.any { row ->
            val status = row["status"] as? Map<*, *> ?: return@any false
            !publication(row) && !detached(row) &&
                (status["running"] == true || !(status["asked_at"] as? String).isNullOrEmpty())
        } || rows.zotero.any { (it["status"] as? Map<*, *>)?.get("running") == true }

        /** The whole-workspace clones among a server's mirrors, detached ones too: a workspace's copy all the same. */
        fun clonesOf(mirrors: List<Map<String, Any?>>): List<Clone> = mirrors.filter { !publication(it) }.mapNotNull {
            val workspace = it["workspace_id"] as? String ?: return@mapNotNull null
            val remoteUrl = it["remote_url"] as? String ?: return@mapNotNull null
            val remoteWs = it["remote_ws"] as? String ?: return@mapNotNull null
            Clone(workspace, it["name"] as? String ?: "", remoteUrl, remoteWs, it["remote_name"] as? String ?: "")
        }

        /** The clone this device holds of [remoteWs] at the server of [origin], if any. */
        fun cloneOf(clones: List<Clone>, origin: Origin?, remoteWs: String): Clone? =
            origin?.let { o -> clones.firstOrNull { it.remoteWs == remoteWs && Origin.of(it.remoteUrl) == o } }

        private fun load(prefs: Prefs): List<Clone> = (Json.parseOrNull(prefs.string(CLONES_KEY)) as? List<*>).orEmpty().mapNotNull {
            val entry = it as? Map<*, *> ?: return@mapNotNull null
            fun s(key: String) = entry[key] as? String
            Clone(s("workspace") ?: return@mapNotNull null, s("name").orEmpty(), s("remoteUrl") ?: return@mapNotNull null,
                  s("remoteWs") ?: return@mapNotNull null, s("remoteName").orEmpty())
        }

        /** The rows of [mirrors] and [links], as read: a list of objects each, none when it is not one. */
        @Suppress("UNCHECKED_CAST")
        fun rowsOf(mirrors: Any?, links: Any?): Rows = Rows(
            (mirrors as? List<*>).orEmpty().mapNotNull { it as? Map<String, Any?> },
            (links as? List<*>).orEmpty().mapNotNull { it as? Map<String, Any?> },
        )
    }
}
