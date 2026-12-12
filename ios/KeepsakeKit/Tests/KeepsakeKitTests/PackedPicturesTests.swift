import Testing
import Foundation
@testable import KeepsakeKit

/// A save's cover picture is usually its first gallery picture too, and a picture kept in the save is
/// ~35 KB of text: stored twice, it doubled the library here and in iCloud. It is now stored once
/// (`coverAt` says where the gallery copy goes back; the shared code reads the save back whole).
@Suite("Pictures stored once")
struct PackedPicturesTests {
    static let pic = "data:image/jpeg;base64," + String(repeating: "A", count: 4000)
    static let other = "https://shop.example/side.jpg"
    var pic: String { Self.pic }
    var other: String { Self.other }

    func copies(_ db: RecordDatabase, _ id: String) throws -> Int {
        (try db.get("items", id) ?? "").components(separatedBy: pic).count - 1
    }

    @Test func savesWrittenBeforeKeepTheirCoverOnce() throws {
        let phone = try Device()
        let cloud = FakeCloud()
        try phone.put(["id": "a", "title": "Lamp", "image": pic, "images": [pic, other]])
        try phone.put(["id": "b", "title": "Cover is the second picture", "image": pic, "images": [other, pic]])
        try phone.put(["id": "c", "title": "No picture"])
        try phone.put(["id": "d", "title": "Only a cover", "image": pic])
        try syncAll(cloud, phone)
        let sent = cloud.log.count

        #expect(try phone.db.packStoredPictures(chunk: 1) == 1)
        let a = try #require(try phone.item("a"))
        #expect(a["image"] as? String == pic)
        #expect(a["images"] as? [String] == [other])
        #expect(a["coverAt"] as? Int == 0)
        #expect(a["title"] as? String == "Lamp")
        #expect(try copies(phone.db, "a") == 1)
        // The others are as they were; the shared code packs them when they are next written.
        #expect((try phone.item("b"))?["images"] as? [String] == [other, pic])
        #expect((try phone.item("b"))?["coverAt"] == nil)
        #expect((try phone.item("c"))?["coverAt"] == nil)
        #expect((try phone.item("d"))?["coverAt"] == nil)

        // Not a change to any save: nothing goes to iCloud for it.
        #expect(try phone.db.pendingChanges().isEmpty)
        try syncAll(cloud, phone)
        #expect(cloud.log.count == sent)

        // Once per device.
        try phone.put(["id": "e", "image": pic, "images": [pic]])
        #expect(try phone.db.packStoredPictures() == 0)
        #expect(try copies(phone.db, "e") == 2)
    }

    @Test func aDeviceThatStillWritesThePictureTwiceSyncsWithOneThatDoesNot() throws {
        let cloud = FakeCloud()
        let phone = try Device()   // this build
        let older = try Device()   // a build from before: writes both copies, doesn't know coverAt
        try older.put(["id": "s", "title": "Lamp", "image": pic, "images": [pic, other], "updatedAt": "2026-12-01T10:00:00.000Z"])
        try syncAll(cloud, older, phone)

        // It arrives with the picture twice and is kept once; that is not something to send back.
        #expect(try copies(phone.db, "s") == 1)
        #expect((try phone.item("s"))?["images"] as? [String] == [other])
        #expect((try phone.item("s"))?["coverAt"] as? Int == 0)
        #expect(try phone.db.pendingChanges().isEmpty)
        #expect(cloud.log.count == 1)

        // Edited on this build: the older device gets the edit and still has the cover.
        var s = try #require(try phone.item("s"))
        s["title"] = "Lamp, linen shade"
        s["updatedAt"] = "2026-12-02T10:00:00.000Z"
        try phone.put(s)
        try syncAll(cloud, older, phone)
        #expect((try older.item("s"))?["title"] as? String == "Lamp, linen shade")
        #expect((try older.item("s"))?["image"] as? String == pic)

        // Edited on the older one, which puts the cover back in the gallery and carries coverAt along.
        var o = try #require(try older.item("s"))
        o["images"] = [pic, other]
        o["note"] = "For the hall"
        o["updatedAt"] = "2026-12-03T10:00:00.000Z"
        try older.put(o)
        try syncAll(cloud, older, phone)
        #expect((try phone.item("s"))?["note"] as? String == "For the hall")
        #expect((try phone.item("s"))?["image"] as? String == pic)
        #expect((try phone.item("s"))?["images"] as? [String] == [other])
        #expect(try copies(phone.db, "s") == 1)
        #expect(try phone.db.pendingChanges().isEmpty)

        // Both edit before either syncs: each keeps the other's change and the picture.
        s = try #require(try phone.item("s"))
        s["title"] = "Brass lamp"
        s["updatedAt"] = "2026-12-04T10:00:00.000Z"
        try phone.put(s)
        o = try #require(try older.item("s"))
        o["note"] = "For the study"
        o["updatedAt"] = "2026-12-04T11:00:00.000Z"
        try older.put(o)
        try syncAll(cloud, older, phone)
        for device in [phone, older] {
            let item = try #require(try device.item("s"))
            #expect(item["title"] as? String == "Brass lamp")
            #expect(item["note"] as? String == "For the study")
            #expect(item["image"] as? String == pic)
        }
        #expect(try copies(phone.db, "s") == 1)
        #expect(try phone.db.pendingChanges().isEmpty)
        #expect(try older.db.pendingChanges().isEmpty)
    }

    /// Through the app's own engine (JavaScriptCore): a new save is written once, read back whole, and a
    /// library from before is cleaned up when it opens.
    @Test func theAppWritesOnceReadsWholeAndCleansUpAtLaunch() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("ib-packed-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let path = dir.appendingPathComponent("library.sqlite").path

        // A library from before: the picture twice.
        do {
            let db = try RecordDatabase(path: path, secrets: MemorySecrets())
            try db.put("items", bodies: [try SyncJSON.text(["id": "old", "title": "Chair", "url": "https://shop.example/chair", "kind": "product",
                                                             "image": pic, "images": [pic], "createdAt": "2026-11-01T10:00:00.000Z", "updatedAt": "2026-11-01T10:00:00.000Z"])])
            #expect(try copies(db, "old") == 2)
        }

        let lib = try Library(path: path, secrets: MemorySecrets(), transport: AppleEvalTests.Refusing())
        try await lib.prepare()
        await lib.tidied()
        let db = lib.core.database
        #expect(try copies(db, "old") == 1)

        var product = Library.sharedProduct(url: "https://shop.example/lamp", title: "Lamp", text: nil)
        product["image"] = pic
        product["images"] = [pic, other]
        let saved = try #require(try await lib.capture(product: product).save)
        #expect(try copies(db, saved.id) == 1)

        // Read through the shared code, both come back whole.
        let items = try JSONSerialization.jsonObject(with: Data(try await lib.core.callJSON("store.getItems").utf8)) as? [[String: Any]] ?? []
        let old = try #require(items.first { $0["id"] as? String == "old" })
        #expect(old["images"] as? [String] == [pic])
        #expect(old["coverAt"] == nil)
        let new = try #require(items.first { $0["id"] as? String == saved.id })
        #expect(new["image"] as? String == pic)
        #expect((new["images"] as? [String])?.first == pic)
        #expect(new["coverAt"] == nil)
    }
}
