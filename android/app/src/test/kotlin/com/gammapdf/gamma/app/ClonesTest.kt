package com.gammapdf.gamma.app

import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import com.gammapdf.gamma.json.Json
import com.gammapdf.gamma.pen.SharedFixture
import com.gammapdf.gamma.shell.Refusal
import com.gammapdf.gamma.shell.ServerRefused
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** This device's API as a test has it: the mirrors it lists, what making one answers, every call kept, and those that would sign in. */
private class FakeApi : LocalCalls {
    val calls = mutableListOf<String>()
    val signIns = mutableListOf<String>()
    var mirrors: List<Map<String, Any?>> = emptyList()
    var unreadable = false
    var made: Map<String, Any?> = emptyMap()

    /** What this device's server says of a new link to an address it refuses, "" when a token may go there. */
    var refused = ""

    /** What making a mirror throws instead, and what happens on this device as it does. */
    var refusal: Exception? = null
    var meanwhile: (() -> Unit)? = null

    override suspend fun get(path: String, signIn: Boolean): Map<String, Any?> {
        if (unreadable) throw IOException("no list")
        calls += "GET $path"
        if (signIn) signIns += "GET $path"
        return when (path) {
            "/api/mirrors" -> mapOf("mirrors" to mirrors)
            "/api/zotero/links" -> mapOf("links" to emptyList<Any?>())
            else -> emptyMap()
        }
    }

    override suspend fun post(path: String, body: Map<String, Any?>, signIn: Boolean): Map<String, Any?> {
        calls += "POST $path ${Json.write(body, sortKeys = true)}"
        if (signIn) signIns += "POST $path"
        if (path == "/api/remote-servers/check") return mapOf("refused" to refused)
        if (path != "/api/mirrors") return emptyMap()
        meanwhile?.invoke()
        refusal?.let { throw it }
        mirrors = mirrors + made // listed from now on, as the server lists it
        return made
    }
}

/** A remote's tokens as a test has them. */
private class FakeTokens : TokenCalls {
    val calls = mutableListOf<String>()
    var revokes = true

    override suspend fun mint(origin: String, workspace: String, user: String, name: String): TokenCalls.Token {
        calls += "mint $origin $workspace $user $name"
        return TokenCalls.Token("t1", "gamma_secret")
    }

    override suspend fun revoke(origin: String, workspace: String, user: String, id: String): Boolean {
        calls += "revoke $origin $workspace $user $id"
        return revokes
    }
}

/**
 * The bar's clones on this device (app/Clones.kt), as desktop/main.js
 * keepOffline, openCopy and openOriginal and lib/syncPanel.js keepingAction
 * do them: the workspace's own copy opened before any token, this device's
 * server started and waited for, the token taken back only when no clone
 * holds it, the window moved to the clone, and the panel's rows acted on.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class ClonesTest {
    private val lab = "https://lab.example"
    private val address = "http://127.0.0.1:8765"
    // the process's scope is a supervisor's: a clone that fails takes nothing else down
    private val scope = CoroutineScope(SupervisorJob() + UnconfinedTestDispatcher())
    private val prefs = MemoryPrefs()
    private val local = FakeLocal()
    private val api = FakeApi()
    private val tokens = FakeTokens()
    private val session = mapOf(
        "user" to "alice", "is_guest" to false, "default_workspace" to "w2",
        "workspaces" to listOf(
            mapOf("id" to "w1", "name" to "Physics", "role" to "owner", "mirror_of" to ""),
            mapOf("id" to "w2", "name" to "Daily", "role" to "owner", "mirror_of" to ""),
            mapOf("id" to "w3", "name" to "Seminar", "role" to "viewer", "mirror_of" to ""),
            mapOf("id" to "w4", "name" to "Copy", "role" to "owner", "mirror_of" to "nas.local"),
        ),
    )

    private fun mirror(ws: String, remoteWs: String, more: Map<String, Any?> = emptyMap()) = mapOf(
        "workspace_id" to ws, "name" to "Physics (clone)", "remote_url" to lab, "remote_ws" to remoteWs, "remote_name" to "Physics",
        "page_filter" to null, "status" to emptyMap<String, Any?>(),
    ) + more

    private fun setUp(saved: SavedServers = SavedServers(Server.Remote(lab), listOf(lab))): Triple<AppModel, Keeping, Clones> {
        saved.save(prefs)
        val keeping = Keeping(prefs, local, { signIn ->
            Keeping.rowsOf(api.get("/api/mirrors", signIn)["mirrors"], api.get("/api/zotero/links", signIn)["links"])
        }, scope)
        val model = AppModel(prefs, local, { true }, scope, { 1_000_000L }, keeping)
        // the server comes up as soon as a clone waits for it
        val clones = Clones(model, keeping, api, tokens, scope, "Gamma for Android offline copy",
                            sleep = { local.state = LocalState.Running(address) })
        return Triple(model, keeping, clones)
    }

    private suspend fun refused(run: suspend () -> Unit): String {
        try {
            run()
        } catch (e: Refusal) {
            return e.message.orEmpty()
        }
        fail("not refused")
        error("unreachable")
    }

    private val made get() = api.calls.filter { it.startsWith("POST /api/mirrors ") }

    @Test
    fun aWorkspaceIsClonedOntoThisDeviceAndTheWindowMovesThere() = runTest {
        val (model, keeping, clones) = setUp()
        api.made = mirror("c1", "w1")
        clones.keepOffline("w1", session, "$lab/?ws=w2")
        assertEquals("its server started", 1, local.starts)
        assertEquals(listOf("mint $lab w1 alice Gamma for Android offline copy"), tokens.calls)
        assertEquals(listOf("POST /api/mirrors {\"name\":\"Physics (clone)\",\"remote_url\":\"$lab\",\"token\":\"gamma_secret\"}"), made)
        assertEquals("this device's own copies were read before the token", "GET /api/mirrors", api.calls.first())
        assertEquals(Server.Local, model.current)
        assertEquals("on the clone's workspace", "c1", model.landing)
        assertTrue("its server starts at launch from now on", keeping.hosts)
        assertEquals(listOf("c1"), keeping.clones.map { it.workspace })
        assertNull("the bar's Cloning… is over", model.cloning)
    }

    @Test
    fun theWorkspacesOwnCopyOpensWithNoToken() = runTest {
        // known from the last launch: nothing starts, nothing is asked
        Keeping(prefs, local, { Keeping.Rows(listOf(mirror("c1", "w1")), emptyList()) }, scope).readNow()
        val (model, _, clones) = setUp()
        val starts = local.starts
        clones.keepOffline("w1", session, lab)
        assertEquals("no wait for its server", starts, local.starts)
        assertTrue(tokens.calls.isEmpty())
        assertEquals("the window moves at once, its bar saying it starts", Server.Local, model.current)
        assertNull(model.landing)
        local.state = LocalState.Running(address)
        assertEquals("and the clone shows once it runs", "c1", model.landing)
    }

    @Test
    fun aDetachedCopyTheServerHoldsOpensBeforeAnyToken() = runTest {
        val (model, _, clones) = setUp()
        api.mirrors = listOf(mirror("c9", "w1", mapOf("detached" to true, "mode" to "off")))
        clones.keepOffline("w1", session, lab)
        assertTrue(tokens.calls.isEmpty())
        assertTrue(made.isEmpty())
        assertEquals("c9", model.landing)
    }

    @Test
    fun aRefusedCloneTakesItsTokenBackAndSaysWhy() = runTest {
        val (model, _, clones) = setUp()
        api.refusal = ServerRefused(400, "http:// is not allowed for a server on the internet")
        assertEquals("http:// is not allowed for a server on the internet", refused { clones.keepOffline("w1", session, lab) })
        assertEquals("revoke $lab w1 alice t1", tokens.calls.last())
        assertEquals("the window stays", Server.Remote(lab), model.current)
        assertNull(model.cloning)

        tokens.revokes = false
        val left = refused { clones.keepOffline("w1", session, lab) }
        assertTrue("a token that could not be taken back is named, with where it is: $left",
                   left.startsWith("http:// is not allowed") && "Gamma for Android offline copy" in left && "lab.example" in left)
    }

    @Test
    fun anAddressThisDeviceRefusesGetsNoToken() = runTest {
        val (model, _, clones) = setUp()
        api.refused = "lab.example is on the internet and this address is http://."
        assertEquals(api.refused, refused { clones.keepOffline("w1", session, lab) })
        assertTrue("asked about the server's address", "POST /api/remote-servers/check {\"url\":\"$lab\"}" in api.calls)
        assertTrue("nothing was minted in clear", tokens.calls.isEmpty())
        assertTrue(made.isEmpty())
        assertNull(model.cloning)
    }

    @Test
    fun sharedCloneRecovery() = runTest {
        @Suppress("UNCHECKED_CAST")
        val cases = SharedFixture.load("kept")["recovery"] as List<Map<String, Any?>>
        for (example in cases) {
            val name = example["case"].toString()
            val rig = ClonesTest()
            val (model, _, clones) = rig.setUp()
            rig.api.refusal = when (val status = (example["status"] as? Number)?.toInt()) {
                null -> IOException("timeout")
                200 -> null // the reply is an empty object
                else -> ServerRefused(status, "refused")
            }
            rig.api.meanwhile = {
                if (example["list"] == "copy") rig.api.mirrors = listOf(mirror("c1", "w1"))
                rig.api.unreadable = example["list"] == "unavailable"
            }
            if (example["open"] == true) {
                clones.keepOffline("w1", session, lab)
                assertEquals(name, "c1", model.landing)
            } else {
                val why = refused { clones.keepOffline("w1", session, lab) }
                if (example["revoke"] == false) assertTrue(name, "Integrations" in why)
            }
            assertEquals(name, example["revoke"], rig.tokens.calls.any { it.startsWith("revoke ") })
        }
    }

    @Test
    fun whatCannotBeClonedIsRefusedBeforeAnything() = runTest {
        val (model, _, clones) = setUp()
        assertEquals("You can only view Seminar, so it cannot be cloned.", refused { clones.keepOffline("w3", session, lab) })
        assertEquals("Copy is a clone itself.", refused { clones.keepOffline("w4", session, lab) })
        assertEquals(Clones.GUEST, refused { clones.keepOffline("w1", session + ("is_guest" to true), lab) })
        assertEquals(Clones.UNKNOWN_WORKSPACE, refused { clones.keepOffline("w0", session, lab) })
        assertEquals("the page on another server", "Sign in to lab.example first.", refused { clones.keepOffline("w1", session, "https://elsewhere.example/") })
        assertEquals("Sign in to lab.example first.", refused { clones.keepOffline("w1", null, lab) })
        model.cloning = "Daily"
        assertEquals("Gamma is cloning Daily: one clone at a time.", refused { clones.keepOffline("w1", session, lab) })
        model.cloning = null
        assertTrue(tokens.calls.isEmpty())
        assertEquals(0, local.starts)

        model.open(Server.Local)
        assertEquals(Clones.OPEN_A_REMOTE, refused { clones.keepOffline("w1", session, lab) })
    }

    @Test
    fun aServerThatDoesNotStartSaysSo() = runTest {
        SavedServers(Server.Remote(lab), listOf(lab)).save(prefs)
        val model = AppModel(prefs, local, { true }, scope, { 1_000_000L })
        val failing = Clones(model, Keeping(prefs, local, { Keeping.Rows.NONE }, scope), api, tokens, scope, "t",
                             sleep = { local.state = LocalState.Failed("no free port") })
        assertEquals("This device's server did not start: no free port", refused { failing.keepOffline("w1", session, lab) })
        assertTrue(tokens.calls.isEmpty())
        assertNull(model.cloning)
    }

    @Test
    fun theCrossLinksOpenTheCloneAndItsOrigin() = runTest {
        Keeping(prefs, local, { Keeping.Rows(listOf(mirror("c1", "w1")), emptyList()) }, scope).readNow()
        local.state = LocalState.Running(address)
        val (model, _, clones) = setUp()
        assertEquals("This workspace has no clone on this device.", refused { clones.openCopy("w2") })
        clones.openCopy("w1")
        assertEquals(Server.Local, model.current)
        assertEquals("c1", model.landing)
        clones.openOriginal("c1")
        assertEquals(Server.Remote(lab), model.current)
        assertEquals("on the workspace it follows", "w1", model.landing)
    }

    @Test
    fun thePanelsRowsPauseResumeSyncAndOpen() = runTest {
        val (model, keeping, clones) = setUp(SavedServers(Server.Local, listOf(lab)))
        api.mirrors = listOf(mirror("c1", "w1", mapOf("status" to mapOf("error_kind" to "certificate"))))
        local.state = LocalState.Running(address) // read as it starts running
        assertEquals(1, keeping.rows.mirrors.size)
        api.calls.clear()
        clones.act("clone", "local", "c1", "pause")
        clones.act("clone", "local", "c1", "resume")
        clones.act("clone", "local", "c1", "sync")
        assertEquals(listOf("POST /api/mirrors/c1/detach {}", "POST /api/mirrors/c1/relink {}", "POST /api/mirrors/c1/sync {}"),
                     api.calls.filter { it.startsWith("POST") })
        assertTrue("a resumed clone starts its server at launch", keeping.hosts)
        clones.act("clone", "local", "c1", "open")
        assertEquals("c1", model.landing)
        clones.act("clone", "local", "c1", "open-server")
        assertEquals("a failed row's fix opens its server", Server.Remote(lab), model.current)
        assertEquals("That no longer syncs with this device.", refused { clones.act("clone", "local", "c2", "pause") })
        assertEquals("That is not kept on this device.", refused { clones.act("vault", "local", "c1", "pause") })
        assertEquals("Gamma for Android cannot force-pull a clone here.", refused { clones.act("clone", "local", "c1", "force-pull") })
    }

    @Test
    fun onlyTheClonesOwnCallsSignIn() = runTest {
        val (_, keeping, clones) = setUp()
        api.made = mirror("c1", "w1")
        clones.keepOffline("w1", session, lab)
        assertEquals("the clone's reading, its question and its making",
                     listOf("GET /api/mirrors", "GET /api/zotero/links", "POST /api/remote-servers/check", "POST /api/mirrors"), api.signIns)
        api.signIns.clear()
        keeping.readNow()
        clones.keeping()
        clones.act("clone", "local", "c1", "sync")
        assertTrue("a reading, the panel's and a row's action sign no one back in: ${api.signIns}", api.signIns.isEmpty())
    }

    @Test
    fun theChromesKeepingIsAReadingNow() = runTest {
        val (_, _, clones) = setUp()
        assertEquals("nothing read while the server is not running", Keeping.Rows.NONE.state, clones.keeping())
        local.state = LocalState.Running(address)
        api.mirrors = listOf(mirror("c1", "w1"))
        @Suppress("UNCHECKED_CAST")
        assertEquals(listOf("c1"), (clones.keeping()["mirrors"] as List<Map<String, Any?>>).map { it["workspace_id"] })
    }
}
