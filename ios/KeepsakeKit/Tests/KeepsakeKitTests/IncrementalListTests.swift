import Testing
import Foundation
import GRDB
@testable import KeepsakeKit

/// `Library.saves()` and `observeSaves()` decode only the saves that changed since they last read
/// (RecordDatabase.itemChanges, the v8 migration). tests/incremental-list.test.mjs checks the same change log
/// from the JavaScript side with thousands of random writes.
@Suite struct IncrementalListTests {
    func tempPath() throws -> String {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("keepsake-list-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("library.sqlite").path
    }

    /// The list read whole, the way it was before anything was kept.
    func whole(_ lib: Library) throws -> [Save] {
        try lib.database.pool.read { try Library.fetchSaves($0, trash: false) }
    }

    func body(_ id: String, _ title: String, createdAt: String = "2026-01-01T00:00:00.000Z", deletedAt: String? = nil) throws -> String {
        var obj: [String: Any] = ["id": id, "title": title, "kind": "link", "createdAt": createdAt]
        if let deletedAt { obj["deletedAt"] = deletedAt }
        return String(decoding: try JSONSerialization.data(withJSONObject: obj, options: .sortedKeys), as: UTF8.self)
    }

    /// Two processes on one file (the app and the Share Extension), saves that tie on createdAt, and every
    /// kind of write the database does itself.
    @Test func theKeptListIsAlwaysTheWholeList() throws {
        let path = try tempPath()
        let app = try Library(path: path, secrets: MemorySecrets(), tidy: false)
        let share = try Library(path: path, secrets: MemorySecrets(), tidy: false)
        var random = SystemRandomNumberGenerator()
        var made = 0
        for step in 0..<400 {
            let lib = Bool.random(using: &random) ? app : share
            let db = lib.database
            let ids = try whole(app).map(\.id)
            let id = ids.randomElement(using: &random) ?? "none"
            made += 1
            switch Int.random(in: 0..<8, using: &random) {
            case 0, 1, 2:
                try db.put("items", bodies: [try body("s\(made)", "New \(made)", createdAt: "2026-01-0\(1 + made % 4)T00:00:00.000Z")], facts: ["fact \(made)"])
            case 3:
                try db.put("items", bodies: [try body(id, "Replaced \(made)")], facts: nil)
            case 4:
                try db.put("items", bodies: [try body(id, "Trashed", deletedAt: "2026-02-01T00:00:00.000Z")])
            case 5:
                try db.remove("items", keys: [id])
            case 6:
                try db.setFacts([id: "fact again \(made)"])
            default:
                if step % 50 == 7 { try db.clear(["items"]) } else {
                    try db.put("items", bodies: try (0..<5).map { try body("b\(made)-\($0)", "Many \($0)") })
                }
            }
            #expect(try app.saves() == whole(app), "step \(step)")
            if step % 3 == 0 { #expect(try share.saves() == whole(share), "step \(step), the other process") }
        }
    }

    @Test func aChangeReadsOnlyWhatChanged() throws {
        let lib = try Library(path: try tempPath(), secrets: MemorySecrets(), tidy: false)
        let db = lib.database
        try db.put("items", bodies: try (0..<20).map { try body("s\($0)", "Save \($0)") })
        #expect(try lib.saves().count == 20)
        let at = try db.itemsRevision()
        #expect(try db.listChanges(since: at) == "{}")
        try db.put("items", bodies: [try body("s3", "Renamed")])
        let changes = try #require(try JSONSerialization.jsonObject(with: Data(try db.listChanges(since: at).utf8)) as? [String: Any])
        #expect((changes["changed"] as? [[String: Any]])?.compactMap { $0["title"] as? String } == ["Renamed"])
        #expect((changes["ids"] as? [String])?.count == 20)
        #expect(try lib.saves().first { $0.id == "s3" }?.title == "Renamed")
        // A save removed leaves nothing behind in the log.
        try db.remove("items", keys: ["s3"])
        #expect(try db.pool.read { try Int.fetchOne($0, sql: "SELECT COUNT(*) FROM item_change WHERE key = 's3'") } == 0)
        #expect(try lib.saves().count == 19)
    }

    /// A save that can't be decoded is left out, and doesn't make every later change read them all or fail.
    @Test func aSaveThatCannotBeReadIsLeftOut() throws {
        let lib = try Library(path: try tempPath(), secrets: MemorySecrets(), tidy: false)
        try lib.database.put("items", bodies: try (0..<6).map { try body("s\($0)", "Save \($0)") } + ["{\"id\":\"bad\"}"])
        #expect(try lib.saves().count == 6)
        try lib.database.put("items", bodies: [try body("s1", "Renamed")])
        #expect(try lib.saves() == whole(lib))
        try lib.database.put("items", bodies: [try body("bad", "Mended")])
        #expect(try lib.saves().contains { $0.title == "Mended" })
        try lib.database.put("items", bodies: ["{\"id\":\"s2\"}"])
        #expect(try lib.saves() == whole(lib))
    }

    @Test(.timeLimit(.minutes(1))) func observingDeliversEachChange() async throws {
        let lib = try Library(path: try tempPath(), secrets: MemorySecrets(), tidy: false)
        try await lib.prepare()
        try lib.database.put("items", bodies: [try body("a", "First")])
        var lists = lib.observeSaves().makeAsyncIterator()
        // GRDB may deliver the same list twice (another table changed as it started), so wait for each one.
        while let list = try await lists.next(), list.map(\.title) != ["First"] {}
        try lib.database.put("items", bodies: [try body("a", "Second")])
        while let list = try await lists.next(), list.map(\.title) != ["Second"] {}
        try lib.database.remove("items", keys: ["a"])
        while let list = try await lists.next(), !list.isEmpty {}
        #expect(try lib.saves().isEmpty)
    }

    @Test func hasAsksWithoutReading() throws {
        let db = try tempDatabase()
        #expect(try db.has("kv", "prefs") == false)
        try db.put("kv", bodies: ["{\"key\":\"prefs\",\"value\":{\"libraryLearnedAt\":\"2026-01-01\",\"other\":null}}"])
        #expect(try db.has("kv", "prefs"))
        #expect(try db.has("kv", "prefs", field: "libraryLearnedAt"))
        #expect(try db.has("kv", "prefs", field: "other") == false)
        #expect(try db.has("kv", "prefs", field: "libraryKindsLearnedAt") == false)
    }
}
