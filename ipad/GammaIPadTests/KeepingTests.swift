import XCTest
@testable import Gamma

/// What This iPad keeps (App/Keeping.swift): the rules over its server's
/// rows, and the rows read only while it runs, the newest reading applied,
/// dropped when a reading fails or the server stops, with the clones and the
/// launch start kept between launches. The twin of Android's KeepingTest.
final class KeptTests: XCTestCase {
    static func mirror(_ ws: String, _ remoteWs: String, _ more: [String: Any] = [:]) -> [String: Any] {
        var row: [String: Any] = ["workspace_id": ws, "name": "\(remoteWs) (clone)", "remote_url": "https://lab.example",
                                  "remote_ws": remoteWs, "remote_name": remoteWs, "page_filter": NSNull(),
                                  "status": [String: Any]()]
        row.merge(more) { _, new in new }
        return row
    }

    func testAPublicationIsNoCloneAndADetachedCloneIsOne() {
        let rows = [Self.mirror("c1", "w1"), Self.mirror("p1", "w9", ["page_filter": [String]()]),
                    Self.mirror("c2", "w2", ["detached": true, "mode": "off"])]
        XCTAssertEqual(Kept.clones(of: rows).map(\.workspace), ["c1", "c2"])
        XCTAssertEqual(Kept.clones(of: rows).first,
                       KeptClone(workspace: "c1", name: "w1 (clone)", remoteUrl: "https://lab.example", remoteWs: "w1", remoteName: "w1"))
        XCTAssertTrue(Kept.publication(rows[1]), "an empty page filter publishes all the same")
        XCTAssertFalse(Kept.publication(rows[0]))
        XCTAssertTrue(Kept.detached(rows[2]))
        XCTAssertTrue(Kept.detached(["mode": "off"]))
        XCTAssertFalse(Kept.detached(rows[0]))
    }

    func testTheCloneOfAWorkspaceIsTheOneAtItsServersOrigin() throws {
        let clones = Kept.clones(of: [Self.mirror("c1", "w1")])
        let lab = try XCTUnwrap(URL(string: "https://lab.example:443/").flatMap { Origin($0) })
        XCTAssertEqual(Kept.clone(in: clones, origin: lab, remoteWs: "w1")?.workspace, "c1", "the default port written out")
        XCTAssertNil(Kept.clone(in: clones, origin: lab, remoteWs: "w2"))
        XCTAssertNil(Kept.clone(in: clones, origin: URL(string: "http://lab.example").flatMap { Origin($0) }, remoteWs: "w1"),
                     "another scheme is another server")
        XCTAssertNil(Kept.clone(in: clones, origin: nil, remoteWs: "w1"))
    }

    func testARoundRunningOrAskedForMakesTheNextReadingSooner() {
        XCTAssertFalse(Kept.busy(KeptRows(mirrors: [Self.mirror("c1", "w1")], zotero: [])))
        XCTAssertTrue(Kept.busy(KeptRows(mirrors: [Self.mirror("c1", "w1", ["status": ["running": true]])], zotero: [])))
        XCTAssertTrue(Kept.busy(KeptRows(mirrors: [], zotero: [["status": ["asked_at": "2026-12-10T10:00:00Z"]]])))
        XCTAssertFalse(Kept.busy(KeptRows(mirrors: [], zotero: [["status": ["asked_at": NSNull()]]])))
        let other = Kept.rows(mirrors: "x", links: [1, "y"] as [Any])
        XCTAssertTrue(other.isEmpty, "rows of another shape are none")
        XCTAssertEqual((KeptRows.none.state["mirrors"] as? [Any])?.count, 0)
        XCTAssertTrue(JSONSerialization.isValidJSONObject(KeptRows(mirrors: [Self.mirror("c1", "w1")], zotero: []).state))
    }
}

/// This iPad's server as Keeping reads it: the rows it answers, whether it
/// fails, how often it was asked, and one reading it holds until the test
/// lets it go (`holding`: the number of the reading, 0 for none).
@MainActor
private final class FakeReads {
    var answer = KeptRows.none
    var fails = false
    var reads = 0
    var holding = 0
    var held: CheckedContinuation<KeptRows, Never>?

    func read() async throws -> KeptRows {
        reads += 1
        if fails { throw URLError(.cannotConnectToHost) }
        if reads == holding { return await withCheckedContinuation { held = $0 } }
        return answer
    }

    /// Until the held reading is under way.
    func waitForHeld() async {
        while held == nil { await Task.yield() }
    }
}

final class KeepingTests: XCTestCase {
    private func suite() throws -> UserDefaults {
        let name = "gamma.tests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        addTeardownBlock { defaults.removePersistentDomain(forName: name) }
        return defaults
    }

    @MainActor
    func testAReadingKeepsTheClonesAndWhetherThisIPadStartsAtLaunch() async throws {
        let defaults = try suite()
        let server = FakeReads()
        server.answer = KeptRows(mirrors: [KeptTests.mirror("c1", "w1"), KeptTests.mirror("p1", "w9", ["page_filter": [String]()])],
                                 zotero: [])
        let keeping = Keeping(defaults: defaults) { try await server.read() }
        XCTAssertFalse(keeping.hosts)
        try await keeping.readNow()
        XCTAssertEqual(keeping.clones.map(\.workspace), ["c1"], "a publication is no clone")
        XCTAssertTrue(keeping.hosts)
        let relaunched = Keeping(defaults: defaults) { try await server.read() }
        XCTAssertEqual(relaunched.clones, keeping.clones, "the next launch knows them")

        server.answer = KeptRows(mirrors: [], zotero: [["workspace_id": "z1", "detached": true, "status": [String: Any]()]])
        try await keeping.readNow()
        XCTAssertFalse(keeping.hosts, "a detached Zotero link alone starts nothing")
        server.answer = KeptRows(mirrors: [], zotero: [["workspace_id": "z1", "mode": "two-way", "status": [String: Any]()]])
        try await keeping.readNow()
        XCTAssertTrue(keeping.hosts)
        server.answer = KeptRows(mirrors: [KeptTests.mirror("c1", "w1", ["detached": true, "mode": "off"])], zotero: [])
        try await keeping.readNow()
        XCTAssertTrue(keeping.hosts, "a detached clone is the workspace's copy all the same")

        let made = KeptClone(workspace: "c9", name: "Lab (clone)", remoteUrl: "https://lab.example", remoteWs: "w9", remoteName: "Lab")
        keeping.hosting(made)
        keeping.hosting(made)
        XCTAssertEqual(keeping.clones.map(\.workspace), ["c1", "c9"], "a clone just made, once, before the next reading")
    }

    @MainActor
    func testAFailedReadingDropsTheRowsButNotTheClones() async throws {
        let server = FakeReads()
        server.answer = KeptRows(mirrors: [KeptTests.mirror("c1", "w1")], zotero: [])
        let keeping = Keeping(defaults: try suite()) { try await server.read() }
        try await keeping.readNow()
        XCTAssertFalse(keeping.rows.isEmpty)
        server.fails = true
        do {
            try await keeping.readNow()
            XCTFail("the reading failed")
        } catch {}
        XCTAssertTrue(keeping.rows.isEmpty, "no rows: the button says nothing it cannot know")
        XCTAssertEqual(keeping.clones.map(\.workspace), ["c1"], "the cross-links stay")
    }

    @MainActor
    func testAReadingThatBeganBeforeANewerOneNeverUndoesIt() async throws {
        let server = FakeReads()
        server.holding = 1
        server.answer = KeptRows(mirrors: [KeptTests.mirror("c2", "w2")], zotero: [])
        let keeping = Keeping(defaults: try suite()) { try await server.read() }
        let slow = Task { _ = try await keeping.readNow() }
        await server.waitForHeld()
        try await keeping.readNow() // asked after a clone was made: the newer reading
        server.held?.resume(returning: KeptRows.none)
        try await slow.value
        XCTAssertEqual(keeping.clones.map(\.workspace), ["c2"], "the slow reading came last and is dropped")
        XCTAssertEqual(keeping.rows.mirrors.count, 1)
    }

    @MainActor
    func testTheServerStoppingDropsTheRowsAndAReadingUnderWay() async throws {
        let server = FakeReads()
        server.holding = 2
        server.answer = KeptRows(mirrors: [KeptTests.mirror("c1", "w1")], zotero: [])
        let keeping = Keeping(defaults: try suite()) { try await server.read() }
        try await keeping.readNow()
        let late = Task { _ = try await keeping.readNow() }
        await server.waitForHeld()
        keeping.localChanged(running: false)
        XCTAssertTrue(keeping.rows.isEmpty)
        server.held?.resume(returning: server.answer)
        try await late.value
        XCTAssertTrue(keeping.rows.isEmpty, "a reading of the server before it stopped is no one's")
        XCTAssertEqual(keeping.clones.map(\.workspace), ["c1"])
    }
}

/// The page's cookie, as the shell's own requests send it (ShellAPI's CookieJar).
final class CookieJarTests: XCTestCase {
    private func cookie(_ name: String, _ value: String, domain: String, path: String = "/", secure: Bool = false,
                        expires: Date? = nil) throws -> HTTPCookie {
        var properties: [HTTPCookiePropertyKey: Any] = [.name: name, .value: value, .domain: domain, .path: path]
        if secure { properties[.secure] = "TRUE" }
        if let expires { properties[.expires] = expires }
        return try XCTUnwrap(HTTPCookie(properties: properties))
    }

    func testTheCookiesAnAddressGetsAsABrowserWouldSendThem() throws {
        let now = Date()
        let cookies = [
            try cookie("gamma_session", "s1", domain: "lab.example"),
            try cookie("deep", "d", domain: "lab.example", path: "/api"),
            try cookie("wide", "w", domain: ".lab.example"),
            try cookie("other", "o", domain: "other.example"),
            try cookie("tls", "t", domain: "lab.example", secure: true),
            try cookie("gone", "g", domain: "lab.example", expires: now.addingTimeInterval(-60)),
            try cookie("near", "n", domain: "lab.example", path: "/ap"),
        ]
        let api = try XCTUnwrap(URL(string: "https://lab.example/api/mirrors"))
        XCTAssertEqual(CookieJar.header(for: api, from: cookies, now: now), "deep=d; gamma_session=s1; wide=w; tls=t",
                       "the longer path first; not another host's, an expired one or a path that only begins alike")
        let plain = try XCTUnwrap(URL(string: "http://lab.example/"))
        XCTAssertEqual(CookieJar.header(for: plain, from: cookies, now: now), "gamma_session=s1; wide=w", "a secure one over https only")
        XCTAssertNil(CookieJar.header(for: try XCTUnwrap(URL(string: "https://elsewhere.org/")), from: cookies, now: now))
        XCTAssertTrue(CookieJar.domainMatches("a.lab.example", ".lab.example"))
        XCTAssertFalse(CookieJar.domainMatches("badlab.example", ".lab.example"))
        XCTAssertFalse(CookieJar.domainMatches("a.lab.example", "lab.example"), "a host-only cookie is its host's alone")
        XCTAssertTrue(CookieJar.pathMatches("/api/", "/api"))
        XCTAssertFalse(CookieJar.pathMatches("/apis", "/api"))
        XCTAssertTrue(CookieJar.pathMatches("/anything", "/"))
    }
}

/// The bar's clones (App/Clones.swift), as far as they go before a request:
/// what is refused, and why. The requests themselves, the token's minting
/// and its taking back, are the twin's (Android's ClonesTest) over fakes;
/// here This iPad's server is never started.
final class ClonesTests: XCTestCase {
    private let lab = URL(string: "https://lab.example")!
    private let session: [String: Any] = [
        "user": "ana", "is_guest": false, "default_workspace": "w1",
        "workspaces": [["id": "w1", "name": "Lab", "role": "owner"], ["id": "w2", "name": "Reading", "role": "viewer"],
                       ["id": "w3", "name": "Copy", "role": "owner", "mirror_of": "https://else.example"]],
    ]

    @MainActor
    private func makeModel(current: Server?) throws -> AppModel {
        let suite = "gamma.tests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        addTeardownBlock { defaults.removePersistentDomain(forName: suite) }
        SavedServers(current: current, remotes: [lab], names: nil).save(to: defaults)
        return AppModel(defaults: defaults)
    }

    @MainActor
    private func refusal(_ run: () async throws -> Void) async -> String? {
        do {
            try await run()
            return nil
        } catch {
            return error.localizedDescription
        }
    }

    @MainActor
    func testACloneIsRefusedBeforeAnythingIsAsked() async throws {
        let model = try makeModel(current: .remote(lab))
        let page = lab.appendingPathComponent("p/1")
        let clones = model.clones
        var said = await refusal { try await clones.keepOffline("w1", session: nil, page: page) }
        XCTAssertEqual(said, "Sign in to lab.example first.")
        said = await refusal { try await clones.keepOffline("w1", session: self.session, page: URL(string: "https://else.example/")) }
        XCTAssertEqual(said, "Sign in to lab.example first.", "the session is another server's")
        said = await refusal { try await clones.keepOffline("w9", session: self.session, page: page) }
        XCTAssertEqual(said, Clones.unknownWorkspace)
        said = await refusal { try await clones.keepOffline("w2", session: self.session, page: page) }
        XCTAssertEqual(said, "You can only view Reading, so it cannot be cloned.")
        said = await refusal { try await clones.keepOffline("w3", session: self.session, page: page) }
        XCTAssertEqual(said, "Copy is a clone itself.")
        var guest = session
        guest["is_guest"] = true
        said = await refusal { try await clones.keepOffline("w1", session: guest, page: page) }
        XCTAssertEqual(said, Clones.guest)
        model.cloning = "Notes"
        said = await refusal { try await clones.keepOffline("w1", session: self.session, page: page) }
        XCTAssertEqual(said, "Gamma is cloning Notes: one clone at a time.")
        XCTAssertEqual(model.cloning, "Notes", "the clone under way keeps its say")
        XCTAssertEqual(model.local.state, .stopped, "This iPad was not started for any of it")
    }

    @MainActor
    func testTheCrossLinksAndTheRowsNeedWhatTheyLeadTo() async throws {
        let onLab = try makeModel(current: .remote(lab))
        var said = await refusal { try onLab.clones.openCopy("w1") }
        XCTAssertEqual(said, "This workspace has no clone on this iPad.")
        said = await refusal { try onLab.clones.openOriginal("c1") }
        XCTAssertEqual(said, "Open the clone first.")
        said = await refusal { try await onLab.clones.act(kind: "clone", server: "https://lab.example", id: "c1", action: "sync") }
        XCTAssertEqual(said, "That is not kept on this iPad.", "only This iPad's rows")
        said = await refusal { try await onLab.clones.act(kind: "clone", server: "local", id: "c1", action: "sync") }
        XCTAssertEqual(said, "That no longer syncs with this iPad.", "a row the last reading does not have")

        let none = try makeModel(current: nil)
        said = await refusal { try await none.clones.keepOffline("w1", session: self.session, page: self.lab) }
        XCTAssertEqual(said, Clones.openARemote)
        XCTAssertEqual(none.local.state, .stopped)
    }
}
