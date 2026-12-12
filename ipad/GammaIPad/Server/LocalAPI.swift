import Foundation

/// This iPad's own API, asked by the shell as the page's account there: the
/// web view's cookie for This iPad's address. A call made for a clone the
/// person asked for (`signIn`) signs in with the seeded account when no one
/// is (WebShell's silent sign-in, made here), the session's cookie then kept
/// in the web view's store, so the page and the shell stay the same account
/// (desktop/main.js signIn); any other answers a 401 with a refusal, so a
/// reading never signs back in a person who signed out. So the clones and
/// Zotero links the bar's sync panel lists are the ones the page shows
/// there, and a clone the bar makes (Clones) is that account's. The twin of
/// Android's server/LocalApi.kt.
@MainActor
final class LocalAPI: LocalCalls {
    private let local: LocalServer

    static let notRunning = "This iPad's server is not running."
    static let notSignedIn = "No one is signed in to This iPad: open it and sign in, then try again."
    static let noPassword = "This iPad keeps no password for its account, so Gamma cannot sign in there by itself: "
        + "open This iPad and sign in, then try again."

    init(local: LocalServer) {
        self.local = local
    }

    func get(_ path: String, signIn: Bool = false) async throws -> [String: Any] {
        try await call("GET", path, nil, signIn: signIn)
    }

    func post(_ path: String, _ body: [String: Any] = [:], signIn: Bool = false) async throws -> [String: Any] {
        try await call("POST", path, body, signIn: signIn)
    }

    private func call(_ method: String, _ path: String, _ body: [String: Any]?, signIn: Bool) async throws -> [String: Any] {
        guard let server = local.url else { throw ServerRefused(status: 0, message: Self.notRunning) }
        var answer = try await send(server, method, path, body)
        if answer.status == 401 {
            guard signIn else { throw ServerRefused(status: 401, message: Self.notSignedIn) }
            guard let login = local.login else { throw ServerRefused(status: 401, message: Self.noPassword) }
            try await signInSeeded(server, login)
            answer = try await send(server, method, path, body)
        }
        guard answer.ok else { throw ServerRefused(status: answer.status, message: answer.problem) }
        return answer.json
    }

    private func send(_ server: URL, _ method: String, _ path: String, _ body: [String: Any]?) async throws -> ShellAPI.Answer {
        guard let url = URL(string: server.absoluteString + path) else { throw ServerRefused(status: 0, message: Self.notRunning) }
        var headers: [String: String] = [:]
        if let cookie = await PageCookies.header(for: url) { headers["Cookie"] = cookie }
        return try await ShellAPI.send(url, method: method, headers: headers, body: body)
    }

    /// The seeded account signed in, its session's cookie into the page's store.
    private func signInSeeded(_ server: URL, _ login: LocalLogin) async throws {
        guard let url = URL(string: server.absoluteString + "/api/login") else { return }
        let answer = try await ShellAPI.send(url, method: "POST", body: ["username": login.username, "password": login.password])
        guard answer.ok else { throw ServerRefused(status: answer.status, message: answer.problem) }
        await PageCookies.keep(answer.headers, from: url)
    }
}
