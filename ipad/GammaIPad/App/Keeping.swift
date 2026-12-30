import Foundation

/// A clone of a remote's whole workspace on This iPad: `workspace` here,
/// `remoteWs` there. What the workspace rows' cross-links and the one-copy
/// rule read (the desktop's registry.mirrors), kept between launches.
struct KeptClone: Codable, Equatable {
    let workspace: String
    let name: String
    let remoteUrl: String
    let remoteWs: String
    let remoteName: String
}

/// One reading of This iPad's server: GET /api/mirrors' `mirrors` and GET
/// /api/zotero/links' `links`, as it sent them (the bar words them,
/// desktop/ui/kept.js).
struct KeptRows {
    var mirrors: [[String: Any]]
    var zotero: [[String: Any]]

    static let none = KeptRows(mirrors: [], zotero: [])

    var isEmpty: Bool { mirrors.isEmpty && zotero.isEmpty }

    /// The rows as the chrome's state carries them, `kept`.
    var state: [String: Any] { ["mirrors": mirrors, "zotero": zotero] }
}

/// The rules of what This iPad keeps, pure, so the tests cover them; the
/// twins of Android's Keeping companion (app/Keeping.kt).
enum Kept {
    /// A mirror with a page filter (an empty one too) publishes pages to a
    /// share host: no clone (kept.js isPublication).
    static func publication(_ row: [String: Any]) -> Bool {
        row["page_filter"] is [Any]
    }

    static func detached(_ row: [String: Any]) -> Bool {
        (row["detached"] as? Bool) == true || (row["mode"] as? String) == "off"
    }

    /// Poll through the wait for a clone's first progress report as well as a running round.
    static func busy(_ rows: KeptRows) -> Bool {
        rows.mirrors.contains { row in
            guard !publication(row), !detached(row), let status = row["status"] as? [String: Any] else { return false }
            return (status["running"] as? Bool) == true || (status["asked_at"] as? String)?.isEmpty == false
        } || rows.zotero.contains { (($0["status"] as? [String: Any])?["running"] as? Bool) == true }
    }

    /// The whole-workspace clones among a server's mirrors, detached ones
    /// too: a workspace's copy all the same.
    static func clones(of mirrors: [[String: Any]]) -> [KeptClone] {
        mirrors.filter { !publication($0) }.compactMap { row -> KeptClone? in
            guard let workspace = row["workspace_id"] as? String, let remoteUrl = row["remote_url"] as? String,
                  let remoteWs = row["remote_ws"] as? String else { return nil }
            return KeptClone(workspace: workspace, name: row["name"] as? String ?? "", remoteUrl: remoteUrl, remoteWs: remoteWs,
                             remoteName: row["remote_name"] as? String ?? "")
        }
    }

    /// The clone This iPad holds of `remoteWs` at the server of `origin`, if any.
    static func clone(in clones: [KeptClone], origin: Origin?, remoteWs: String) -> KeptClone? {
        guard let origin else { return nil }
        return clones.first { clone in
            clone.remoteWs == remoteWs && URL(string: clone.remoteUrl).flatMap { Origin($0) } == origin
        }
    }

    /// The rows of the two lists as read: objects each, none when it is not a list.
    static func rows(mirrors: Any?, links: Any?) -> KeptRows {
        KeptRows(mirrors: (mirrors as? [Any] ?? []).compactMap { $0 as? [String: Any] },
                 zotero: (links as? [Any] ?? []).compactMap { $0 as? [String: Any] })
    }
}

/// What This iPad keeps of other servers: the clones and the Zotero links
/// its own server holds, as the bar's sync button, its panel and the
/// workspace rows' chips read them (docs/dev/ipad.md "Offline use: clones");
/// the desktop's lib/syncPanel.js for its one local server, and the twin of
/// Android's app/Keeping.kt.
///
/// `rows` are the last reading's, read while This iPad's server runs: when
/// it starts running, every 15 s, every 2 s while a round runs or a clone is queued, and when
/// asked (`readNow`, `refresh`). Only a reading for a clone the person asked
/// for signs in (`signIn`, LocalAPI): the others find the rows of whoever
/// the page has signed in there, and none once no one is. Each reading has a number,
/// and only one newer than the last applied applies, so a slower reading
/// that began first never undoes what a later one said; a failed one drops
/// the rows, as the desktop leaves out a server that does not answer, and
/// so does the server stopping. The clones of the last reading (`clones`)
/// and whether This iPad holds a mirror (a clone or a publication) or a
/// Zotero link not detached (`hosts`: its server then starts at launch, as
/// the desktop starts its hosts) are kept between launches. `read` asks the
/// server, signing in when told to, and throws when it could not.
@MainActor
final class Keeping: ObservableObject {
    @Published private(set) var rows = KeptRows.none
    @Published private(set) var clones: [KeptClone]

    /// This iPad holds a mirror, or a Zotero link that is not detached, as last read.
    var hosts: Bool { defaults.bool(forKey: Self.hostsKey) }

    static let clonesKey = "gamma.local.clones"
    static let hostsKey = "gamma.local.hosts"
    private static let idle: UInt64 = 15_000_000_000
    private static let busyWait: UInt64 = 2_000_000_000

    private let defaults: UserDefaults
    private let read: @MainActor (_ signIn: Bool) async throws -> KeptRows
    private var loop: Task<Void, Never>?
    private var waitingIdle = false
    private var started = 0
    private var applied = 0

    init(defaults: UserDefaults, read: @escaping @MainActor (_ signIn: Bool) async throws -> KeptRows) {
        self.defaults = defaults
        self.read = read
        clones = defaults.data(forKey: Self.clonesKey).flatMap { try? JSONDecoder().decode([KeptClone].self, from: $0) } ?? []
    }

    /// The local server's state changed: its rows are read while it runs,
    /// and dropped when it stops.
    func localChanged(running: Bool) {
        if running {
            if loop == nil { poll(now: true) }
            return
        }
        loop?.cancel()
        loop = nil
        waitingIdle = false
        started += 1
        applied = started // a reading of the server before it stopped is no one's
        drop()
    }

    /// Replace a long wait after a clone was made or a panel reading found work.
    private func poll(now: Bool) {
        loop?.cancel()
        waitingIdle = false
        loop = Task { [weak self] in
            guard !Task.isCancelled else { return }
            if now { await self?.tick() }
            while !Task.isCancelled {
                guard let self else { return }
                self.waitingIdle = !Kept.busy(self.rows)
                try? await Task.sleep(nanoseconds: self.waitingIdle ? Keeping.idle : Keeping.busyWait)
                guard !Task.isCancelled else { return }
                self.waitingIdle = false
                await self.tick()
            }
        }
    }

    /// A reading now, its rows applied when no newer reading was; throws when it failed.
    @discardableResult
    func readNow(signIn: Bool = false) async throws -> KeptRows {
        started += 1
        let mine = started
        let got: KeptRows
        do {
            got = try await read(signIn)
        } catch {
            if mine > applied {
                applied = mine
                drop()
            }
            throw error
        }
        if mine > applied {
            applied = mine
            take(got)
            if waitingIdle && Kept.busy(got) { poll(now: false) }
        }
        return got
    }

    /// A reading soon, whatever it finds (after a row's action).
    func refresh() {
        Task { await tick() }
    }

    /// A clone was made, or a clone or a link resumed: This iPad starts at
    /// launch from now on.
    func hosting(_ clone: KeptClone? = nil) {
        defaults.set(true, forKey: Self.hostsKey)
        guard let clone else { return }
        started += 1
        applied = started // a reading begun before creation cannot erase the new clone
        if !clones.contains(where: { $0.workspace == clone.workspace }) {
            clones.append(clone)
            save()
        }
        if loop != nil { poll(now: true) }
    }

    private func tick() async {
        _ = try? await readNow() // a reading that failed is left out, as on the desktop
    }

    private func take(_ got: KeptRows) {
        rows = got
        clones = Kept.clones(of: got.mirrors)
        save()
        // a publication syncs only while its server runs, as a clone does
        let hosts = !got.mirrors.isEmpty || got.zotero.contains(where: { !Kept.detached($0) })
        defaults.set(hosts, forKey: Self.hostsKey)
    }

    private func drop() {
        if !rows.isEmpty { rows = .none }
    }

    private func save() {
        guard let data = try? JSONEncoder().encode(clones) else { return }
        defaults.set(data, forKey: Self.clonesKey)
    }
}
