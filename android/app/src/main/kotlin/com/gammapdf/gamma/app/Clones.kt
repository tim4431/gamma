package com.gammapdf.gamma.app

import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import com.gammapdf.gamma.shell.Origin
import com.gammapdf.gamma.shell.Refusal
import com.gammapdf.gamma.shell.ServerRefused
import com.gammapdf.gamma.shell.percentEncode

/**
 * This device's own API as the page's account there (server/LocalApi.kt).
 * A refusal the server answered throws ServerRefused; an IOException alone
 * is a request that may or may not have reached it. [signIn]: a 401 signs
 * in with the seeded account and asks again (a clone the person asked
 * for), else it is a refusal.
 */
interface LocalCalls {
    suspend fun get(path: String, signIn: Boolean = false): Map<String, Any?>

    suspend fun post(path: String, body: Map<String, Any?> = emptyMap(), signIn: Boolean = false): Map<String, Any?>
}

/** A remote's write tokens, with the page's own session there (shell/RemoteTokens.kt). */
interface TokenCalls {
    class Token(val id: String, val token: String)

    suspend fun mint(origin: String, workspace: String, user: String, name: String): Token

    /** Whether it went (false: not reached, refused, or the account had no such token). */
    suspend fun revoke(origin: String, workspace: String, user: String, id: String): Boolean
}

/**
 * What the bar does with this device's clones and Zotero links
 * (docs/dev/android.md "Offline use: clones"), as desktop/main.js does with
 * its local servers' (keepOffline, openCopy, openOriginal) and
 * lib/syncPanel.js keepingAction does with a row; ported from
 * ipad/GammaIPad/App/Clones.swift.
 *
 * A clone ([keepOffline]): one at a time; the workspace's own copy opens
 * instead when this device holds one, detached too, as last read and again
 * once its server answers, before any token is made. Otherwise this
 * device's server is started, waited for and asked whether a token may go to
 * that address at all ([mayMint]), a write token is minted on the
 * remote with the page's session there, as the account the page showed
 * ([TokenCalls]), and the clone is made here as the page's account here,
 * signed in with the seeded account when no one is ([LocalCalls]: only the
 * clone's own calls sign in); the window then moves to it. A refusal of the clone takes
 * the token back (no clone holds it), and a clone of that workspace made
 * meanwhile opens instead; a request that got no answer keeps it while the
 * clone is there, or while nothing says either way. Each runs in [scope], the process's, so an
 * activity going away does not cut one short. Main-thread confined.
 */
class Clones(
    private val model: AppModel,
    private val keeping: Keeping,
    private val api: LocalCalls,
    private val tokens: TokenCalls,
    private val scope: CoroutineScope,
    /** The name the remote lists the token under, in its Settings → Integrations. */
    private val tokenName: String,
    private val sleep: suspend (Long) -> Unit = { delay(it) },
) {
    /** The rows with an action under way: one at a time each, so a second Resume never follows the first. */
    private val acting = HashSet<String>()

    /** The chrome's `keeping`: a reading now while this device's server runs, else the rows as they are. */
    suspend fun keeping(): Map<String, Any?> {
        if (model.local.state is LocalState.Running) {
            try {
                keeping.readNow()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // the rows say what is known
            }
        }
        return keeping.rows.state
    }

    /**
     * The bar's *clone* on workspace [ws] of the remote shown, whose page is
     * at [page] and whose server answered /api/session with [session].
     */
    suspend fun keepOffline(ws: String, session: Map<String, Any?>?, page: String?) {
        val remote = model.current as? Server.Remote ?: throw Refusal(OPEN_A_REMOTE)
        val origin = Origin.of(remote.url) ?: throw Refusal(OPEN_A_REMOTE)
        val user = session?.get("user") as? String
        if (user.isNullOrEmpty() || Origin.of(page) != origin) throw Refusal("Sign in to ${model.saved.name(remote)} first.")
        val entry = (session["workspaces"] as? List<*>).orEmpty().mapNotNull { it as? Map<*, *> }.firstOrNull { it["id"] == ws }
            ?: throw Refusal(UNKNOWN_WORKSPACE)
        val name = (entry["name"] as? String)?.takeIf { it.isNotBlank() } ?: "This workspace"
        when {
            session["is_guest"] == true -> throw Refusal(GUEST)
            entry["role"] == "viewer" -> throw Refusal("You can only view $name, so it cannot be cloned.")
            !(entry["mirror_of"] as? String).isNullOrEmpty() -> throw Refusal("$name is a clone itself.")
        }
        Keeping.cloneOf(keeping.clones, origin, ws)?.let { return open(it.workspace) }
        model.cloning?.let { throw Refusal("Gamma is cloning $it: one clone at a time.") }
        model.cloning = name
        // the clone's own: the call that asked for it may go with its activity
        scope.async {
            try {
                make(origin, ws, name, user)
            } finally {
                model.cloning = null
            }
        }.await()
    }

    /** The bar's *open clone*: this device's clone of [ws], a workspace of the remote shown. */
    fun openCopy(ws: String) {
        val remote = model.current as? Server.Remote ?: throw Refusal(OPEN_A_REMOTE)
        val clone = Keeping.cloneOf(keeping.clones, Origin.of(remote.url), ws) ?: throw Refusal("This workspace has no clone on this device.")
        open(clone.workspace)
    }

    /** The bar's *origin*: the remote workspace clone [ws] of this device follows, on that server. */
    fun openOriginal(ws: String) {
        if (model.current != Server.Local) throw Refusal("Open the clone first.")
        val clone = keeping.clones.firstOrNull { it.workspace == ws } ?: throw Refusal("This workspace is not a clone.")
        val origin = Origin.of(clone.remoteUrl)
        val listed = model.saved.remoteAt(origin) ?: throw Refusal("${origin?.string ?: clone.remoteUrl} is not one of your servers.")
        model.open(Server.Remote(listed), clone.remoteWs)
    }

    /**
     * A row of the sync panel ([kind] clone or zotero, its workspace [id] on
     * [server], this device's): `open`, `pause` (detach), `resume` (relink),
     * `sync`, and `open-server`, a failed row's fix, which opens the server
     * it syncs with. A second action on a row under way is dropped.
     */
    suspend fun act(kind: String, server: String, id: String, action: String) {
        if (server != Server.Local.id || (kind != "clone" && kind != "zotero")) throw Refusal("That is not kept on this device.")
        val rows = if (kind == "clone") keeping.rows.mirrors.filter { !Keeping.publication(it) } else keeping.rows.zotero
        val row = rows.firstOrNull { it["workspace_id"] == id } ?: throw Refusal("That no longer syncs with this device.")
        val key = "$kind:$id"
        if (!acting.add(key)) return
        scope.async {
            try {
                run(kind, id, action, row)
            } finally {
                acting.remove(key)
            }
        }.await()
    }

    private suspend fun run(kind: String, id: String, action: String, row: Map<String, Any?>) {
        val base = (if (kind == "clone") "/api/mirrors/" else "/api/zotero/links/") + percentEncode(id)
        when (action) {
            "open" -> open(id)
            "pause" -> api.post("$base/detach")
            "resume" -> {
                api.post("$base/relink")
                keeping.hosting()
            }
            "sync" -> api.post("$base/sync")
            "open-server" -> {
                val origin = Origin.of(row["remote_url"] as? String)
                val listed = model.saved.remoteAt(origin) ?: throw Refusal("${origin?.string ?: "Its server"} is not one of your servers.")
                model.open(Server.Remote(listed))
            }
            else -> throw Refusal("Gamma for Android cannot $action a ${if (kind == "clone") "clone" else "Zotero link"} here.")
        }
        keeping.refresh()
    }

    private suspend fun make(origin: Origin, ws: String, name: String, user: String) {
        running()
        held(origin, ws)?.let { return open(it.workspace) }
        mayMint(origin)
        val token = tokens.mint(origin.string, ws, user, tokenName)
        val clone = try {
            val made = api.post("/api/mirrors", linkedMapOf("remote_url" to origin.string, "token" to token.token, "name" to "$name (clone)"),
                                signIn = true)
            Keeping.clonesOf(listOf(made)).firstOrNull() ?: throw IOException("This device's server answered with no clone")
        } catch (e: IOException) {
            // An unanswered POST can still be running when we read the list.
            // The local API's 502 is a refusal during the remote check.
            val refused = e is ServerRefused && (e.status == 0 || e.status in 400..499 || e.status == 502)
            val there = try {
                held(origin, ws)
            } catch (unread: IOException) {
                null
            }
            val revoked = refused && tokens.revoke(origin.string, ws, user, token.id)
            if (there != null) return open(there.workspace)
            if (refused) throw Refusal(said(e.message, revoked, origin))
            throw uncertain(e.message, origin)
        }
        keeping.hosting(clone)
        open(clone.workspace)
    }

    /**
     * This device's server asked about [origin] before a token is minted
     * there (desktop/lib/addresses.js beforeMint): over http:// to a host on
     * the internet it refuses the clone, and the token would have crossed the
     * internet in clear by then.
     */
    private suspend fun mayMint(origin: Origin) {
        val said = api.post("/api/remote-servers/check", mapOf("url" to origin.string), signIn = true)["refused"] as? String
        if (!said.isNullOrEmpty()) throw Refusal(said)
    }

    /** The clone this device's server holds of [ws] at [origin] now, detached ones too, signed in as for the clone. */
    private suspend fun held(origin: Origin, ws: String): Keeping.Clone? =
        Keeping.cloneOf(Keeping.clonesOf(keeping.readNow(signIn = true).mirrors), origin, ws)

    /** This device's server started, and answering. */
    private suspend fun running() {
        val local = model.local
        when (local.state) {
            LocalState.Stopped -> local.start()
            is LocalState.Failed -> local.restart()
            else -> {}
        }
        while (true) {
            when (val state = local.state) {
                is LocalState.Running -> return
                is LocalState.Failed -> throw Refusal("This device's server did not start: ${state.message}")
                else -> sleep(WAIT_MS)
            }
        }
    }

    private fun open(workspace: String) = model.open(Server.Local, workspace)

    /** Why no clone came, and of the token minted for it when it could not be taken back. */
    private fun said(why: String?, revoked: Boolean, origin: Origin): String =
        (why?.takeIf { it.isNotBlank() } ?: "No clone was made.") + if (revoked) "" else " ${leftWith(origin)}"

    private fun uncertain(why: String?, origin: Origin) =
        Refusal("${why ?: "This device's server did not answer"}. Gamma cannot tell whether the clone was made. " +
            "Check This device before removing “$tokenName” in Settings → Integrations on ${origin.host}.")

    private fun leftWith(origin: Origin) =
        "A token made for it may be left on ${origin.host}: remove “$tokenName” in its Settings → Integrations."

    companion object {
        /** How often a clone waiting for this device's server looks again. */
        const val WAIT_MS = 250L

        const val OPEN_A_REMOTE = "Open the server the workspace is on first."
        const val UNKNOWN_WORKSPACE = "That workspace is not one of this server's for you."
        const val GUEST = "A guest account cannot clone a workspace."
    }
}
