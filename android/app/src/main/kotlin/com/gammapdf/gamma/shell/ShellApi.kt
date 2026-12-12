package com.gammapdf.gamma.shell

import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import android.webkit.CookieManager
import com.gammapdf.gamma.app.Credentials
import com.gammapdf.gamma.json.Json

/**
 * A JSON request the shell makes of a Gamma server by itself, with the
 * page's cookie for that address or none: This device's API
 * (server/LocalApi.kt) and a remote's tokens (RemoteTokens), for the clones
 * the bar makes (app/Clones.kt). No redirect is followed: a token or a
 * session goes only to the address it was asked of (docs/dev/https.md "No
 * redirects between Gamma servers"). Blocking: off the main thread.
 */
internal object ShellApi {
    const val CONNECT_TIMEOUT_MS = 10_000
    const val READ_TIMEOUT_MS = 30_000

    /** A server's answer: its status and its body as text. */
    class Answer(val status: Int, val text: String) {
        val ok: Boolean get() = status in 200..299

        /** The body as a JSON object, empty when it is none. */
        val json: Map<String, Any?> get() = Json.objectOrNull(text) ?: emptyMap()

        /** What a refusal says: the server's `detail`, else the status. */
        val problem: String get() = Fetch.problem(status, text)
    }

    /**
     * [method] [url] with [headers], and [body] as JSON when there is one.
     * Throws an IOException when the server could not be asked or did not
     * answer.
     */
    fun send(url: String, method: String, headers: Map<String, String> = emptyMap(), body: Map<String, Any?>? = null): Answer {
        val scheme = UrlParts.schemeOf(url)
        if (scheme != "http" && scheme != "https") throw IOException("Not a web address: $url")
        val connection = URL(url).openConnection() as HttpURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.connectTimeout = CONNECT_TIMEOUT_MS
            connection.readTimeout = READ_TIMEOUT_MS
            connection.useCaches = false
            connection.requestMethod = method
            connection.setRequestProperty("Accept", "application/json")
            connection.setRequestProperty("Cache-Control", "no-store")
            for ((name, value) in headers) connection.setRequestProperty(name, value)
            if (body != null) {
                val bytes = Json.write(body).toByteArray(Charsets.UTF_8)
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                connection.setFixedLengthStreamingMode(bytes.size)
                connection.outputStream.use { it.write(bytes) }
            }
            return Answer(connection.responseCode, Fetch.text(connection))
        } finally {
            connection.disconnect()
        }
    }
}

/**
 * A server answered with a refusal ([status], its `detail` as the message),
 * where an IOException alone is a request that may or may not have reached
 * it.
 */
class ServerRefused(val status: Int, message: String) : IOException(message)

/**
 * The page's WebView's cookies, which the shell's own requests go with, so
 * they act as the account the page shows there: what it would send to an
 * address, and the local server's silent sign-in (Session.signIn).
 * Main-thread confined; an interface for the JVM tests.
 */
interface PageCookies {
    /** The Cookie header the page's WebView sends to [url], null when it has none. */
    fun header(url: String): String?

    /** Signs the page in at [server] with [login] unless someone is signed in there; true when it signed in. */
    suspend fun signIn(server: String, login: Credentials): Boolean
}

/** The WebView's own (CookieManager), as the session read and the silent sign-in use them. */
object WebViewCookies : PageCookies {
    override fun header(url: String): String? = CookieManager.getInstance().getCookie(url)

    override suspend fun signIn(server: String, login: Credentials): Boolean = Session.signIn(server, login)
}
