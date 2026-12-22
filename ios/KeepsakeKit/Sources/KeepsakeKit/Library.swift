import Foundation
import GRDB
import os

/// One save as the screens need it. Decoded from the stored record (the shared schema), so it never
/// drifts from what Chrome writes; unknown fields are simply not read here.
public struct Save: Identifiable, Hashable, Sendable, Decodable {
    public let id: String
    public let kind: String
    public let title: String
    public let host: String?
    public let retailer: String?
    public let url: String?
    public let image: String?
    public let note: String?
    public let price: Double?
    public let currency: String?
    public let collectionId: String?
    public let favorite: Bool?
    public let purchased: Bool?
    public let status: String?
    public let captureState: String?
    public let needsReview: Bool?
    public let userFields: [String]?
    public let categorizationSource: String?
    /// Brought in by an import and not read by your AI provider yet: waits for Run AI on imported saves.
    public let needsAi: Bool?
    public let createdAt: String?
    public let deletedAt: String?
    public let openedAt: String?
    public let description: String?
    public let details: JSONValue?
    public let topics: [String]?
    /// What an Instagram post said (Chrome's item.instagram): its caption, creator and date.
    public let instagram: Instagram?
    public struct Instagram: Hashable, Sendable, Decodable {
        public let caption: String?
        public let creator: String?
        public let postedAt: String?
        public let location: String?
    }
    /// The one fact that matters for this kind ("9 ingredients · 25 min"), from Chrome's keyFact.
    public var fact: String?
    /// Places Fix with AI found but couldn't tell apart (placeResolve.js placeChoices): you pick one.
    public let placeChoices: [PlaceChoice]?
    public struct PlaceChoice: Hashable, Sendable, Decodable {
        public let name: String
        public let address: String?
        public let locality: String?
        public let region: String?
        public let url: String?
        /// "openstreetmap" or "web".
        public let source: String?
        /// What agreed with it: "openstreetmap", "cited-page", "post".
        public let confirmedBy: [String]?
        public let why: String?
    }

    public var isFinishing: Bool { captureState == "pending" }

    /// Lists read saves without the pictures stored inside them (`Library.listBody`): `image` is then this
    /// prefix and the picture's length, and `Library.picture(_:)` reads the picture itself.
    public static let storedPicturePrefix = "data:image/stored;"
    public var hasStoredPicture: Bool { image?.hasPrefix(Self.storedPicturePrefix) == true }

    /// Chrome stores "no image" as an empty string.
    public var hasImage: Bool { !(image ?? "").isEmpty }

    /// Every kind but products and links has its own Lifestyle view (kinds.js hasOwnView).
    public var hasOwnView: Bool { kind != "product" && kind != "link" }

    /// Filed by the sorter or your AI, not by you (filing.js filedByYou) and not waiting in Review: "Not this kind" applies.
    public var autoFiled: Bool {
        !needsCollection && categorizationSource != "manual" && userFields?.contains("kind") != true && userFields?.contains("collectionId") != true
    }

    /// In Review (kinds.js needsCollection): no collection, and no Lifestyle view of its own.
    public var needsCollection: Bool { (collectionId ?? "").isEmpty && !hasOwnView }
}

public struct SaveCollection: Identifiable, Hashable, Sendable, Decodable {
    public let id: String
    public let name: String
    public let pinned: Bool?
    public let sortOrder: Double?
    /// Words that file a save here (the categorizer reads them).
    public let keywords: [String]?
    public let description: String?
}

/// The library for the app, the Share Extension and the widgets.
/// Reads go straight to SQLite (fast, observable); every write goes through the shared store, so
/// sorting, duplicates, learning and the Trash follow Chrome's rules exactly.
public final class Library: @unchecked Sendable {
    public let core: KeepsakeCore
    public var database: RecordDatabase { core.database }
    private let ready: Task<Void, Error>
    /// The housekeeping that follows `ready` when `tidy` is on. Nothing waits for it but `tidied()`.
    private let tidying: Task<Void, Never>

    /// `tidy` empties old Trash, fills in missing card facts and (once) teaches the sorter from what's
    /// filed when the library opens. All read across the whole library, so the Share Extension and the
    /// widgets pass false: they get far less memory than the app, and a big library got the share sheet
    /// shut down the moment it opened.
    public init(path: String? = nil, secrets: SecretStore = KeychainSecrets(), transport: NetworkTransport = URLSessionTransport(), tidy: Bool = true) throws {
        let db = try RecordDatabase(path: path ?? RecordDatabase.defaultPath(), secrets: secrets)
        let core = try KeepsakeCore(database: db, transport: transport)
        self.core = core
        let ready = Task { _ = try await core.call("store.init") }
        self.ready = ready
        // Housekeeping runs after the store is ready and never holds a screen up: on a big library the
        // one-time Wish List repair took long enough that the Wish List sat blank while it ran. A step
        // that fails is tried again at the next launch and stops nothing else.
        tidying = Task {
            guard tidy, (try? await ready.value) != nil else { return }
            // Saves in the Trash for more than 30 days go for good (Chrome does this when the dashboard opens).
            _ = try? await core.call("store.purgeTrash")
            _ = try? await core.call("backfillFacts")
            // Once: the saves you'd already filed teach the sorter (store.learnFromLibrary).
            _ = try? await core.call("store.learnFromLibrary")
            // Once: posts wrongly made products, which you took off the Wish List, are posts again.
            _ = try? await core.call("undoWishStamps")
            // Once: saves written with their cover picture twice keep it once (RecordDatabase.packStoredPictures).
            _ = try? db.packStoredPictures()
        }
    }

    /// Waits for the store's first-run setup (default collections, migrations).
    public func prepare() async throws { try await ready.value }

    /// Waits for the housekeeping that follows opening (old Trash, card facts, one-time repairs). Screens
    /// never wait for this; tests that look at its results do.
    public func tidied() async { await tidying.value }

    /// Gives back the memory finished work left behind (KeepsakeCore.trim).
    public func trim() { core.trim() }

    // MARK: reads

    public func saves(trash: Bool = false) throws -> [Save] {
        let kept = self.kept
        return try database.pool.read { db in try trash ? Self.fetchSaves(db, trash: true) : Self.liveSaves(db, kept: kept) }
    }

    /// Every save not in the Trash as last decoded for `saves()` or `observeSaves()`, and the revision it was
    /// read at. Empty until one of those is asked, which the Share Extension and the widgets never do.
    private let kept = OSAllocatedUnfairLock<Listed?>(initialState: nil)

    struct Listed: Sendable {
        let revision: Int
        let saves: [Save]
        /// Saves whose body couldn't be decoded: left out of `saves`, as `decodeRows` leaves them out.
        let unreadable: Set<String>
    }

    /// `fetchSaves(trash: false)`, decoding only the saves that changed since the list was last read
    /// (RecordDatabase.itemChanges). The list is worked out from one snapshot of the database and the lock is
    /// held only to take or leave it, so two reads at once are each right and the newer one is kept.
    static func liveSaves(_ db: Database, kept: OSAllocatedUnfairLock<Listed?>) throws -> [Save] {
        let last = kept.withLock { $0 }
        let next: Listed
        switch try RecordDatabase.itemChanges(db, since: last?.revision ?? -1) {
        case .unchanged:
            return last?.saves ?? []
        case .all(let revision):
            next = try readAll(db, revision: revision)
        case .changed(let revision, let order):
            next = try last.flatMap { try patch(db, $0, revision: revision, order: order) } ?? readAll(db, revision: revision)
        }
        // Lower than the kept one: an older snapshot, or another database underneath. Read whole next time.
        kept.withLock { if ($0?.revision ?? -1) <= next.revision { $0 = next } else { $0 = nil } }
        return next.saves
    }

    private static func readAll(_ db: Database, revision: Int) throws -> Listed {
        let rows = try Row.fetchAll(db, sql: "SELECT key, \(listBody) AS body, fact FROM item WHERE deletedAt IS NULL \(RecordDatabase.listOrder)")
        let read = decodeKeyed(rows)
        return Listed(revision: revision, saves: read.compactMap { $0.save }, unreadable: Set(read.filter { $0.save == nil }.map { $0.key }))
    }

    /// `last` with the saves changed since read again and everything in `order`. Nil if a save in `order` is in
    /// neither, which would mean the change log missed a write: the caller then reads them all.
    private static func patch(_ db: Database, _ last: Listed, revision: Int, order: [String]) throws -> Listed? {
        let rows = try Row.fetchAll(db, sql: "SELECT item.key AS key, \(listBody) AS body, fact \(RecordDatabase.changedItems)", arguments: [last.revision])
        let changed = Dictionary(decodeKeyed(rows).map { ($0.key, $0.save) }, uniquingKeysWith: { a, _ in a })
        let at = Dictionary(last.saves.enumerated().map { ($0.element.id, $0.offset) }, uniquingKeysWith: { a, _ in a })
        var saves: [Save] = []
        saves.reserveCapacity(order.count)
        var unreadable = Set<String>()
        for key in order {
            if let read = changed[key] {
                if let save = read { saves.append(save) } else { unreadable.insert(key) }
            } else if let i = at[key] {
                saves.append(last.saves[i])
            } else if last.unreadable.contains(key) {
                unreadable.insert(key)
            } else {
                return nil
            }
        }
        return Listed(revision: revision, saves: saves, unreadable: unreadable)
    }

    private static func decodeKeyed(_ rows: [Row]) -> [(key: String, save: Save?)] {
        let decoder = JSONDecoder()
        return rows.map { row -> (key: String, save: Save?) in
            var save = try? decoder.decode(Save.self, from: Data((row["body"] as String).utf8))
            save?.fact = row["fact"]
            return (key: row["key"] as String, save: save)
        }
    }

    /// No saves outside the Trash, asked of the column rather than by reading every save.
    public func isEmpty() throws -> Bool {
        try database.pool.read { try Bool.fetchOne($0, sql: "SELECT NOT EXISTS (SELECT 1 FROM item WHERE deletedAt IS NULL)") ?? true }
    }

    /// A save's body for lists, without the pictures stored inside it. A picture saved on this device is a
    /// `data:` URL of ~35 KB, kept twice (`image` and `images`), so it was most of every body: reading the
    /// library for a list decoded every picture and held them all in memory. Lists get a marker
    /// (`storedPicturePrefix` + the picture's length) and `SaveImage` reads the one it draws (`picture(_:)`).
    static let listBody = """
        CASE WHEN json_extract(body, '$.image') LIKE 'data:image/%'
             THEN json_set(json_remove(body, '$.images'), '$.image', '\(Save.storedPicturePrefix)' || length(json_extract(body, '$.image')))
             ELSE json_remove(body, '$.images') END
        """

    static func decodeRows(_ rows: [Row]) -> [Save] {
        let decoder = JSONDecoder()
        return rows.compactMap { row in
            guard var save = try? decoder.decode(Save.self, from: Data((row["body"] as String).utf8)) else { return nil }
            save.fact = row["fact"]
            return save
        }
    }

    static func fetchSaves(_ db: Database, trash: Bool, limit: Int? = nil) throws -> [Save] {
        let sql = "SELECT \(listBody) AS body, fact FROM item WHERE deletedAt IS \(trash ? "NOT " : "")NULL ORDER BY createdAt DESC" + (limit.map { " LIMIT \($0)" } ?? "")
        return decodeRows(try Row.fetchAll(db, sql: sql))
    }

    /// A few saves from each kind and each collection (pictures first, then newest) and how many each
    /// holds, for the Share Sheet's library cards and group tiles. Never the whole library: a share
    /// extension gets far less memory than the app, and a big library with pictures would not fit.
    public struct Shelf: Sendable {
        public var saves: [Save] = []
        /// Keyed like `Destination.value`: "kind:recipe", or a collection's id.
        public var counts: [String: Int] = [:]
        /// The collections your newest saves went into, latest first, without repeats: you save in runs,
        /// so the one you used last is often the next one you want (the Share Sheet's third tile).
        public var recent: [String] = []
        public init() {}
    }

    public func shelf(perGroup: Int = 3, excluding id: String? = nil) throws -> Shelf {
        var shelf = Shelf()
        shelf.saves = try database.pool.read { db in
            let rows = try Row.fetchAll(db, sql: """
                WITH live AS (
                  SELECT key, kind, collectionId, createdAt, body, fact,
                         COALESCE(json_extract(body, '$.image'), '') != '' AS pictured
                  FROM item WHERE deletedAt IS NULL AND key IS NOT ?
                ), ranked AS (
                  SELECT key, createdAt, body, fact,
                         ROW_NUMBER() OVER (PARTITION BY kind ORDER BY pictured DESC, createdAt DESC) AS byKind,
                         CASE WHEN COALESCE(collectionId, '') = '' THEN NULL
                              ELSE ROW_NUMBER() OVER (PARTITION BY collectionId ORDER BY pictured DESC, createdAt DESC) END AS byCollection
                  FROM live
                )
                SELECT \(Self.listBody) AS body, fact FROM ranked WHERE byKind <= ? OR byCollection <= ? ORDER BY createdAt DESC
                """, arguments: [id, perGroup, perGroup])
            return Self.decodeRows(rows)
        }
        for (kind, n) in try database.liveItemCounts(by: "kind", excluding: id) { shelf.counts["kind:\(kind)"] = n }
        for (collection, n) in try database.liveItemCounts(by: "collectionId", excluding: id) { shelf.counts[collection] = n }
        shelf.recent = try database.pool.read { db in
            try String.fetchAll(db, sql: """
                SELECT collectionId FROM item
                WHERE deletedAt IS NULL AND key IS NOT ? AND COALESCE(collectionId, '') != ''
                GROUP BY collectionId ORDER BY MAX(createdAt) DESC LIMIT 3
                """, arguments: [id])
        }
        return shelf
    }

    /// What's waiting in Review (no collection, no Lifestyle view, not bought): how many, and a few of
    /// them (pictures first, then newest) for the Share Sheet's Review card.
    public struct Waiting: Sendable {
        public var count = 0
        public var saves: [Save] = []
        public init() {}
    }

    public func waiting(limit: Int = 3, excluding id: String? = nil) throws -> Waiting {
        try database.pool.read { db in
            let filter = """
                FROM item WHERE deletedAt IS NULL AND key IS NOT ? AND COALESCE(collectionId, '') = ''
                AND kind IN ('product', 'link') AND COALESCE(purchased, 0) = 0
                """
            var out = Waiting()
            out.count = try Int.fetchOne(db, sql: "SELECT COUNT(*) \(filter)", arguments: [id]) ?? 0
            let rows = try Row.fetchAll(db, sql: """
                SELECT \(Self.listBody) AS body, fact \(filter)
                ORDER BY COALESCE(json_extract(body, '$.image'), '') != '' DESC, createdAt DESC LIMIT ?
                """, arguments: [id, limit])
            out.saves = Self.decodeRows(rows)
            return out
        }
    }

    /// What Home shows first: the newest saves, a few for each shelf's pictures, and the counts, read
    /// through indexed columns so no other save is decoded. The app draws this on its first frame;
    /// `observeSaves` (every save decoded, which takes a moment on a big library) replaces it.
    public struct Glance: Sendable {
        public var recent: [Save] = []
        public var collected: [Save] = []
        public var lifestyle: [Save] = []
        public var collections = 0
        public var collectedCount = 0
        public var lifestyleCount = 0
        public var lifestyleKinds = 0
        public var reviewCount = 0
        public init() {}
    }

    public func glance(recent: Int = 8, perShelf: Int = 12) throws -> Glance {
        var g = Glance()
        try database.pool.read { db in
            func saves(_ filter: String, _ limit: Int) throws -> [Save] {
                Self.decodeRows(try Row.fetchAll(db, sql: "SELECT \(Self.listBody) AS body, fact FROM item WHERE deletedAt IS NULL \(filter) ORDER BY createdAt DESC LIMIT ?", arguments: [limit]))
            }
            g.recent = try saves("", recent)
            g.collected = try saves("AND COALESCE(collectionId, '') != ''", perShelf)
            g.lifestyle = try saves("AND kind NOT IN ('product', 'link')", perShelf)
            g.collections = try Int.fetchOne(db, sql: "SELECT COUNT(*) FROM collection") ?? 0
            g.reviewCount = try Int.fetchOne(db, sql: """
                SELECT COUNT(*) FROM item WHERE deletedAt IS NULL AND COALESCE(collectionId, '') = ''
                AND kind IN ('product', 'link') AND COALESCE(purchased, 0) = 0
                """) ?? 0
        }
        g.collectedCount = try database.liveItemCounts(by: "collectionId").values.reduce(0, +)
        let lifestyle = try database.liveItemCounts(by: "kind").filter { $0.key != "product" && $0.key != "link" }
        g.lifestyleCount = lifestyle.values.reduce(0, +)
        g.lifestyleKinds = lifestyle.count
        return g
    }

    /// Recent saves for widgets: opens the shared library read-only-ish, without the JavaScript core.
    public static func recentSaves(limit: Int = 20, path: String? = nil) throws -> [Save] {
        let db = try RecordDatabase(path: path ?? RecordDatabase.defaultPath(), secrets: MemorySecrets())
        return try db.pool.read { try fetchSaves($0, trash: false, limit: limit) }
    }

    /// One save as stored now (with its key fact).
    public func save(_ id: String) throws -> Save? {
        try database.pool.read { db in
            guard let row = try Row.fetchOne(db, sql: "SELECT body, fact FROM item WHERE key = ?", arguments: [id]),
                  var save = try? JSONDecoder().decode(Save.self, from: Data((row["body"] as String).utf8)) else { return nil }
            save.fact = row["fact"]
            return save
        }
    }

    /// The picture stored inside a save (a `data:` URL), for a list that read it without (`listBody`).
    public func picture(_ id: String) throws -> String? {
        try database.pool.read { db in
            try String.fetchOne(db, sql: "SELECT json_extract(body, '$.image') FROM item WHERE key = ?", arguments: [id])
        }
    }

    public func collections() throws -> [SaveCollection] {
        try database.pool.read { db in
            try String.fetchAll(db, sql: "SELECT body FROM collection ORDER BY pinned DESC, sortOrder, name")
                .compactMap { try? JSONDecoder().decode(SaveCollection.self, from: Data($0.utf8)) }
        }
    }

    /// Live saves for SwiftUI. Changes made in this process arrive at once; changes from the Share
    /// Extension arrive when the app calls `refresh` (on becoming active). Only the saves that changed are
    /// decoded again (`liveSaves`). The table is named rather than left to GRDB to see in the reads, because
    /// which tables a read touches depends on what changed.
    public func observeSaves() -> AsyncValueObservation<[Save]> {
        let kept = self.kept
        return ValueObservation.tracking(region: Table("item"), fetch: { try Self.liveSaves($0, kept: kept) }).values(in: database.pool)
    }

    // MARK: writes (through the shared store)

    /// What a capture did: the save, or the save it duplicates.
    public struct CaptureResult: Sendable {
        public let save: Save?
        public let duplicateOf: Save?
        public let destination: String?
        public let needsReview: Bool
        /// The collections the sorter ranked for it, likeliest first (categorizer.js `alternatives`):
        /// only ones that exist and that it found evidence for (not the ones it padded from what you file
        /// most, `prior`: `picks` pads with your real counts and recent collections). Empty when it found
        /// nothing to sort by.
        public var likely: [String] = []
    }

    /// The homes to offer for a save the sorter wasn't sure about (the Share Sheet's three tiles): the two
    /// collections it ranked highest, then the collection you used last, then the rest of its ranking,
    /// your other recent ones and the places you file to most (a Lifestyle view or a collection, never
    /// an empty one), without repeats. Fewer than two is no choice, so that's none.
    /// Measured on a real library (tools/qa, 2026-12-07): the right collection was on a tile for 20 of 46
    /// saves waiting in Review with the ranking and most-used alone, and for 33 with the last-used one.
    public static func picks(likely: [String], destinations: [Destination], counts: [String: Int], recent: [String] = [], limit: Int = 3) -> [Destination] {
        var out: [Destination] = []
        func add(_ id: String) {
            if let d = destinations.first(where: { $0.value == id }), !out.contains(d) { out.append(d) }
        }
        let ranked = likely.filter { id in destinations.contains { $0.value == id } }
        let lead = recent.isEmpty ? ranked.count : max(1, limit - 1)
        ranked.prefix(lead).forEach(add)
        if let last = recent.first { add(last) }
        ranked.dropFirst(lead).forEach(add)
        recent.dropFirst().forEach(add)
        let used = destinations.filter { (counts[$0.value] ?? 0) > 0 }.sorted {
            let a = counts[$0.value] ?? 0, b = counts[$1.value] ?? 0
            return a != b ? a > b : $0.label.localizedStandardCompare($1.label) == .orderedAscending
        }
        for d in used where !out.contains(d) { out.append(d) }
        out = Array(out.prefix(limit))
        return out.count < 2 ? [] : out
    }

    /// Saves a page the way Chrome's toolbar does (src/shared/capture.js): `product` is what the page
    /// reader found (Safari), or just a URL, title and text from another app.
    public func capture(product: [String: Any], source: String = "share-sheet") async throws -> CaptureResult {
        try await prepare()
        return try captureResult(try await core.call("capture", [product, ["source": source, "instant": true]]))
    }

    /// What `capture`, `begin` and `finish` answer, checked against the library.
    func captureResult(_ answer: Any) throws -> CaptureResult {
        let r = answer as? [String: Any] ?? [:]
        if let message = r["error"] as? String, r["ok"] as? Bool != true { throw CoreError.failed(message) }
        // A JS response alone is not a receipt. The host may dismiss this extension
        // as soon as capture returns, so require a readable row in the shared library.
        func persisted(_ value: Any?) throws -> Save {
            guard let id = (value as? [String: Any])?["id"] as? String,
                  let item = try self.save(id) else {
                throw CoreError.failed("Couldn’t verify the save in your library. Try again.")
            }
            return item
        }
        if r["duplicate"] as? Bool == true {
            let existing = r["existing"] as? [String: Any]
            return CaptureResult(save: nil, duplicateOf: try persisted(existing), destination: existing?["collectionName"] as? String, needsReview: false)
        }
        let classification = r["classification"] as? [String: Any]
        let item = try persisted(r["item"])
        let likely = (classification?["alternatives"] as? [[String: Any]] ?? [])
            .filter { $0["isNew"] as? Bool != true && $0["prior"] as? Bool != true }.compactMap { $0["collectionId"] as? String }
        return CaptureResult(save: item, duplicateOf: nil, destination: classification?["collectionName"] as? String,
                             needsReview: item.needsReview ?? false, likely: likely)
    }

    /// Keep the share sheet open if its note can't be read back. Match the shared
    /// store's whitespace rules and reject oversized notes before it can truncate them.
    public func saveShareNote(_ text: String, for id: String) async throws {
        let note = text.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
        guard !note.isEmpty else { return }
        guard note.utf16.count <= 1000 else {
            throw CoreError.failed("Shorten the note to 1,000 characters or fewer and tap Done again.")
        }
        try await update(id, ["note": note])
        guard try save(id)?.note == note else {
            throw CoreError.failed("Couldn’t verify the note in your library. Tap Done to try again.")
        }
    }

    /// A product for `capture` from what another app shared: no page was read, so it's marked sparse
    /// (a bare link stays a link unless its address says more: YouTube, Letterboxd, a maps link…).
    public static func sharedProduct(url: String?, title: String?, text: String?) -> [String: Any] {
        var p: [String: Any] = ["sparse": true]
        if let url { p["url"] = url; p["canonicalUrl"] = url }
        if let title, !title.isEmpty { p["title"] = title }
        if let text, !text.isEmpty, text != url { p["description"] = text }
        if let url, let host = URL(string: url)?.host(), host.hasSuffix("instagram.com") { p["isInstagram"] = true }
        return p
    }

    /// Saves first, with only what the share sheet gave us; details are filled in later.
    @discardableResult
    public func capture(url: String?, title: String?, text: String? = nil, sourceApp: String? = nil) async throws -> Save {
        try await prepare()
        var input: [String: Any] = ["captureState": "complete"]
        if let url { input["url"] = url }
        if let title, !title.isEmpty { input["title"] = title }
        if let text, !text.isEmpty { input["description"] = text }
        if let sourceApp { input["capturedVia"] = sourceApp }
        let json = try await core.callJSON("store.addItem", argsJSON: String(decoding: try JSONSerialization.data(withJSONObject: [input]), as: UTF8.self))
        return try JSONDecoder().decode(Save.self, from: Data(json.utf8))
    }

    public func importExport(_ data: Data, replace: Bool) async throws -> [String: Any] {
        try await prepare()
        let payload = try JSONSerialization.jsonObject(with: data)
        return (try await core.call("store.importJSON", [payload, ["mode": replace ? "replace" : "merge"]]) as? [String: Any]) ?? [:]
    }

    public func exportData() async throws -> Data {
        try await prepare()
        return Data(try await core.callJSON("store.exportJSON").utf8)
    }

    public func trash(_ ids: [String]) async throws { try await core.call("store.deleteItems", [ids]) }
    public func restore(_ ids: [String]) async throws { try await core.call("store.restoreItems", [ids]) }
}
