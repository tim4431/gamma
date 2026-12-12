package com.gammapdf.gamma.shell

import java.io.IOException
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import com.gammapdf.gamma.app.TokenCalls

/**
 * A write token of a remote's workspace, made for a clone on this device and
 * taken back when no clone came of it (desktop/main.js keepOffline and
 * revokeToken; app/Clones.kt): asked by the shell itself, with the page's own
 * session there (the WebView's cookie for that origin), so it does not hang
 * on what the page shows meanwhile. It names the account the page showed
 * when the clone was asked for (X-Gamma-User: a switch of account since is
 * refused, 409), and follows no redirect. Main-thread confined; the
 * requests run on [io].
 */
class RemoteTokens(private val cookies: PageCookies, private val io: CoroutineContext = Dispatchers.IO) : TokenCalls {
    override suspend fun mint(origin: String, workspace: String, user: String, name: String): TokenCalls.Token {
        val body = mapOf("name" to name, "scope" to "write", "expires_in_days" to EXPIRES_IN_DAYS)
        val answer = send(origin, "POST", "/api/integrations/tokens", workspace, user, body)
        if (answer.status in 300..399) throw ServerRefused(answer.status, redirected(origin))
        if (!answer.ok) throw ServerRefused(answer.status, answer.problem)
        val json = answer.json
        val id = json["id"] as? String
        val token = json["token"] as? String
        if (id.isNullOrEmpty() || token.isNullOrEmpty()) throw ServerRefused(answer.status, "$origin answered with no token.")
        return TokenCalls.Token(id, token)
    }

    /** Whether the token went: not when the server could not be reached, refused, or says it had no such token of the account. */
    override suspend fun revoke(origin: String, workspace: String, user: String, id: String): Boolean = try {
        val answer = send(origin, "DELETE", "/api/integrations/tokens/${percentEncode(id)}", workspace, user, null)
        answer.ok && answer.json["revoked"] != false
    } catch (e: IOException) {
        false
    }

    private suspend fun send(origin: String, method: String, path: String, workspace: String, user: String,
                             body: Map<String, Any?>?): ShellApi.Answer {
        val headers = linkedMapOf("X-Gamma-Workspace" to workspace, "X-Gamma-User" to user)
        cookies.header(origin)?.takeIf { it.isNotEmpty() }?.let { headers["Cookie"] = it }
        return withContext(io) { ShellApi.send(origin + path, method, headers, body) }
    }

    companion object {
        /** As the desktop's offline copies' tokens. */
        const val EXPIRES_IN_DAYS = 365

        fun redirected(origin: String) = "$origin answered with a redirect: Gamma does not send its tokens on to another address."
    }
}
