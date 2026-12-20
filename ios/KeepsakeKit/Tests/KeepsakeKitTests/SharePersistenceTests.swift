import Foundation
import Testing
@testable import KeepsakeKit

extension CaptureTests {
    @Test func shareNoteFailureCanRetryWithoutRecapturing() async throws {
        let lib = try library()
        let product = Library.sharedProduct(url: "https://example.com/share-note", title: "Test share", text: nil)
        let result = try await lib.capture(product: product)
        let id = try #require(result.save?.id)
        try await lib.saveShareNote("First note", for: id)
        await #expect(throws: CoreError.self) {
            try await lib.saveShareNote(String(repeating: "a", count: 1001), for: id)
        }
        #expect(try lib.save(id)?.note == "First note")
        try await lib.saveShareNote("  Buy\n milk  ", for: id)
        let duplicate = try await lib.capture(product: product)
        #expect(duplicate.duplicateOf?.id == id)
        #expect(duplicate.duplicateOf?.note == "Buy milk")
        try await lib.undoSave(id)
        await #expect(throws: (any Error).self) {
            try await lib.saveShareNote("Gone", for: id)
        }
        #expect(try lib.save(id) == nil)
    }
}

extension CaptureTests {
    @Test func fiftyConfirmedSharesSurviveReopening() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let path = dir.appendingPathComponent("library.sqlite").path
        var receipts = [String: String]()
        do {
            let writer = try Library(path: path, secrets: MemorySecrets(), tidy: false)
            for n in 0..<50 {
                let url = ["https://www.instagram.com/reel/Fixture\(n)/",
                           "https://x.com/example/status/1234567890123456\(n)",
                           "https://example.org/item/\(n)"][n % 3]
                let product = Library.sharedProduct(url: url, title: "Fixture \(n)", text: nil)
                let result = try await writer.capture(product: product)
                let save = try #require(result.save)
                try await writer.saveShareNote("Note \(n)", for: save.id)
                receipts[save.id] = "Note \(n)"
            }
        }
        #expect(receipts.count == 50)
        let reader = try Library(path: path, secrets: MemorySecrets(), tidy: false)
        try await reader.prepare()
        for (id, note) in receipts { #expect(try reader.save(id)?.note == note) }
    }
}
