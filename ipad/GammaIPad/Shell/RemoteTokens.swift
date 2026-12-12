import Foundation

/// A write token of a remote's workspace, made for a clone on This iPad and
/// taken back when no clone came of it (desktop/main.js keepOffline and
/// revokeToken; Clones): asked by the shell itself, with the page's own
/// session there (the web view's cookie for that origin, PageCookies), so it
/// does not hang on what the page shows meanwhile. It names the account the
/// page showed when the clone was asked for (X-Gamma-User: a switch of
/// account since is refused, 409), and follows no redirect. The twin of
/// Android's shell/RemoteTokens.kt.
@MainActor
enum RemoteTokens {
    struct Token {
        let id: String
        let token: String
    }

    /// As the desktop's offline copies' tokens.
    static let expiresInDays = 365

    static func redirected(_ origin: URL) -> String {
        "\(origin.absoluteString) answered with a redirect: Gamma does not send its tokens on to another address."
    }

    static func mint(origin: URL, workspace: String, user: String, name: String) async throws -> Token {
        let body: [String: Any] = ["name": name, "scope": "write", "expires_in_days": expiresInDays]
        let answer = try await send(origin, "POST", "/api/integrations/tokens", workspace, user, body)
        if (300..<400).contains(answer.status) { throw ServerRefused(status: answer.status, message: redirected(origin)) }
        guard answer.ok else { throw ServerRefused(status: answer.status, message: answer.problem) }
        guard let id = answer.json["id"] as? String, !id.isEmpty, let token = answer.json["token"] as? String, !token.isEmpty else {
            throw ServerRefused(status: answer.status, message: "\(origin.absoluteString) answered with no token.")
        }
        return Token(id: id, token: token)
    }

    /// Whether the token went: not when the server could not be reached,
    /// refused, or says it had no such token of the account.
    static func revoke(origin: URL, workspace: String, user: String, id: String) async -> Bool {
        let path = "/api/integrations/tokens/" + ShellAPI.pathPart(id)
        guard let answer = try? await send(origin, "DELETE", path, workspace, user, nil) else { return false }
        return answer.ok && (answer.json["revoked"] as? Bool) != false
    }

    private static func send(_ origin: URL, _ method: String, _ path: String, _ workspace: String, _ user: String,
                             _ body: [String: Any]?) async throws -> ShellAPI.Answer {
        guard let url = URL(string: origin.absoluteString + path) else { throw URLError(.badURL) }
        var headers = ["X-Gamma-Workspace": workspace, "X-Gamma-User": user]
        if let cookie = await PageCookies.header(for: url) { headers["Cookie"] = cookie }
        return try await ShellAPI.send(url, method: method, headers: headers, body: body)
    }
}
