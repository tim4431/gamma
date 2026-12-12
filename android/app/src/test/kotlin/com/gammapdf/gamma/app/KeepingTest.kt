package com.gammapdf.gamma.app

import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * What this device keeps (app/Keeping.kt): its server's rows read while it
 * runs, only the newest reading applied, dropped when a reading fails or the
 * server stops, and the clones and the launch start kept between launches.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class KeepingTest {
    private val scope = TestScope(UnconfinedTestDispatcher())
    private val address = "http://127.0.0.1:8765"
    private val prefs = MemoryPrefs()
    private val local = FakeLocal()

    private fun mirror(ws: String, remoteWs: String, more: Map<String, Any?> = emptyMap()) = mapOf(
        "workspace_id" to ws, "name" to "$remoteWs (clone)", "remote_url" to "https://lab.example", "remote_ws" to remoteWs,
        "remote_name" to remoteWs, "page_filter" to null, "status" to emptyMap<String, Any?>(),
    ) + more

    @Test
    fun aReadingKeepsTheClonesAndWhetherThisDeviceStartsAtLaunch() = runTest {
        var answer = Keeping.Rows(listOf(mirror("c1", "w1"), mirror("p1", "w9", mapOf("page_filter" to emptyList<String>()))), emptyList())
        val keeping = Keeping(prefs, local, { answer }, scope)
        assertFalse(keeping.hosts)
        keeping.readNow()
        assertEquals("a publication is no clone", listOf("c1"), keeping.clones.map { it.workspace })
        assertEquals(Keeping.Clone("c1", "w1 (clone)", "https://lab.example", "w1", "w1"), keeping.clones[0])
        assertTrue(keeping.hosts)
        assertEquals("the next launch knows them", keeping.clones, Keeping(prefs, local, { answer }, scope).clones)

        answer = Keeping.Rows(emptyList(), listOf(mapOf("workspace_id" to "z1", "detached" to true, "status" to emptyMap<String, Any?>())))
        keeping.readNow()
        assertFalse("a detached Zotero link alone starts nothing", keeping.hosts)
        answer = Keeping.Rows(emptyList(), listOf(mapOf("workspace_id" to "z1", "mode" to "two-way", "status" to emptyMap<String, Any?>())))
        keeping.readNow()
        assertTrue(keeping.hosts)
        answer = Keeping.Rows(listOf(mirror("c1", "w1", mapOf("detached" to true, "mode" to "off"))), emptyList())
        keeping.readNow()
        assertTrue("a detached clone is the workspace's copy all the same", keeping.hosts)
        assertEquals(listOf("c1"), keeping.clones.map { it.workspace })
    }

    @Test
    fun aFailedReadingDropsTheRowsButNotTheClones() = runTest {
        var fails = false
        val keeping = Keeping(prefs, local, {
            if (fails) throw IOException("refused")
            Keeping.Rows(listOf(mirror("c1", "w1")), emptyList())
        }, scope)
        keeping.readNow()
        fails = true
        try {
            keeping.readNow()
        } catch (e: IOException) {
            // as asked
        }
        assertEquals("no rows: the button says nothing it cannot know", Keeping.Rows.NONE, keeping.rows)
        assertEquals("the cross-links stay", listOf("c1"), keeping.clones.map { it.workspace })
    }

    @Test
    fun aReadingThatBeganBeforeANewerOneNeverUndoesIt() = runTest {
        val first = CompletableDeferred<Keeping.Rows>()
        var reads = 0
        val keeping = Keeping(prefs, local, {
            reads += 1
            if (reads == 1) first.await() else Keeping.Rows(listOf(mirror("c2", "w2")), emptyList())
        }, scope)
        val slow = scope.launch { keeping.readNow() }
        keeping.readNow() // asked after a clone was made: the newer reading
        first.complete(Keeping.Rows(emptyList(), emptyList()))
        slow.join()
        assertEquals("the slow reading came last and is dropped", listOf("c2"), keeping.clones.map { it.workspace })
        assertEquals(1, keeping.rows.mirrors.size)
    }

    @Test
    fun theRowsAreReadWhileTheServerRunsAndDroppedWhenItStops() = runTest {
        var reads = 0
        val keeping = Keeping(prefs, local, {
            reads += 1
            Keeping.Rows(listOf(mirror("c1", "w1")), emptyList())
        }, scope)
        var changes = 0
        keeping.onChange = { changes += 1 }
        local.state = LocalState.Running(address)
        keeping.localChanged()
        assertEquals("read as it starts running", 1, reads)
        assertEquals(1, keeping.rows.mirrors.size)
        keeping.localChanged()
        assertEquals("one loop at a time", 1, reads)
        local.state = LocalState.Starting
        keeping.localChanged()
        assertEquals(Keeping.Rows.NONE, keeping.rows)
        assertTrue(changes >= 2)
    }

    @Test
    fun aRoundRunningOrAskedForMakesTheNextReadingSooner() {
        val idle = Keeping.Rows(listOf(mirror("c1", "w1")), emptyList())
        assertFalse(Keeping.busy(idle))
        assertTrue(Keeping.busy(Keeping.Rows(listOf(mirror("c1", "w1", mapOf("status" to mapOf("running" to true)))), emptyList())))
        assertTrue(Keeping.busy(Keeping.Rows(emptyList(), listOf(mapOf("status" to mapOf("asked_at" to "2026-12-10T10:00:00Z"))))))
        assertEquals("rows of another shape are none", Keeping.Rows.NONE, Keeping.rowsOf("x", listOf(1, "y")))
    }
}
