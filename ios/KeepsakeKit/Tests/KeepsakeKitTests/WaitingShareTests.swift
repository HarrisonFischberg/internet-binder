import Foundation
import Testing
@testable import KeepsakeKit

/// Saved first, read after (WaitingShares.swift). What the two steps make of each kind of link is checked in
/// tests/share-save.test.mjs on the same bundle; these check the Swift around it.
extension CaptureTests {
    private static let reel = "https://www.instagram.com/miachen/reel/AbCdEf12345/?igsh=xyz"
    private static let recipePage = """
        <html><head><title>Instagram</title>
        <meta property="og:image" content="https://scontent.cdninstagram.com/v/pasta.jpg" />
        <meta property="og:description" content="1,204 likes, 33 comments - miachen on October 11, 2026: &quot;Brown butter pasta&#10;&#10;Ingredients&#10;- 350 g rigatoni&#10;- 90 g butter&#10;- 12 sage leaves&#10;&#10;Method&#10;1. Boil the pasta.&#10;2. Brown the butter.&quot;. " />
        </head><body></body></html>
        """

    private func shared(_ url: String, title: String? = nil) -> SharedLink {
        SharedLink(ShareEvidence(explicitURL: url, title: title, fragments: []))
    }

    /// Counts what is asked for; answers with `status`, or throws like a phone with no connection.
    private final class Site: NetworkTransport, @unchecked Sendable {
        private let lock = NSLock()
        private var count = 0
        let status: Int?
        init(_ status: Int?) { self.status = status }
        var asked: Int { lock.withLock { count } }
        func send(_ request: URLRequest) async throws -> (status: Int, body: Data) {
            lock.withLock { count += 1 }
            guard let status else { throw URLError(.notConnectedToInternet) }
            return (status, Data("{}".utf8))
        }
    }

    /// Every waiting save is due, as if the time had passed.
    private func pass(_ lib: Library) throws {
        for pair in try lib.database.settingTexts(prefix: "keepsake_ios_waiting:") {
            var note = try json(Data(pair[1].utf8))
            note["next"] = 0
            let text = String(decoding: try JSONSerialization.data(withJSONObject: note), as: UTF8.self)
            #expect(try lib.database.swapBoth(items: [], settings: [(key: pair[0], expected: pair[1], next: text)]))
        }
    }

    @Test func theLinkIsSavedBeforeItsPageIsRead() async throws {
        let lib = try library()
        let link = shared(Self.reel)
        #expect(lib.readsPage(link) && lib.canReadAtOnce(link))
        let bare = try #require(try await lib.begin(link).save)
        #expect(try lib.saves().map(\.id) == [bare.id])
        #expect(!bare.isFinishing)
        let read = await lib.readShared(link, transport: PostPage(html: Self.recipePage))
        #expect(!read.sharedOnly && !read.unanswered)
        let done = try #require(try await lib.finish(bare.id, with: read)?.save)
        #expect(done.id == bare.id)
        #expect(done.kind == "recipe")
        #expect(done.instagram?.caption?.hasSuffix("Brown the butter.") == true)
        #expect(try lib.saves().count == 1)
        #expect(await lib.nextWaiting() == nil)
        // The same save as one step makes.
        let other = try library()
        let once = try #require(try await other.capture(product: read.product).save)
        #expect(once.title == done.title && once.fact == done.fact && once.details == done.details && once.image == done.image)
    }

    @Test func aLinkAlreadySavedAsksForNothing() async throws {
        let lib = try library()
        let first = try #require(try await lib.begin(shared(Self.reel)).save)
        let again = shared("https://instagram.com/reels/AbCdEf12345/")
        #expect(!lib.canReadAtOnce(again))
        #expect(try await lib.begin(again).duplicateOf?.id == first.id)
        try await lib.undoSave(first.id)
        #expect(lib.canReadAtOnce(again))
    }

    /// The key looked up before the shared code is there is the one it saves under.
    @Test func instagramKeysMatchTheSharedCode() async throws {
        let core = try library().core
        for url in [Self.reel, "https://www.instagram.com/p/C0ffee_1-3/", "https://instagram.com/reels/AbCdEf12345", "http://m.instagram.com/p/AbCdEf12345/?img_index=2",
                    "https://www.instagram.com/mia.chen/p/AbCdEf12345/", "https://www.instagram.com/reel/AbCdEf12345/extra/"] {
            let key = try await core.call("KeepsakeCore.url.normalizeUrl", [url]) as? String
            #expect(InstagramPage.urlKey(url) == key, "\(url)")
        }
        #expect(InstagramPage.urlKey("https://www.instagram.com/tv/AbCdEf12345/") == nil)
        #expect(InstagramPage.urlKey("https://www.instagram.com/miachen/") == nil)
    }

    @Test func theAppFinishesWhatTheSheetCouldNot() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("keepsake-waiting-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let path = dir.appendingPathComponent("library.sqlite").path
        let id: String
        do {
            // The sheet, stopped with the read still going.
            let sheet = try Library(path: path, secrets: MemorySecrets(), tidy: false)
            id = try #require(try await sheet.begin(shared(Self.reel)).save?.id)
        }
        let app = try Library(path: path, secrets: MemorySecrets(), tidy: false)
        let page = PostPage(html: Self.recipePage)
        #expect(await app.finishWaiting(transport: page) == 0, "still the sheet's to read")
        let wait = try #require(await app.nextWaiting())
        #expect(wait > 1)
        try pass(app)
        #expect(await app.finishWaiting(transport: page) == 1)
        #expect(try app.save(id)?.kind == "recipe")
        #expect(await app.finishWaiting(transport: page) == 0)
        #expect(await app.nextWaiting() == nil)
    }

    @Test func noConnectionWaitsAndAnAnswerEndsIt() async throws {
        let lib = try library()
        let link = shared(Self.reel)
        let id = try #require(try await lib.begin(link).save?.id)
        let offline = Site(nil)
        let read = await lib.readShared(link, transport: offline)
        #expect(read.unanswered && read.sharedOnly)
        #expect(await lib.readLater(id))
        try pass(lib)
        #expect(await lib.finishWaiting(transport: offline) == 0)
        #expect(offline.asked == 2)
        // Deleted or private: the site answered, so it is finished with the link alone and never asked again.
        try pass(lib)
        let gone = Site(404)
        #expect(await lib.finishWaiting(transport: gone) == 1)
        try pass(lib)
        #expect(await lib.finishWaiting(transport: gone) == 0)
        #expect(gone.asked == 1)
        #expect(try lib.saves().map(\.id) == [id])
    }

    @Test func undoneSavesNeverComeBack() async throws {
        let lib = try library()
        let link = shared(Self.reel)
        let id = try #require(try await lib.begin(link).save?.id)
        try await lib.undoSave(id)
        let read = await lib.readShared(link, transport: PostPage(html: Self.recipePage))
        let kept = try await lib.finish(id, with: read)
        #expect(kept?.save?.id == nil && kept?.duplicateOf?.id == nil)
        #expect(try lib.isEmpty())
        #expect(await lib.nextWaiting() == nil)
    }

    /// Turned off after the share: the app finishes it without asking anyone.
    @Test func settingsAreHonouredBothTimes() async throws {
        let lib = try library()
        let x = shared("https://x.com/miachen/status/1851234567890123456"), page = shared("https://food.example/lasagna")
        for link in [shared(Self.reel), x, page] { _ = try await lib.begin(link) }
        try await lib.updateSettings(["instagram": ["readPostDetails": false], "x": ["readPostDetails": false], "links": ["readShared": false]])
        for link in [shared(Self.reel), x, page] { #expect(!lib.readsPage(link) && !lib.canReadAtOnce(link)) }
        try pass(lib)
        let site = Site(200)
        #expect(await lib.finishWaiting(transport: site) == 3)
        #expect(site.asked == 0)
    }

    @Test func aStoppedReadIsNotTriedAgain() async throws {
        struct Slow: NetworkTransport {
            func send(_ request: URLRequest) async throws -> (status: Int, body: Data) {
                try await Task.sleep(for: .seconds(60))
                return (200, Data())
            }
        }
        let task = try library().startReading(shared(Self.reel, title: "Shared"), transport: Slow())
        task.cancel()
        let read = await task.value
        #expect(read.sharedOnly && !read.unanswered)
    }
}

/// Answers from memory, in pieces: host "big" sends more than was asked for, "stuck" never finishes.
private final class PiecesProtocol: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        guard let url = request.url, let response = HTTPURLResponse(url: url, statusCode: 203, httpVersion: "HTTP/1.1", headerFields: nil) else { return }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        for piece in ["one ", "two ", "three"] { client?.urlProtocol(self, didLoad: Data(piece.utf8)) }
        if url.host() == "big.example" { client?.urlProtocol(self, didLoad: Data(count: 5000)) }
        if url.host() != "stuck.example" { client?.urlProtocolDidFinishLoading(self) }
    }
}

@Suite("Reading a page in pieces")
struct BodyReaderTests {
    private func read(_ host: String, limit: Int = 1000) async throws -> BodyReader.Answer? {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [PiecesProtocol.self]
        let bodies = BodyReader()
        let session = URLSession(configuration: config, delegate: bodies, delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        return try await bodies.read(session.dataTask(with: URL(string: "https://\(host)/page")!), limit: limit)
    }

    @Test func piecesAreJoined() async throws {
        let answer = try #require(try await read("small.example"))
        #expect(answer.status == 203)
        #expect(String(decoding: answer.body, as: UTF8.self) == "one two three")
        #expect(answer.url?.host() == "small.example")
    }

    @Test func aBodyPastTheLimitIsDropped() async throws {
        let big = try await read("big.example"), fits = try await read("small.example", limit: 13), over = try await read("small.example", limit: 12)
        #expect(big?.body == nil)
        #expect(fits?.body.count == 13)
        #expect(over?.body == nil)
    }

    @Test(.timeLimit(.minutes(1))) func cancellingEndsTheWait() async throws {
        let task = Task { try await read("stuck.example")?.body }
        try await Task.sleep(for: .milliseconds(100))
        task.cancel()
        await #expect(throws: URLError.self) { try await task.value }
        let early = Task { try await read("stuck.example")?.body }
        early.cancel()
        await #expect(throws: URLError.self) { try await early.value }
    }
}
