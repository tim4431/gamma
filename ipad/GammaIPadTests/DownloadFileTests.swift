import XCTest
@testable import Gamma

final class DownloadFileTests: XCTestCase {
    private let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
    private let blob = URLResponse(url: URL(string: "blob:https://gamma.example/123")!, mimeType: "application/pdf",
                                   expectedContentLength: -1, textEncodingName: nil)

    override func tearDown() {
        try? FileManager.default.removeItem(at: folder)
        super.tearDown()
    }

    private func job(status: Int) throws -> HTTPURLResponse {
        try XCTUnwrap(HTTPURLResponse(url: URL(string: "https://gamma.example/api/jobs/1/download")!,
                                      statusCode: status, httpVersion: nil, headerFields: nil))
    }

    func testSinglePaperAndFolderArchiveAppearOnlyWhenComplete() throws {
        for (response, name, bytes) in [(blob, "论文.pdf", Data("%PDF-1.7".utf8)),
                                        (try job(status: 200), "Two papers.zip", Data([80, 75, 3, 4]))] {
            var item = DownloadFile(keep: true)
            defer { item.discard() }
            let staged = try item.destination(for: response, named: name)
            try bytes.write(to: staged)
            let target = folder.appendingPathComponent(name)
            XCTAssertFalse(FileManager.default.fileExists(atPath: target.path))
            XCTAssertEqual(try item.save(in: folder), target)
            XCTAssertFalse(FileManager.default.fileExists(atPath: staged.deletingLastPathComponent().path))
            item.discard() // cleaning up after sharing must leave the local copy intact
            XCTAssertEqual(try Data(contentsOf: target), bytes)
        }
    }

    func testConcurrentExportsWithTheSameNameKeepBothFiles() throws {
        var first = DownloadFile(keep: true), second = DownloadFile(keep: true)
        defer { first.discard(); second.discard() }
        let name = "Papers.v2.zip"
        try Data([1]).write(to: first.destination(for: job(status: 200), named: name))
        try Data([2]).write(to: second.destination(for: job(status: 200), named: name))
        let original = try second.save(in: folder)
        let duplicate = try first.save(in: folder)
        XCTAssertEqual(original.lastPathComponent, name)
        XCTAssertEqual(duplicate.lastPathComponent, "Papers.v2 (2).zip")
        XCTAssertEqual(try Data(contentsOf: original), Data([2]))
        XCTAssertEqual(try Data(contentsOf: duplicate), Data([1]))
    }

    func testUntrustedNamesStayVisibleAndInsideDownloads() throws {
        for name in ["", ".", "..", "../.hidden/paper.pdf", " .paper.pdf", "a\\b:c.zip"] {
            var item = DownloadFile(keep: true)
            defer { item.discard() }
            try Data([1]).write(to: item.destination(for: blob, named: name))
            let saved = try item.save(in: folder)
            XCTAssertEqual(saved.standardizedFileURL.deletingLastPathComponent(), folder.standardizedFileURL)
            XCTAssertFalse(saved.lastPathComponent.hasPrefix("."))
        }
    }

    func testFailedAndInterruptedDownloadsLeaveNoFile() throws {
        var item = DownloadFile(keep: true)
        XCTAssertThrowsError(try item.destination(for: job(status: 404), named: "Missing.zip"))
        XCTAssertNil(item.file)
        let staged = try item.destination(for: blob, named: "Interrupted.pdf")
        try Data([1]).write(to: staged)
        item.discard()
        XCTAssertFalse(FileManager.default.fileExists(atPath: staged.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: folder.path))
    }

    func testWhenDownloadsIsBlockedTheFileIsStillAvailableToShare() throws {
        var item = DownloadFile(keep: true)
        defer { item.discard() }
        let staged = try item.destination(for: blob, named: "Paper.pdf")
        try Data([1]).write(to: staged)
        try Data([2]).write(to: folder)
        XCTAssertThrowsError(try item.save(in: folder))
        XCTAssertEqual(try Data(contentsOf: staged), Data([1]))
        XCTAssertEqual(try Data(contentsOf: folder), Data([2]))
    }
}
