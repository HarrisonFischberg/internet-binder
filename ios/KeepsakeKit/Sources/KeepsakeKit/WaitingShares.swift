import Foundation
import GRDB

/// Saved first, read after. A link shared from another app is written to the library as soon as the shared
/// code is ready, and the same save is completed when its page has been read. iOS can stop the share sheet
/// at any moment (memory, a swipe to another app); before this, a share whose page was still being read was
/// lost. What is still to be read is kept in this device's settings, never on the save and never in iCloud
/// (ios-bridge.js `waiting`), and the app finishes whatever the sheet couldn't (`finishWaiting`).

/// What was shared, kept as it is needed to read its page, now or when the app next opens.
public struct SharedLink: @unchecked Sendable {   // `page` is JSON: strings, numbers, arrays and dictionaries, never changed
    public let evidence: ShareEvidence
    /// Safari's reading of the page itself (ShareExtract.js), when it was shared from Safari.
    let page: [String: Any]?

    public init(_ evidence: ShareEvidence) {
        self.evidence = evidence
        page = nil
    }

    public init(page: [String: Any]) {
        self.page = page
        evidence = ShareEvidence(explicitURL: (page["canonicalUrl"] as? String) ?? (page["url"] as? String), title: nil, fragments: [])
    }

    /// As `waiting.begin` stored it.
    init(json: [String: Any]) {
        if let page = json["page"] as? [String: Any] {
            self.init(page: page)
        } else {
            self.init(ShareEvidence(explicitURL: json["url"] as? String, title: json["title"] as? String, fragments: [json["text"] as? String].compactMap { $0 }))
        }
    }

    var json: [String: Any] {
        if let page { return ["page": page] }
        var out: [String: Any] = [:]
        if let url = evidence.url { out["url"] = url }
        if let title = evidence.title { out["title"] = title }
        if let text = evidence.text { out["text"] = text }
        return out
    }

    /// What there is to save before anything is read.
    var bare: [String: Any] {
        page ?? Library.sharedProduct(url: evidence.url, title: evidence.title, text: evidence.text)
    }

    /// Its own tags said little (a TikTok or Reddit post in Safari), so its site's public data is read too.
    static func saysLittle(_ page: [String: Any]) -> Bool { ((page["description"] as? String) ?? "").count < 40 }

    /// There is a page to ask for (Settings may still say not to: `Library.readsPage`).
    var hasPage: Bool {
        guard let url = evidence.url else { return false }
        if XPost.isPost(url) { return true }
        if let page { return Self.saysLittle(page) && LinkReader.canRead(url) }
        return InstagramPage.isPost(url) || LinkReader.canRead(url)
    }
}

/// A shared link with what its page said, ready for the shared code.
public struct ReadShare: @unchecked Sendable {   // JSON values only
    public var product: [String: Any]
    /// Nobody answered (no connection, or the site was too busy), so reading it again later may work. False
    /// when the site did answer, even to say there is nothing there, and when the read was stopped on purpose.
    public let unanswered: Bool
    /// Only what was shared is known: reading is off, nothing came back, or it was stopped.
    public var sharedOnly: Bool {
        let status = (product["igRead"] ?? product["xRead"] ?? product["linkRead"]) as? String
        return status == "off" || status == "none"
    }
}

/// Notices whether anything went unanswered, for whoever reads through it.
final class WatchedTransport: PageTransport, @unchecked Sendable {
    private let base: NetworkTransport
    private let lock = NSLock()
    private var missed = false

    init(_ base: NetworkTransport) { self.base = base }

    var unanswered: Bool { lock.withLock { missed } }

    private func watch<T>(_ answer: () async throws -> T, status: (T) -> Int?) async throws -> T {
        do {
            let value = try await answer()
            if let code = status(value), code == 429 || code >= 500 { miss() }
            return value
        } catch {
            if !(error is CancellationError), (error as? URLError)?.code != .cancelled { miss() }
            throw error
        }
    }

    private func miss() { lock.withLock { missed = true } }

    func send(_ request: URLRequest) async throws -> (status: Int, body: Data) {
        try await watch({ try await base.send(request) }, status: { $0.status })
    }

    func send(_ request: URLRequest, limit: Int) async throws -> (status: Int, body: Data)? {
        try await watch({ try await base.send(request, limit: limit) }, status: { $0?.status })
    }

    func page(_ request: URLRequest, limit: Int) async throws -> (status: Int, body: Data, url: URL?)? {
        guard let pages = base as? PageTransport else {
            guard let answer = try await send(request, limit: limit) else { return nil }
            return (answer.status, answer.body, nil)
        }
        return try await watch({ try await pages.page(request, limit: limit) }, status: { $0?.status })
    }
}

extension Library {
    /// Whether Settings lets a link's page be read (Read posts you share, for Instagram and for X; Read links
    /// you share). Straight from SQLite, so nothing here waits for the shared code to load.
    func mayRead(_ url: String?) -> Bool {
        let stored = (try? database.settings([RecordDatabase.settingsKey]))?[RecordDatabase.settingsKey] as? [String: Any] ?? [:]
        func on(_ group: String, _ key: String) -> Bool { (stored[group] as? [String: Any])?[key] as? Bool != false }
        if InstagramPage.isPost(url) { return on("instagram", "readPostDetails") }
        if XPost.isPost(url) { return on("x", "readPostDetails") }
        return on("links", "readShared")
    }

    /// This share is saved in two steps: there is a page to read and Settings allows it.
    public func readsPage(_ share: SharedLink) -> Bool { share.hasPage && mayRead(share.evidence.url) }

    /// An Instagram post can be asked for while the shared code is still loading (every other link needs it to
    /// say what to ask for). Not one that is already in the library: a duplicate never touches the network.
    public func canReadAtOnce(_ share: SharedLink) -> Bool {
        guard share.page == nil, let url = share.evidence.url, let key = InstagramPage.urlKey(url), readsPage(share) else { return false }
        return (try? database.hasLiveItem(urlKey: key)) == false
    }

    /// Reads the shared link's page. Cancel the task to stop: it then answers with what was shared.
    public func startReading(_ share: SharedLink, transport: NetworkTransport = URLSessionTransport()) -> Task<ReadShare, Never> {
        Task(priority: .userInitiated) { await readShared(share, transport: transport) }
    }

    public func readShared(_ share: SharedLink, transport: NetworkTransport = URLSessionTransport()) async -> ReadShare {
        let watched = WatchedTransport(transport)
        var product: [String: Any]
        if let page = share.page {
            // A post on X opened in Safari: X's page has no text until its script runs, so its embed data is read too.
            product = await withXPost(page, transport: watched)
            if product["xBundle"] == nil, SharedLink.saysLittle(product) { product = await withLinkRead(product, transport: watched) }
        } else {
            product = await sharedProduct(evidence: share.evidence, transport: watched)
        }
        let nothing = (product["igRead"] ?? product["xRead"] ?? product["linkRead"]) as? String == "none"
        return ReadShare(product: product, unanswered: nothing && watched.unanswered && !Task.isCancelled)
    }

    /// Saves the bare link now, to be completed by `finish`. Or says which save it duplicates.
    public func begin(_ share: SharedLink, source: String = "share-sheet") async throws -> CaptureResult {
        try await prepare()
        return try captureResult(try await core.call("waiting.begin", [share.bare, ["source": source, "instant": true], share.json]))
    }

    /// Completes a save made by `begin` with what its page said. nil: it was undone or deleted meanwhile, and
    /// stays that way. `duplicateOf`: the link led to a post already saved, and that one is left.
    public func finish(_ id: String, with read: ReadShare) async throws -> CaptureResult? {
        guard let r = try await core.call("waiting.finish", [id, read.product]) as? [String: Any] else { return nil }
        if r["gone"] as? Bool == true { return nil }
        return try captureResult(r)
    }

    /// Leaves a save whose page nobody answered for (`ReadShare.unanswered`) to be read again later, by the
    /// app. False when it has had its tries: `finish` it with what there is.
    public func readLater(_ id: String) async -> Bool {
        ((try? await core.call("waiting.again", [id])) as? Bool) ?? true
    }

    /// Finishes saves whose page was never read (iOS stopped the share sheet, or there was no connection).
    /// The app calls it when it opens and when it comes back: a few each time, newest first, one after the
    /// other. Returns how many it finished.
    @discardableResult
    public func finishWaiting(limit: Int = 4, transport: NetworkTransport = URLSessionTransport()) async -> Int {
        guard (try? await prepare()) != nil else { return 0 }
        var finished = 0
        for _ in 0..<limit {
            guard let next = (try? await core.call("waiting.claim")) as? [String: Any], let id = next["id"] as? String else { break }
            let share = SharedLink(json: next["share"] as? [String: Any] ?? [:])
            // It has had all its tries (one of them stopped the app or the sheet): kept as the link says.
            let read = next["last"] as? Bool == true ? ReadShare(product: share.bare, unanswered: false) : await readShared(share, transport: transport)
            // Most likely there is no connection: the rest would fail the same way, so they keep their tries.
            if read.unanswered, await readLater(id) { break }
            if (try? await finish(id, with: read)) != nil { finished += 1 }
        }
        return finished
    }

    /// Seconds until the next waiting save is due; nil when nothing waits.
    public func nextWaiting() async -> TimeInterval? {
        guard let ms = (try? await core.call("waiting.soon")) as? NSNumber, ms.doubleValue >= 0 else { return nil }
        return ms.doubleValue / 1000
    }
}

extension RecordDatabase {
    /// A save outside the Trash has this address (`urlKey`, url.js normalizeUrl).
    func hasLiveItem(urlKey: String) throws -> Bool {
        try pool.read { db in
            try Bool.fetchOne(db, sql: "SELECT EXISTS (SELECT 1 FROM item WHERE urlKey = ? AND deletedAt IS NULL)", arguments: [urlKey]) ?? false
        }
    }

    /// A setting exactly as stored, for `swapBoth`.
    func settingText(_ key: String) throws -> String? {
        try pool.read { db in try String.fetchOne(db, sql: "SELECT value FROM setting WHERE key = ?", arguments: [key]) }
    }

    /// Settings whose key starts with `prefix`, as [key, value] pairs, values as stored.
    func settingTexts(prefix: String) throws -> [[String]] {
        try pool.read { db in
            try Row.fetchAll(db, sql: "SELECT key, value FROM setting WHERE substr(key, 1, ?) = ?", arguments: [prefix.count, prefix])
                .map { [$0["key"] as String, $0["value"] as String] }
        }
    }

    /// `swap` for saves and device settings together: everything lands in one transaction, or nothing does.
    /// False when a save or a setting is no longer what was read (the app and the Share Extension can both be
    /// at work on one save). Takes the write lock first, so the comparison can't go stale before the write.
    func swapBoth(items: [(key: String, expected: String?, next: String?, fact: String?)], settings: [(key: String, expected: String?, next: String?)]) throws -> Bool {
        let s = try spec("items")
        var landed = false
        try pool.writeInTransaction(.immediate) { db in
            for op in items {
                let current = try String.fetchOne(db, sql: "SELECT body FROM item WHERE key = ?", arguments: [op.key])
                if current != op.expected { return .rollback }
            }
            for op in settings {
                let current = try String.fetchOne(db, sql: "SELECT value FROM setting WHERE key = ?", arguments: [op.key])
                if current != op.expected { return .rollback }
            }
            for op in items {
                if let next = op.next { try upsert(db, s, store: "items", body: next, fact: op.fact) } else { try delete(db, s, store: "items", key: op.key) }
            }
            for op in settings {
                if let next = op.next { try db.execute(sql: "INSERT OR REPLACE INTO setting (key, value) VALUES (?, ?)", arguments: [op.key, next]) }
                else { try db.execute(sql: "DELETE FROM setting WHERE key = ?", arguments: [op.key]) }
            }
            landed = true
            return .commit
        }
        if landed, !items.isEmpty { wroteLocally() }
        return landed
    }
}
