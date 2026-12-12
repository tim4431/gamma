package com.gammapdf.gamma.shell

import kotlinx.coroutines.test.runTest
import com.gammapdf.gamma.app.Credentials
import com.gammapdf.gamma.app.FakeLocal
import com.gammapdf.gamma.app.LocalState
import com.gammapdf.gamma.json.Json
import com.gammapdf.gamma.server.LocalApi
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** The page's cookies as a test has them: what it sends, and the sign-ins asked for. */
private class TestCookies(var value: String?, private val signedIn: String? = null) : PageCookies {
    val signIns = mutableListOf<String>()

    override fun header(url: String): String? = value

    override suspend fun signIn(server: String, login: Credentials): Boolean {
        signIns += "${login.username} at $server"
        value = signedIn
        return signedIn != null
    }
}

/**
 * The shell's own requests for a clone (shell/RemoteTokens.kt,
 * server/LocalApi.kt) against a fake server on a loopback port: the
 * remote's token with the page's session and account, no redirect
 * followed; this device's API as the page's account there, signed in with
 * the seeded account only for a clone and only when no one is.
 */
class RemoteTokensTest {
    private suspend fun refusal(run: suspend () -> Unit): ServerRefused {
        try {
            run()
        } catch (e: ServerRefused) {
            return e
        }
        fail("not refused")
        error("unreachable")
    }

    @Test
    fun aTokenIsMintedWithThePagesSessionAsTheAccountItShowed() = runTest {
        FakeHttp { FakeHttp.Response(201, body = """{"id":"t1","token":"gamma_abc","name":"x"}""") }.use { http ->
            val token = RemoteTokens(TestCookies("session=s1")).mint(http.origin, "w1", "alice", "Gamma for Android offline copy")
            assertEquals(listOf("t1", "gamma_abc"), listOf(token.id, token.token))
            val asked = http.requests.single()
            assertEquals("POST", asked.method)
            assertEquals("/api/integrations/tokens", asked.target)
            assertEquals("session=s1", asked.header("Cookie"))
            assertEquals("w1", asked.header("X-Gamma-Workspace"))
            assertEquals("a switch of account meanwhile is refused", "alice", asked.header("X-Gamma-User"))
            assertEquals(mapOf("name" to "Gamma for Android offline copy", "scope" to "write", "expires_in_days" to 365),
                         Json.objectOrNull(asked.body))
        }
    }

    @Test
    fun aRedirectOrARefusalMintsNothing() = runTest {
        FakeHttp { FakeHttp.Response(302, listOf("Location" to "https://elsewhere.example/api/integrations/tokens")) }.use { http ->
            val e = refusal { RemoteTokens(TestCookies("session=s1")).mint(http.origin, "w1", "alice", "n") }
            assertEquals(RemoteTokens.redirected(http.origin), e.message)
            assertEquals("not followed", 1, http.requests.size)
        }
        FakeHttp { FakeHttp.Response(403, body = """{"detail":"You can only view this workspace, so a write token cannot be made for it."}""") }.use { http ->
            val e = refusal { RemoteTokens(TestCookies(null)).mint(http.origin, "w1", "alice", "n") }
            assertEquals(403, e.status)
            assertEquals("You can only view this workspace, so a write token cannot be made for it.", e.message)
        }
    }

    @Test
    fun aRevokeSaysWhetherTheTokenWent() = runTest {
        var answer = """{"ok":true,"revoked":true}"""
        FakeHttp { FakeHttp.Response(200, body = answer) }.use { http ->
            val tokens = RemoteTokens(TestCookies("session=s1"))
            assertTrue(tokens.revoke(http.origin, "w1", "alice", "t1"))
            assertEquals("DELETE /api/integrations/tokens/t1", http.requests.last().let { "${it.method} ${it.target}" })
            assertEquals("w1", http.requests.last().header("X-Gamma-Workspace"))
            answer = """{"ok":true,"revoked":false}"""
            assertFalse("no such token of the account", tokens.revoke(http.origin, "w1", "alice", "t1"))
        }
        val gone = FakeHttp { FakeHttp.Response(200) }.also { it.close() }
        assertFalse("not reached", RemoteTokens(TestCookies(null)).revoke(gone.origin, "w1", "alice", "t1"))
    }

    @Test
    fun thisDevicesApiGoesAsThePagesAccountSignedInOnlyForACloneWhenNoOneIs() = runTest {
        FakeHttp { request ->
            if (request.header("Cookie") == "session=new") FakeHttp.Response(200, body = """{"mirrors":[]}""")
            else FakeHttp.Response(401, body = """{"detail":"Not signed in"}""")
        }.use { http ->
            val local = FakeLocal(LocalState.Running(http.origin)).apply { login = Credentials("admin", "pw") }
            val reading = TestCookies("session=old", signedIn = "session=new")
            assertEquals(LocalApi.NOT_SIGNED_IN, refusal { LocalApi(local, reading).get("/api/mirrors") }.message)
            assertTrue("a reading signs no one back in", reading.signIns.isEmpty())

            val cookies = TestCookies("session=old", signedIn = "session=new")
            assertEquals(mapOf("mirrors" to emptyList<Any?>()), LocalApi(local, cookies).get("/api/mirrors", signIn = true))
            assertEquals(listOf("admin at ${http.origin}"), cookies.signIns)
            assertEquals(listOf("session=old", "session=old", "session=new"), http.requests.map { it.header("Cookie") })

            val signedIn = TestCookies("session=new")
            LocalApi(local, signedIn).get("/api/mirrors", signIn = true)
            assertTrue("someone is signed in: no sign-in", signedIn.signIns.isEmpty())

            local.login = null
            assertEquals(LocalApi.NO_PASSWORD, refusal { LocalApi(local, TestCookies(null)).get("/api/mirrors", signIn = true) }.message)
        }
        assertEquals(LocalApi.NOT_RUNNING, refusal { LocalApi(FakeLocal(), TestCookies(null)).get("/api/mirrors") }.message)
    }
}
