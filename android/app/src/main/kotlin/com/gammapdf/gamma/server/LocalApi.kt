package com.gammapdf.gamma.server

import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import com.gammapdf.gamma.app.LocalCalls
import com.gammapdf.gamma.app.LocalHost
import com.gammapdf.gamma.app.LocalState
import com.gammapdf.gamma.shell.PageCookies
import com.gammapdf.gamma.shell.ServerRefused
import com.gammapdf.gamma.shell.ShellApi

/**
 * This device's own API, asked by the shell as the page's account there:
 * the WebView's cookie for this device's address. A call made for a clone
 * the person asked for (`signIn`) signs in with the seeded account when no
 * one is, as the page's silent sign-in does (Session.signIn; the desktop's
 * signIn in desktop/main.js); any other answers a 401 with a refusal, so a
 * reading never signs back in a person who signed out. So the clones
 * and Zotero links the bar's sync panel lists are the ones the page shows
 * there, and a clone the bar makes (app/Clones.kt) is that account's.
 * Main-thread confined; the requests run on [io].
 */
class LocalApi(
    private val local: LocalHost,
    private val cookies: PageCookies,
    private val io: CoroutineContext = Dispatchers.IO,
) : LocalCalls {
    override suspend fun get(path: String, signIn: Boolean): Map<String, Any?> = call("GET", path, null, signIn)

    override suspend fun post(path: String, body: Map<String, Any?>, signIn: Boolean): Map<String, Any?> =
        call("POST", path, body, signIn)

    private suspend fun call(method: String, path: String, body: Map<String, Any?>?, signIn: Boolean): Map<String, Any?> {
        val server = (local.state as? LocalState.Running)?.url ?: throw ServerRefused(0, NOT_RUNNING)
        var answer = send(server, method, path, body)
        if (answer.status == 401) {
            if (!signIn) throw ServerRefused(401, NOT_SIGNED_IN)
            val login = local.login ?: throw ServerRefused(401, NO_PASSWORD)
            cookies.signIn(server, login)
            answer = send(server, method, path, body)
        }
        if (!answer.ok) throw ServerRefused(answer.status, answer.problem)
        return answer.json
    }

    /** The cookie read here, on the main thread, where CookieManager is used; the request on [io]. */
    private suspend fun send(server: String, method: String, path: String, body: Map<String, Any?>?): ShellApi.Answer {
        val cookie = cookies.header(server)
        val headers = if (cookie.isNullOrEmpty()) emptyMap() else mapOf("Cookie" to cookie)
        return withContext(io) { ShellApi.send(server + path, method, headers, body) }
    }

    companion object {
        const val NOT_RUNNING = "This device's server is not running."
        const val NOT_SIGNED_IN = "No one is signed in to This device: open it and sign in, then try again."
        const val NO_PASSWORD = "This device keeps no password for its account, so Gamma cannot sign in there by itself: " +
            "open This device and sign in, then try again."
    }
}
