import Foundation

/// This iPad's own API as the page's account there (LocalAPI). A refusal the
/// server answered throws ServerRefused; any other error is a request that
/// may or may not have reached it. `signIn`: a 401 signs in with the seeded
/// account and asks again (a clone the person asked for), else it is a refusal.
@MainActor
protocol LocalCalls {
    func get(_ path: String, signIn: Bool) async throws -> [String: Any]
    func post(_ path: String, _ body: [String: Any], signIn: Bool) async throws -> [String: Any]
}

/// A remote's write tokens, with the page's own session there (RemoteTokens).
@MainActor
protocol TokenCalls {
    func mint(origin: URL, workspace: String, user: String, name: String) async throws -> RemoteTokens.Token
    /// Whether it went (false: not reached, refused, or the account had no such token).
    func revoke(origin: URL, workspace: String, user: String, id: String) async -> Bool
}

/// What the bar does with This iPad's clones and Zotero links
/// (docs/dev/ipad.md "Offline use: clones"), as desktop/main.js does with
/// its local servers' (keepOffline, openCopy, openOriginal) and
/// lib/syncPanel.js keepingAction does with a row; the twin of Android's
/// app/Clones.kt. Its requests go through LocalCalls and TokenCalls, so
/// ClonesTests drives it over fakes, as Android's ClonesTest drives the twin.
///
/// A clone (`keepOffline`): one at a time; the workspace's own copy opens
/// instead when This iPad holds one, detached too, as last read and again
/// once its server answers, before any token is made. Otherwise This
/// iPad's server is started, waited for and asked whether a token may go to
/// that address at all (`mayMint`), a write token is minted on the
/// remote with the page's session there, as the account the page showed
/// (TokenCalls), and the clone is made here as the page's account here,
/// signed in with the seeded account when no one is (LocalCalls: only the
/// clone's own calls sign in); the window then moves to it. A refusal of the clone takes the
/// token back (no clone holds it), and a clone of that workspace made
/// meanwhile opens instead; a request that got no answer keeps it while the
/// clone is there, or while nothing says either way.
@MainActor
final class Clones {
    private unowned let model: AppModel
    private let keeping: Keeping
    private let api: LocalCalls
    private let tokens: TokenCalls
    /// This iPad's server started and answering, and the window moved to one
    /// of its workspaces: the app's own (`running`, AppModel.open) unless a
    /// test passes its own, as This iPad's server never starts in a test.
    private let started: (@MainActor () async throws -> Void)?
    private let openLocal: (@MainActor (String) -> Void)?
    /// The rows with an action under way: one at a time each, so a second Resume never follows the first.
    private var acting: Set<String> = []

    /// The name the remote lists the token under, in its Settings → Integrations.
    static let tokenName = "Gamma for iPad offline copy"
    static let openARemote = "Open the server the workspace is on first."
    static let unknownWorkspace = "That workspace is not one of this server's for you."
    static let guest = "A guest account cannot clone a workspace."

    init(model: AppModel, keeping: Keeping, api: LocalCalls, tokens: TokenCalls,
         started: (@MainActor () async throws -> Void)? = nil, openLocal: (@MainActor (String) -> Void)? = nil) {
        self.model = model
        self.keeping = keeping
        self.api = api
        self.tokens = tokens
        self.started = started
        self.openLocal = openLocal
    }

    /// The chrome's `keeping`: a reading now while This iPad's server runs, else the rows as they are.
    func keptRows() async -> [String: Any] {
        if model.local.url != nil { _ = try? await keeping.readNow() }
        return keeping.rows.state
    }

    /// The bar's *clone* on workspace `ws` of the remote shown, whose page is
    /// at `page` and whose server answered /api/session with `session`.
    func keepOffline(_ ws: String, session: [String: Any]?, page: URL?) async throws {
        guard case let .remote(url) = model.current, let origin = Origin(url) else { throw Refusal(Self.openARemote) }
        guard let session, let user = session["user"] as? String, !user.isEmpty, let page, Origin(page) == origin else {
            throw Refusal("Sign in to \(model.saved.name(of: .remote(url))) first.")
        }
        let list = (session["workspaces"] as? [Any] ?? []).compactMap { $0 as? [String: Any] }
        guard let entry = list.first(where: { $0["id"] as? String == ws }) else { throw Refusal(Self.unknownWorkspace) }
        let given = (entry["name"] as? String ?? "").trimmingCharacters(in: .whitespaces)
        let name = given.isEmpty ? "This workspace" : given
        if (session["is_guest"] as? Bool) == true { throw Refusal(Self.guest) }
        if entry["role"] as? String == "viewer" { throw Refusal("You can only view \(name), so it cannot be cloned.") }
        if let of = entry["mirror_of"] as? String, !of.isEmpty { throw Refusal("\(name) is a clone itself.") }
        if let existing = Kept.clone(in: keeping.clones, origin: origin, remoteWs: ws) { return open(existing.workspace) }
        if let other = model.cloning { throw Refusal("Gamma is cloning \(other): one clone at a time.") }
        model.cloning = name
        defer { model.cloning = nil }
        try await make(origin: origin, ws: ws, name: name, user: user)
    }

    /// The bar's *open clone*: This iPad's clone of `ws`, a workspace of the remote shown.
    func openCopy(_ ws: String) throws {
        guard case let .remote(url) = model.current else { throw Refusal(Self.openARemote) }
        guard let clone = Kept.clone(in: keeping.clones, origin: Origin(url), remoteWs: ws) else {
            throw Refusal("This workspace has no clone on this iPad.")
        }
        open(clone.workspace)
    }

    /// The bar's *origin*: the remote workspace clone `ws` of This iPad follows, on that server.
    func openOriginal(_ ws: String) throws {
        guard model.current == .local else { throw Refusal("Open the clone first.") }
        guard let clone = keeping.clones.first(where: { $0.workspace == ws }) else { throw Refusal("This workspace is not a clone.") }
        let followed = URL(string: clone.remoteUrl).flatMap { Origin($0) }
        guard let listed = model.saved.remote(at: followed) else {
            throw Refusal("\(followed?.string ?? clone.remoteUrl) is not one of your servers.")
        }
        model.open(.remote(listed), workspace: clone.remoteWs)
    }

    /// A row of the sync panel (`kind` clone or zotero, its workspace `id` on
    /// `server`, This iPad's): `open`, `pause` (detach), `resume` (relink),
    /// `sync`, and `open-server`, a failed row's fix, which opens the server
    /// it syncs with. A second action on a row under way is dropped.
    func act(kind: String, server: String, id: String, action: String) async throws {
        guard server == Server.local.id, kind == "clone" || kind == "zotero" else { throw Refusal("That is not kept on this iPad.") }
        let rows = kind == "clone" ? keeping.rows.mirrors.filter { !Kept.publication($0) } : keeping.rows.zotero
        guard let row = rows.first(where: { $0["workspace_id"] as? String == id }) else {
            throw Refusal("That no longer syncs with this iPad.")
        }
        let key = "\(kind):\(id)"
        guard acting.insert(key).inserted else { return }
        defer { acting.remove(key) }
        let base = (kind == "clone" ? "/api/mirrors/" : "/api/zotero/links/") + ShellAPI.pathPart(id)
        switch action {
        case "open":
            open(id)
        case "pause":
            _ = try await api.post(base + "/detach", [:], signIn: false)
        case "resume":
            _ = try await api.post(base + "/relink", [:], signIn: false)
            keeping.hosting()
        case "sync":
            _ = try await api.post(base + "/sync", [:], signIn: false)
        case "open-server":
            let syncsWith = (row["remote_url"] as? String).flatMap { URL(string: $0) }.flatMap { Origin($0) }
            guard let listed = model.saved.remote(at: syncsWith) else {
                throw Refusal("\(syncsWith?.string ?? "Its server") is not one of your servers.")
            }
            model.open(.remote(listed))
        default:
            throw Refusal("Gamma for iPad cannot \(action) a \(kind == "clone" ? "clone" : "Zotero link") here.")
        }
        keeping.refresh()
    }

    private func make(origin: Origin, ws: String, name: String, user: String) async throws {
        try await running()
        if let existing = try await cloneHeld(origin, ws) { return open(existing.workspace) }
        guard let remote = URL(string: origin.string) else { throw Refusal(Self.openARemote) }
        try await mayMint(origin)
        let token = try await tokens.mint(origin: remote, workspace: ws, user: user, name: Self.tokenName)
        let clone: KeptClone
        do {
            let made = try await api.post("/api/mirrors", ["remote_url": origin.string, "token": token.token, "name": "\(name) (clone)"],
                                          signIn: true)
            guard let parsed = Kept.clones(of: [made]).first else { throw Refusal("This iPad's server answered with no clone") }
            clone = parsed
        } catch {
            // The local API's 502 is a refusal during the remote check.
            // An unanswered POST can still be running when we read the list.
            let there = try? await cloneHeld(origin, ws)
            if let refusal = error as? ServerRefused,
               refusal.status == 0 || (400...499).contains(refusal.status) || refusal.status == 502 {
                let revoked = await tokens.revoke(origin: remote, workspace: ws, user: user, id: token.id)
                if let there { return open(there.workspace) }
                throw Refusal(said(refusal.message, revoked: revoked, origin: origin))
            }
            if let there { return open(there.workspace) }
            throw uncertain(error.localizedDescription, origin)
        }
        keeping.hosting(clone)
        open(clone.workspace)
    }

    /// This iPad's server asked about `origin` before a token is minted there
    /// (desktop/lib/addresses.js beforeMint): over http:// to a host on the
    /// internet it refuses the clone, and the token would have crossed the
    /// internet in clear by then.
    private func mayMint(_ origin: Origin) async throws {
        let answer = try await api.post("/api/remote-servers/check", ["url": origin.string], signIn: true)
        if let said = answer["refused"] as? String, !said.isEmpty { throw Refusal(said) }
    }

    /// The clone This iPad's server holds of `ws` at `origin` now, detached ones too, signed in as for the clone.
    private func cloneHeld(_ origin: Origin, _ ws: String) async throws -> KeptClone? {
        let rows = try await keeping.readNow(signIn: true)
        return Kept.clone(in: Kept.clones(of: rows.mirrors), origin: origin, remoteWs: ws)
    }

    /// This iPad's server started, and answering.
    private func running() async throws {
        if let started { return try await started() }
        let local = model.local
        switch local.state {
        case .stopped: local.start()
        case .failed: local.restart()
        case .starting, .running: break
        }
        while true {
            switch local.state {
            case .running:
                return
            case let .failed(message):
                throw Refusal("This iPad's server did not start: \(message)")
            case .starting, .stopped:
                try await Task.sleep(nanoseconds: 250_000_000)
            }
        }
    }

    private func open(_ workspace: String) {
        if let openLocal { openLocal(workspace) } else { model.open(.local, workspace: workspace) }
    }

    /// Why no clone came, and of the token minted for it when it could not be taken back.
    private func uncertain(_ why: String, _ origin: Origin) -> Refusal {
        Refusal("\(why). Gamma cannot tell whether the clone was made. Check This iPad before removing “\(Self.tokenName)” in Settings → Integrations on \(origin.host).")
    }

    private func said(_ why: String, revoked: Bool, origin: Origin) -> String {
        let reason = why.trimmingCharacters(in: .whitespaces).isEmpty ? "No clone was made." : why
        return revoked ? reason : "\(reason) \(leftWith(origin))"
    }

    private func leftWith(_ origin: Origin) -> String {
        "A token made for it may be left on \(origin.host): remove “\(Self.tokenName)” in its Settings → Integrations."
    }
}
