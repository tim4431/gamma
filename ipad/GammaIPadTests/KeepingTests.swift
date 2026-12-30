import XCTest
@testable import Gamma

/// What This iPad keeps (App/Keeping.swift): the rules over its server's
/// rows, and the rows read only while it runs, the newest reading applied,
/// dropped when a reading fails or the server stops, with the clones and the
/// launch start kept between launches. The twin of Android's KeepingTest,
/// both held to tests/shared/kept.json with the desktop's own words.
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

    func testAZoteroLinksRoundRunningMakesTheNextReadingSooner() {
        XCTAssertTrue(Kept.busy(KeptRows(mirrors: [], zotero: [["status": ["running": true]]])))
        let other = Kept.rows(mirrors: "x", links: [1, "y"] as [Any])
        XCTAssertTrue(other.isEmpty, "rows of another shape are none")
        XCTAssertEqual((KeptRows.none.state["mirrors"] as? [Any])?.count, 0)
        XCTAssertTrue(JSONSerialization.isValidJSONObject(KeptRows(mirrors: [Self.mirror("c1", "w1")], zotero: []).state))
    }

    /// tests/shared/kept.json: the rows read as the desktop's bar (desktop/ui/kept.js) and the Android app read them.
    func testTheSharedRowsReadAsOnEveryShell() throws {
        let url = try XCTUnwrap(Bundle(for: KeptTests.self).url(forResource: "kept", withExtension: "json"),
                                "tests/shared/kept.json is not in the test bundle (project.yml)")
        let fixture = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let cases = try XCTUnwrap(fixture["mirrors"] as? [[String: Any]])
        XCTAssertFalse(cases.isEmpty)
        for item in cases {
            let row = try XCTUnwrap(item["row"] as? [String: Any])
            let name = item["case"] as? String ?? "?"
            let publication = try XCTUnwrap(item["publication"] as? Bool)
            XCTAssertEqual(Kept.publication(row), publication, name)
            XCTAssertEqual(Kept.clones(of: [row]).count, publication ? 0 : 1, name)
            XCTAssertEqual(Kept.detached(row), item["detached"] as? Bool, name)
            XCTAssertEqual(Kept.busy(KeptRows(mirrors: [row], zotero: [])), item["busy"] as? Bool, name)
        }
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
    /// Each reading's `signIn`, in order.
    var signIns: [Bool] = []

    func read(_ signIn: Bool) async throws -> KeptRows {
        reads += 1
        signIns.append(signIn)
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
        let keeping = Keeping(defaults: defaults) { signIn in try await server.read(signIn) }
        XCTAssertFalse(keeping.hosts)
        try await keeping.readNow()
        XCTAssertEqual(keeping.clones.map(\.workspace), ["c1"], "a publication is no clone")
        XCTAssertTrue(keeping.hosts)
        let relaunched = Keeping(defaults: defaults) { signIn in try await server.read(signIn) }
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

        server.answer = KeptRows(mirrors: [KeptTests.mirror("p1", "w9", ["page_filter": [String]()])], zotero: [])
        try await keeping.readNow()
        XCTAssertTrue(keeping.hosts, "a publication syncs only while its server runs, as a clone does")
        XCTAssertTrue(keeping.clones.isEmpty)
    }

    @MainActor
    func testMakingACloneCutsShortAnIdleWait() async throws {
        let server = FakeReads()
        let readClone = expectation(description: "The bar reads the new clone immediately")
        let keeping = Keeping(defaults: try suite()) { signIn in
            let rows = try await server.read(signIn)
            if server.reads == 2 { readClone.fulfill() }
            return rows
        }
        keeping.localChanged(running: true)
        defer { keeping.localChanged(running: false) }
        while server.reads == 0 { await Task.yield() }
        let row = KeptTests.mirror("c1", "w1", ["status": ["asked_at": "now"]])
        server.answer = KeptRows(mirrors: [row], zotero: [])
        keeping.hosting(try XCTUnwrap(Kept.clones(of: [row]).first))
        await fulfillment(of: [readClone], timeout: 1)
        XCTAssertTrue(Kept.busy(keeping.rows))
        XCTAssertEqual(server.signIns, [false, false])
    }

    @MainActor
    func testTheLoopsReadingsSignNoOneIn() async throws {
        let server = FakeReads()
        server.answer = KeptRows(mirrors: [KeptTests.mirror("c1", "w1")], zotero: [])
        let keeping = Keeping(defaults: try suite()) { signIn in try await server.read(signIn) }
        keeping.localChanged(running: true)
        while server.reads == 0 { await Task.yield() }
        keeping.localChanged(running: false)
        XCTAssertEqual(server.signIns, [false], "a person who signed out stays signed out")
        try await keeping.readNow(signIn: true)
        XCTAssertEqual(server.signIns, [false, true], "a clone's own reading signs in")
    }

    @MainActor
    func testAFailedReadingDropsTheRowsButNotTheClones() async throws {
        let server = FakeReads()
        server.answer = KeptRows(mirrors: [KeptTests.mirror("c1", "w1")], zotero: [])
        let keeping = Keeping(defaults: try suite()) { signIn in try await server.read(signIn) }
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
        let keeping = Keeping(defaults: try suite()) { signIn in try await server.read(signIn) }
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
        let keeping = Keeping(defaults: try suite()) { signIn in try await server.read(signIn) }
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

/// This iPad's API as a test has it: the mirrors it lists, what making one
/// answers, every call kept and those that would sign in; `unreadable` once
/// its rows can no longer be read.
@MainActor
private final class FakeLocalCalls: LocalCalls {
    var calls: [String] = []
    var signIns: [String] = []
    var mirrors: [[String: Any]] = []
    var made: [String: Any] = [:]
    var unreadable = false
    /// What This iPad's server says of a new link to an address it refuses, "" when a token may go there.
    var refused = ""
    /// What making a mirror throws instead, and what happens on This iPad as it does.
    var refusal: Error?
    var meanwhile: (@MainActor () -> Void)?

    func get(_ path: String, signIn: Bool) async throws -> [String: Any] {
        calls.append("GET \(path)")
        if signIn { signIns.append("GET \(path)") }
        if unreadable { throw URLError(.cannotConnectToHost) }
        switch path {
        case "/api/mirrors": return ["mirrors": mirrors]
        case "/api/zotero/links": return ["links": [Any]()]
        default: return [:]
        }
    }

    func post(_ path: String, _ body: [String: Any], signIn: Bool) async throws -> [String: Any] {
        calls.append("POST \(path)")
        if signIn { signIns.append("POST \(path)") }
        if path == "/api/remote-servers/check" { return ["refused": refused] }
        guard path == "/api/mirrors" else { return [:] }
        meanwhile?()
        if let refusal { throw refusal }
        mirrors.append(made) // listed from now on, as the server lists it
        return made
    }
}

/// A remote's tokens as a test has them.
@MainActor
private final class FakeTokens: TokenCalls {
    var calls: [String] = []
    var revokes = true

    func mint(origin: URL, workspace: String, user: String, name: String) async throws -> RemoteTokens.Token {
        calls.append("mint \(origin.absoluteString) \(workspace) \(user) \(name)")
        return RemoteTokens.Token(id: "t1", token: "gamma_secret")
    }

    func revoke(origin: URL, workspace: String, user: String, id: String) async -> Bool {
        calls.append("revoke \(origin.absoluteString) \(workspace) \(user) \(id)")
        return revokes
    }
}

/// The workspaces a clone moved the window to, in a test.
private final class Opened {
    var workspaces: [String] = []
}

/// The bar's clones (App/Clones.swift), as desktop/main.js keepOffline and
/// lib/syncPanel.js keepingAction do them and Android's ClonesTest drives
/// its twin: what is refused before any request, the workspace's own copy
/// opened before any token, the token taken back only when no clone holds
/// it, only the clone's own calls signing in, and the panel's rows acted
/// on. This iPad's server is never started.
final class ClonesTests: XCTestCase {
    private let lab = URL(string: "https://lab.example")!
    private let session: [String: Any] = [
        "user": "ana", "is_guest": false, "default_workspace": "w1",
        "workspaces": [["id": "w1", "name": "Lab", "role": "owner"], ["id": "w2", "name": "Reading", "role": "viewer"],
                       ["id": "w3", "name": "Copy", "role": "owner", "mirror_of": "https://else.example"],
                       ["id": "w4", "name": "Daily", "role": "owner"]],
    ]

    /// A remote shown, with Clones over the fakes and a Keeping that reads them.
    @MainActor
    private func makeRig() throws -> (model: AppModel, keeping: Keeping, clones: Clones, api: FakeLocalCalls, tokens: FakeTokens,
                                  opened: Opened) {
        let model = try makeModel(current: .remote(lab))
        let api = FakeLocalCalls()
        let tokens = FakeTokens()
        let suite = "gamma.tests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        addTeardownBlock { defaults.removePersistentDomain(forName: suite) }
        let keeping = Keeping(defaults: defaults) { signIn in
            let mirrors = try await api.get("/api/mirrors", signIn: signIn)["mirrors"]
            let links = try await api.get("/api/zotero/links", signIn: signIn)["links"]
            return Kept.rows(mirrors: mirrors, links: links)
        }
        let opened = Opened()
        let clones = Clones(model: model, keeping: keeping, api: api, tokens: tokens, started: {},
                            openLocal: { opened.workspaces.append($0) })
        return (model, keeping, clones, api, tokens, opened)
    }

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
    func testAWorkspaceIsClonedAndTheWindowMovesToIt() async throws {
        let rig = try makeRig()
        rig.api.made = KeptTests.mirror("c1", "w1")
        try await rig.clones.keepOffline("w1", session: session, page: lab)
        XCTAssertEqual(rig.tokens.calls, ["mint https://lab.example w1 ana \(Clones.tokenName)"])
        XCTAssertEqual(rig.api.calls.first, "GET /api/mirrors", "This iPad's own copies read before any token")
        XCTAssertEqual(rig.api.signIns, ["GET /api/mirrors", "GET /api/zotero/links", "POST /api/remote-servers/check", "POST /api/mirrors"],
                       "the clone's own calls sign in")
        XCTAssertEqual(rig.opened.workspaces, ["c1"])
        XCTAssertEqual(rig.keeping.clones.map(\.workspace), ["c1"])
        XCTAssertTrue(rig.keeping.hosts, "its server starts at launch from now on")
        XCTAssertNil(rig.model.cloning, "the bar's Cloning… is over")
    }

    @MainActor
    func testACopyTheServerHoldsOpensBeforeAnyToken() async throws {
        let rig = try makeRig()
        rig.api.mirrors = [KeptTests.mirror("c9", "w1", ["detached": true, "mode": "off"])]
        try await rig.clones.keepOffline("w1", session: session, page: lab)
        XCTAssertTrue(rig.tokens.calls.isEmpty)
        XCTAssertFalse(rig.api.calls.contains("POST /api/mirrors"))
        XCTAssertEqual(rig.opened.workspaces, ["c9"])
    }

    @MainActor
    func testARefusalTakesTheTokenBackAndSaysWhy() async throws {
        let rig = try makeRig()
        rig.api.refusal = ServerRefused(status: 400, message: "http:// is not allowed for a server on the internet")
        var said = await refusal { try await rig.clones.keepOffline("w1", session: self.session, page: self.lab) }
        XCTAssertEqual(said, "http:// is not allowed for a server on the internet")
        XCTAssertEqual(rig.tokens.calls.last, "revoke https://lab.example w1 ana t1")
        XCTAssertTrue(rig.opened.workspaces.isEmpty, "the window stays")
        XCTAssertNil(rig.model.cloning)
        rig.tokens.revokes = false
        said = await refusal { try await rig.clones.keepOffline("w1", session: self.session, page: self.lab) }
        let left = try XCTUnwrap(said)
        XCTAssertTrue(left.contains(Clones.tokenName) && left.contains("lab.example"), "a token left behind is named, with where it is: \(left)")
    }

    @MainActor
    func testAnAddressThisIPadRefusesGetsNoToken() async throws {
        let rig = try makeRig()
        rig.api.refused = "lab.example is on the internet and this address is http://."
        let said = await refusal { try await rig.clones.keepOffline("w1", session: self.session, page: self.lab) }
        XCTAssertEqual(said, rig.api.refused)
        XCTAssertTrue(rig.tokens.calls.isEmpty, "nothing was minted in clear")
        XCTAssertFalse(rig.api.calls.contains("POST /api/mirrors"))
        XCTAssertNil(rig.model.cloning)
    }

    @MainActor
    func testSharedCloneRecovery() async throws {
        let url = try XCTUnwrap(Bundle(for: KeptTests.self).url(forResource: "kept", withExtension: "json"))
        let fixture = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        for item in try XCTUnwrap(fixture["recovery"] as? [[String: Any]]) {
            let name = try XCTUnwrap(item["case"] as? String)
            let rig = try makeRig()
            let api = rig.api
            if let status = item["status"] as? Int {
                if status != 200 { api.refusal = ServerRefused(status: status, message: "refused") }
            } else {
                api.refusal = URLError(.timedOut)
            }
            let list = try XCTUnwrap(item["list"] as? String)
            api.meanwhile = {
                if list == "copy" { api.mirrors = [KeptTests.mirror("c1", "w1")] }
                api.unreadable = list == "unavailable"
            }
            let said = await refusal { try await rig.clones.keepOffline("w1", session: self.session, page: self.lab) }
            let opens = try XCTUnwrap(item["open"] as? Bool)
            let revoke = try XCTUnwrap(item["revoke"] as? Bool)
            XCTAssertEqual(said == nil, opens, name)
            XCTAssertEqual(rig.opened.workspaces, opens ? ["c1"] : [], name)
            XCTAssertEqual(rig.tokens.calls.contains { $0.hasPrefix("revoke ") }, revoke, name)
            if !opens && !revoke { XCTAssertTrue(said?.contains(Clones.tokenName) == true, name) }
        }
    }

    @MainActor
    func testThePanelsRowsActWithoutSigningIn() async throws {
        let rig = try makeRig()
        rig.api.mirrors = [KeptTests.mirror("c1", "w1")]
        try await rig.keeping.readNow()
        for action in ["pause", "resume", "sync"] {
            try await rig.clones.act(kind: "clone", server: "local", id: "c1", action: action)
        }
        XCTAssertEqual(rig.api.calls.filter { $0.hasPrefix("POST") },
                       ["POST /api/mirrors/c1/detach", "POST /api/mirrors/c1/relink", "POST /api/mirrors/c1/sync"])
        XCTAssertTrue(rig.api.signIns.isEmpty, "a reading and a row's action sign no one back in")
        XCTAssertTrue(rig.keeping.hosts, "a resumed clone starts its server at launch")
        try await rig.clones.act(kind: "clone", server: "local", id: "c1", action: "open")
        XCTAssertEqual(rig.opened.workspaces, ["c1"])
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
