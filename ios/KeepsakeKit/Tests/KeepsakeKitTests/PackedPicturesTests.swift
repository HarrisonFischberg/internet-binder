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

    /// Rows as a build from before left them, written past `upsert` (which now packs).
    func writeOldWay(_ db: RecordDatabase, _ obj: [String: Any]) throws {
        try db.pool.write { d in
            try d.execute(sql: "UPDATE item SET body = ? WHERE key = ?", arguments: [try SyncJSON.text(obj), obj["id"] as? String])
        }
    }

    @Test func savesWrittenBeforeKeepTheirCoverOnce() throws {
        let phone = try Device()
        let cloud = FakeCloud()
        let rows: [[String: Any]] = [
            ["id": "a", "title": "Lamp", "image": pic, "images": [pic, other]],
            ["id": "b", "title": "Cover is the second picture", "image": pic, "images": [other, pic]],
            ["id": "c", "title": "No picture"],
            ["id": "d", "title": "Only a cover", "image": pic],
        ]
        for row in rows { try phone.put(row) }
        try syncAll(cloud, phone)
        for row in rows { try writeOldWay(phone.db, row) }
        #expect(try copies(phone.db, "a") == 2)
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
        // Every one still reads as it was written.
        for row in rows { #expect(SyncJSON.same(try whole(phone, row["id"] as! String), row)) }

        // Not a change to any save: nothing goes to iCloud for it.
        #expect(try phone.db.pendingChanges().isEmpty)
        try syncAll(cloud, phone)
        #expect(cloud.log.count == sent)

        // Once per device.
        try writeOldWay(phone.db, rows[0])
        #expect(try phone.db.packStoredPictures() == 0)
        #expect(try copies(phone.db, "a") == 2)
    }

    /// What iCloud holds is the save as every build knows it (cover in the gallery, no coverAt), so a
    /// device on an older build reads and edits it as before. Only the picture bytes are sent once.
    @Test func iCloudKeepsTheSaveWholeAndThePictureOnce() throws {
        let cloud = FakeCloud()
        let phone = try Device()
        let other = try Device()
        let id = try #require(SyncID(store: "items", key: "s"))
        let lamp: [String: Any] = ["id": "s", "title": "Lamp", "image": pic, "images": [pic, self.other], "updatedAt": "2026-12-01T10:00:00.000Z"]
        try phone.put(lamp)
        #expect(try copies(phone.db, "s") == 1)
        try syncAll(cloud, phone, other)

        let sent = try #require(cloud.records[id]).record
        #expect(sent.pictures == [pic])
        #expect(!sent.body.contains("coverAt"))
        #expect(SyncJSON.same(try SyncJSON.object(try sent.stored()), lamp))
        // A build from before sent each copy with its own marker: read the same.
        let before = SyncRecord(id: id, body: #"{"id":"s","image":"ks-picture:0","images":["ks-picture:1","https://shop.example/side.jpg"],"title":"Lamp","updatedAt":"2026-12-01T10:00:00.000Z"}"#, pictures: [pic, pic])
        #expect(SyncJSON.same(try SyncJSON.object(try before.stored()), lamp))

        // The other device has it, once on disk, and has nothing to send back.
        #expect(try copies(other.db, "s") == 1)
        #expect(try other.db.pendingChanges().isEmpty)
        #expect(cloud.log.count == 1)

        // A record written the old way arrives: kept once, and that is not a change to send.
        try phone.db.applyRemote(before, system: FakeCloud.tagData(99))
        #expect(try copies(phone.db, "s") == 1)
        #expect(try phone.db.pendingChanges().isEmpty)

        // The other device changes the cover while this one, with the save packed, edits the title:
        // the old cover stays in the gallery, as it did before pictures were packed.
        let newCover = "data:image/jpeg;base64," + String(repeating: "B", count: 4000)
        var o = try #require(try whole(other, "s"))
        o["image"] = newCover
        o["images"] = [newCover, pic, self.other]
        o["updatedAt"] = "2026-12-02T10:00:00.000Z"
        try other.put(o)
        var s = try #require(try whole(phone, "s"))
        s["title"] = "Brass lamp"
        s["updatedAt"] = "2026-12-02T11:00:00.000Z"
        try phone.put(s)
        try syncAll(cloud, other, phone)
        for device in [phone, other] {
            let item = try #require(try whole(device, "s"))
            #expect(item["title"] as? String == "Brass lamp")
            #expect(item["image"] as? String == newCover)
            #expect(item["images"] as? [String] == [newCover, pic, self.other])
            #expect(try device.db.pendingChanges().isEmpty)
        }
        let last = try #require(cloud.records[id]).record
        #expect(!last.body.contains("coverAt"))
        #expect(last.pictures.count == 2)
    }

    /// The save as sync and the shared code read it.
    func whole(_ device: Device, _ id: String) throws -> [String: Any]? {
        try device.item(id).map { RecordDatabase.wholePictures($0) }
    }

    @Test func aPackedSaveReadsWholeWhateverAnotherBuildLeftInIt() {
        func whole(_ obj: [String: Any]) -> NSDictionary { RecordDatabase.wholePictures(obj) as NSDictionary }
        #expect(whole(["id": "a", "image": pic, "images": [other], "coverAt": 0]) == ["id": "a", "image": pic, "images": [pic, other]] as NSDictionary)
        #expect(whole(["id": "a", "image": pic, "images": [other], "coverAt": 1]) == ["id": "a", "image": pic, "images": [other, pic]] as NSDictionary)
        #expect(whole(["id": "a", "image": pic, "images": [pic, other], "coverAt": 0]) == ["id": "a", "image": pic, "images": [pic, other]] as NSDictionary)
        #expect(whole(["id": "a", "image": pic, "coverAt": 7]) == ["id": "a", "image": pic, "images": [pic]] as NSDictionary)
        #expect(whole(["id": "a", "image": "", "images": [other], "coverAt": 0]) == ["id": "a", "image": "", "images": [other]] as NSDictionary)
        #expect(whole(["id": "a", "image": pic, "images": [pic]]) == ["id": "a", "image": pic, "images": [pic]] as NSDictionary)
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
            let old: [String: Any] = ["id": "old", "title": "Chair", "url": "https://shop.example/chair", "kind": "product",
                                      "image": pic, "images": [pic], "createdAt": "2026-11-01T10:00:00.000Z", "updatedAt": "2026-11-01T10:00:00.000Z"]
            try db.put("items", bodies: [try SyncJSON.text(old)])
            try writeOldWay(db, old)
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
