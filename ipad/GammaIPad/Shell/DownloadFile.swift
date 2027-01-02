import Foundation

/// WebKit writes into a private folder. Only a completed download from
/// Gamma's own page moves into the Downloads folder visible in Files.
struct DownloadFile {
    let keep: Bool
    private let staging = FileManager.default.temporaryDirectory
        .appendingPathComponent("Downloads", isDirectory: true)
        .appendingPathComponent(UUID().uuidString, isDirectory: true)
    private(set) var file: URL?

    mutating func destination(for response: URLResponse, named suggestion: String) throws -> URL {
        // An expired job or session can answer the download link with an
        // error body. Don't save it under the paper's name.
        if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
            throw URLError(.badServerResponse)
        }
        let name = suggestion.components(separatedBy: CharacterSet(charactersIn: "/\\:").union(.controlCharacters))
            .joined(separator: "-").trimmingCharacters(in: .whitespacesAndNewlines.union(CharacterSet(charactersIn: ".")))
        let url = staging.appendingPathComponent(name.isEmpty ? "Download" : name, isDirectory: false)
        try FileManager.default.createDirectory(at: staging, withIntermediateDirectories: true)
        file = url
        return url
    }

    /// Repeated exports may finish in either order. Move without replacing
    /// an existing file, and number a duplicate before its extension.
    func save(in folder: URL = URL.documentsDirectory.appendingPathComponent("Downloads", isDirectory: true)) throws -> URL {
        guard let file else { throw CocoaError(.fileNoSuchFile) }
        let manager = FileManager.default
        try manager.createDirectory(at: folder, withIntermediateDirectories: true)
        let stem = file.deletingPathExtension().lastPathComponent
        let ext = file.pathExtension.isEmpty ? "" : "." + file.pathExtension
        var number = 1
        while true {
            let suffix = number == 1 ? "" : " (\(number))"
            let destination = folder.appendingPathComponent(stem + suffix + ext, isDirectory: false)
            do {
                try manager.moveItem(at: file, to: destination)
                discard()
                return destination
            } catch CocoaError.fileWriteFileExists {
                number += 1
            }
        }
    }

    func discard() {
        try? FileManager.default.removeItem(at: staging)
    }
}
