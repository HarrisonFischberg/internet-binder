import Testing
import Foundation
@testable import KeepsakeKit

@Suite struct SettingsReadTests {
    /// A read of some settings fetches those rows only, and answers as it did when it fetched them all.
    @Test func settingsReadOnlyWhatIsAskedFor() throws {
        let secrets = MemorySecrets()
        let db = try tempDatabase(secrets: secrets)
        try db.setSettings(["keepsake_settings": ["ai": ["on": true]], "keepsake_ios_filled": ["a", "b"], "flag": true,
                            RecordDatabase.secretsKey: ["aiApiKey": "k"]])
        let one = try db.settings(["keepsake_ios_filled"])
        #expect(Array(one.keys) == ["keepsake_ios_filled"])
        #expect(one["keepsake_ios_filled"] as? [String] == ["a", "b"])
        let two = try db.settings(["keepsake_settings", RecordDatabase.secretsKey, "missing"])
        #expect(Set(two.keys) == ["keepsake_settings", RecordDatabase.secretsKey])
        #expect((two[RecordDatabase.secretsKey] as? [String: String])?["aiApiKey"] == "k")
        #expect(try db.settings([]).isEmpty)
        #expect(try db.settings(["flag"])["flag"] as? Bool == true)
        #expect(Set(try db.settings(nil).keys) == ["keepsake_settings", "keepsake_ios_filled", "flag", RecordDatabase.secretsKey])
    }
}

/// Not a unit test: times the shared code in JavaScriptCore on a real library, the way the iPhone runs
/// it. Skipped unless KS_PERF_EXPORT is the path of an Internet Binder export. Run it with
/// JSC_useJIT=0 as well: JavaScriptCore inside an iPhone app cannot compile JavaScript, so that is the
/// closer number. tools/perf (npm run perf) does the same in Node, with what each call reads.
///
///   KS_PERF_EXPORT=/path/export.json JSC_useJIT=0 swift test --filter PerfProbeTests
@Suite struct PerfProbeTests {
    @Test func timeTheSharedCodeOnARealLibrary() async throws {
        guard let exportPath = ProcessInfo.processInfo.environment["KS_PERF_EXPORT"] else { return }
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("ib-perf-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let path = dir.appendingPathComponent("library.sqlite").path
        let clock = ContinuousClock()
        func ms(_ d: Duration) -> Int { Int(d.components.seconds * 1000) + Int(d.components.attoseconds / 1_000_000_000_000_000) }
        var lines: [String] = []
        func timed<T>(_ name: String, _ work: () async throws -> T) async rethrows -> T {
            let start = clock.now
            let out = try await work()
            lines.append("PERF \(name): \(ms(clock.now - start)) ms")
            return out
        }

        // Fill the library and let the one-time housekeeping finish, as on a phone that has run before.
        do {
            let lib = try Library(path: path, secrets: MemorySecrets(), transport: AppleEvalTests.Refusing())
            try await lib.prepare()
            _ = try await timed("import") { try await lib.importExport(try Data(contentsOf: URL(fileURLWithPath: exportPath)), replace: true) }
            await lib.tidied()
            _ = try await timed("one-time Wish List repair") { try await lib.core.call("undoWishStamps") }
        }

        // The Share Sheet: a new process, so a new engine. The store's start, then one save.
        do {
            let share = try Library(path: path, secrets: MemorySecrets(), transport: AppleEvalTests.Refusing(), tidy: false)
            try await timed("share sheet: start") { try await share.prepare() }
            let post = Library.sharedProduct(url: "https://www.instagram.com/reel/DXperf1/", title: "Chef on Instagram: \"Crispy chili chicken thighs with rice, ready in 25 minutes\"",
                                             text: "Crispy chili chicken thighs with rice. Ingredients: 6 chicken thighs, 2 tbsp chili crisp, 1 cup rice.")
            _ = try await timed("share sheet: save a post") { try await share.capture(product: post) }
            let page = Library.sharedProduct(url: "https://www.example-shop.com/products/pour-over-kettle", title: "Gooseneck Pour Over Kettle 1L", text: "Stainless steel gooseneck kettle for pour over coffee.")
            _ = try await timed("share sheet: save a second") { try await share.capture(product: page) }
        }

        // The app, opened again.
        let app = try Library(path: path, secrets: MemorySecrets(), transport: AppleEvalTests.Refusing(), tidy: false)
        try await timed("app: start") { try await app.prepare() }
        _ = try await timed("app: Wish List, first") { try await app.wishList() }
        _ = try await timed("app: Wish List, again") { try await app.wishList() }
        for query in ["c", "ch", "chi", "chicken", "coffe maker"] {
            _ = try await timed("app: search \"\(query)\"") { try await app.search(query) }
        }
        _ = try await timed("app: after-save work") { try await app.finishSaves() }
        // One save changes: what the screens' list and the shared code's list each cost to catch up.
        let first = try await timed("app: every save decoded") { try app.saves() }
        if let id = first.first?.id {
            try await app.update(id, ["note": "perf"])
            _ = try await timed("app: saves() after one save") { try app.saves() }
            _ = try await timed("app: Wish List after one save") { try await app.wishList() }
        }
        print(lines.joined(separator: "\n"))
    }
}
