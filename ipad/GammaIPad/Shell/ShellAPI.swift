import Foundation
import WebKit

/// A JSON request the shell makes of a Gamma server by itself, with the
/// page's cookie for that address or none: This iPad's API (LocalAPI) and a
/// remote's tokens (RemoteTokens), for the clones the bar makes (Clones).
/// No redirect is followed: a token or a session goes only to the address it
/// was asked of (docs/dev/https.md "No redirects between Gamma servers").
/// The twin of Android's shell/ShellApi.kt.
enum ShellAPI {
    /// What a path's part keeps as it is: RFC 3986's unreserved characters.
    static let unreserved = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")

    /// `part` of a path, percent-encoded.
    static func pathPart(_ part: String) -> String {
        part.addingPercentEncoding(withAllowedCharacters: unreserved) ?? part
    }

    /// A server's answer: its status, its body and its headers.
    struct Answer {
        let status: Int
        let data: Data
        let headers: [AnyHashable: Any]

        var ok: Bool { (200..<300).contains(status) }

        /// The body as a JSON object, empty when it is none.
        var json: [String: Any] {
            (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        }

        /// What a refusal says: the server's `detail`, else the status.
        var problem: String {
            if let detail = json["detail"] as? String, !detail.isEmpty { return detail }
            return "HTTP \(status)"
        }
    }

    /// Cookies are the page's, passed by hand (PageCookies); none kept here,
    /// nothing cached, and a redirect is answered as it comes.
    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.httpCookieAcceptPolicy = .never
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 30
        return URLSession(configuration: configuration, delegate: NoRedirects(), delegateQueue: nil)
    }()

    /// `method` `url` with `headers`, and `body` as JSON when there is one.
    /// Throws when the server could not be asked or did not answer.
    static func send(_ url: URL, method: String, headers: [String: String] = [:], body: [String: Any]? = nil) async throws -> Answer {
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.httpShouldHandleCookies = false
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        if let body {
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        return Answer(status: http.statusCode, data: data, headers: http.allHeaderFields)
    }
}

/// A redirect is no answer to follow: its 3xx is the answer.
private final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

/// A server answered with a refusal (`status`, its `detail` as the
/// message), where any other error is a request that may or may not have
/// reached it.
struct ServerRefused: LocalizedError {
    let status: Int
    let message: String

    var errorDescription: String? { message }
}

/// The page's web view's cookies (the default data store's, WebShell), which
/// the shell's own requests go with, so they act as the account the page
/// shows there; and the cookies a sign-in the shell made sets, kept there,
/// so the page shares the session.
@MainActor
enum PageCookies {
    private static var store: WKHTTPCookieStore { WKWebsiteDataStore.default().httpCookieStore }

    /// The Cookie header the page's web view sends to `url`, nil when it has none.
    static func header(for url: URL) async -> String? {
        let cookies = await store.allCookies()
        return CookieJar.header(for: url, from: cookies, now: Date())
    }

    /// The cookies `headers`, an answer of `url`, set, into the page's store.
    static func keep(_ headers: [AnyHashable: Any], from url: URL) async {
        var fields: [String: String] = [:]
        for (name, value) in headers {
            if let name = name as? String, let value = value as? String { fields[name] = value }
        }
        for cookie in HTTPCookie.cookies(withResponseHeaderFields: fields, for: url) {
            await store.setCookie(cookie)
        }
    }
}

/// Which cookies a browser sends to an address (RFC 6265 §5.4: the domain,
/// the path, Secure, the expiry; a request the shell makes itself is no
/// cross-site one, so SameSite does not take any away), as one Cookie header,
/// longer paths first, else in the store's order. Pure, so the tests cover it.
enum CookieJar {
    static func header(for url: URL, from cookies: [HTTPCookie], now: Date) -> String? {
        guard let host = url.host?.lowercased() else { return nil }
        let path = url.path.isEmpty ? "/" : url.path
        let secure = url.scheme?.lowercased() == "https"
        let sent = cookies.filter { cookie in
            if let expires = cookie.expiresDate, expires <= now { return false }
            if cookie.isSecure && !secure { return false }
            return domainMatches(host, cookie.domain) && pathMatches(path, cookie.path)
        }
        guard !sent.isEmpty else { return nil }
        let ordered = sent.enumerated().sorted { a, b in
            a.element.path.count == b.element.path.count ? a.offset < b.offset : a.element.path.count > b.element.path.count
        }
        return ordered.map { "\($0.element.name)=\($0.element.value)" }.joined(separator: "; ")
    }

    /// A host-only cookie's domain is the host itself; a domain cookie's (".example.org") its subdomains too.
    static func domainMatches(_ host: String, _ domain: String) -> Bool {
        let domain = domain.lowercased()
        guard domain.hasPrefix(".") else { return host == domain }
        return host == String(domain.dropFirst()) || host.hasSuffix(domain)
    }

    /// "/a" matches "/a", "/a/" and "/a/b", not "/ab".
    static func pathMatches(_ path: String, _ cookiePath: String) -> Bool {
        let base = cookiePath.isEmpty ? "/" : cookiePath
        if path == base { return true }
        guard path.hasPrefix(base) else { return false }
        return base.hasSuffix("/") || path.dropFirst(base.count).first == "/"
    }
}
