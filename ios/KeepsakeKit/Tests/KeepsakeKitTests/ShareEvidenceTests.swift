import Foundation
import Testing
@testable import KeepsakeKit

extension CaptureTests {
    @Test func shortLookupWindowRequiresStructuredSocialEvidence() {
        let url = "https://www.instagram.com/reel/AbCdEf12345/"
        func rich(_ text: String) -> Bool {
            ShareEvidence(explicitURL: url, title: nil, fragments: [text]).hasStructuredCaption
        }
        #expect(rich("Ingredients: 2 eggs, 1 lemon\nSteps: 1. Beat the eggs."))
        #expect(rich("Squats 3×10, lunges 3x8"))
        #expect(!rich("See my recipe in the video"))
        #expect(!rich("Ingredients: 1 cup flour"))
        #expect(!rich("Workout: squats 3x10"))
        #expect(!ShareEvidence(explicitURL: "https://example.org", title: nil, fragments: ["Squats 3x10, rows 3x8"]).hasStructuredCaption)
    }

    @Test func singleOfferRetainsPostAndListingSeparately() async throws {
        let lib = try library()
        let url = "https://x.com/demo/status/1851234567890123456"
        let caption = "Shop these running shoes for $129.00 at https://example.com/shoes"
        let product = await lib.sharedProduct(url: url, title: nil, text: caption, transport: NoConnection())
        let result = try await lib.capture(product: product)
        let id = try #require(result.save?.id)
        let item = try #require(try lib.save(id))
        #expect(item.kind == "product")
        #expect(item.price == 129)
        #expect(item.currency == "USD")
        #expect(item.url?.contains("1851234567890123456") == true)
        guard case let .object(details) = item.details else { Issue.record("Missing product details"); return }
        #expect(details["shopUrl"] == .string("https://example.com/shoes"))
    }

    @Test func appleMusicSongFindsExistingCollectionWithoutLookup() async throws {
        let lib = try library()
        let music = try await lib.createCollection(named: "Music")
        let product = Library.sharedProduct(url: "https://music.apple.com/us/album/quiet-blue/123456789?i=234567890",
                                            title: "Quiet Blue", text: nil)
        let result = try await lib.capture(product: product)
        let id = try #require(result.save?.id)
        let item = try #require(try lib.save(id))
        #expect(item.collectionId == music.id)
        #expect(item.topics?.contains("Music") == true)
        #expect(item.title == "Quiet Blue")
    }

    private struct NoConnection: NetworkTransport {
        func send(_ request: URLRequest) async throws -> (status: Int, body: Data) {
            throw URLError(.notConnectedToInternet)
        }
    }

    @Test func explicitPostWinsOverRecipeSourceAndBareURL() {
        let url = "https://x.com/demo/status/1851234567890123456"
        let caption = "Pasta night\nRecipe at https://example.com/pasta"
        let item = ShareEvidence(explicitURL: url, title: "X", fragments: [caption, url])
        #expect(item.url == url)
        #expect(item.text == caption)
        #expect(item.title == "Pasta night")
    }

    @Test func titleOnlyReelKeepsIngredientsOffline() async throws {
        let lib = try library()
        let url = "https://www.instagram.com/reel/AbCdEf12345/"
        let caption = "Brown butter pasta\n\nIngredients\n- 350 g rigatoni\n- 90 g butter\n- 12 sage leaves\n\nMethod\n1. Boil the pasta.\n2. Brown the butter."
        let p = await lib.sharedProduct(url: nil, title: caption + "\n" + url, text: nil, transport: NoConnection())
        #expect(p["igRead"] as? String == "none")
        let result = try await lib.capture(product: p)
        let id = try #require(result.save?.id)
        let item = try #require(try lib.save(id))
        #expect(item.kind == "recipe")
        #expect(item.title == "Brown butter pasta")
        #expect(item.url?.contains("AbCdEf12345") == true)
        guard case let .object(details) = item.details else { Issue.record("Missing recipe details"); return }
        #expect(details["ingredients"] == .array([.string("350 g rigatoni"), .string("90 g butter"), .string("12 sage leaves")]))
        #expect(details["steps"] == .array([.string("Boil the pasta."), .string("Brown the butter.")]))
    }

    @Test func offlineRoutineUsesCaptionTitleAndPersistsExercises() async throws {
        let lib = try library()
        let caption = "Lower body workout\nSquats 3x12\nLunges 3x10\nDeadlifts 4x8"
        let p = await lib.sharedProduct(url: "https://x.com/demo/status/1851234567890123456", title: nil, text: caption, transport: NoConnection())
        let result = try await lib.capture(product: p)
        let id = try #require(result.save?.id)
        let item = try #require(try lib.save(id))
        #expect(item.kind == "workout")
        #expect(item.title == "Lower body workout")
        #expect(try await lib.detail(id)?.exercises.count == 3)
    }

    @Test func onlyURLDoesNotInventCaption() {
        let url = "https://www.instagram.com/reel/AbCdEf12345/"
        let item = ShareEvidence(explicitURL: nil, title: "Instagram", fragments: [url, url])
        #expect(item.url == url)
        #expect(item.text == nil)
        #expect(item.title == nil)
    }

    private struct UnexpectedLookup: NetworkTransport {
        func send(_ request: URLRequest) async throws -> (status: Int, body: Data) {
            Issue.record("Post lookup was disabled")
            throw URLError(.cancelled)
        }
    }

    @Test func disabledReadKeepsManualChoiceOnDuplicate() async throws {
        let lib = try library()
        try await lib.updateSettings(["instagram": ["readPostDetails": false]])
        let url = "https://www.instagram.com/reel/AbCdEf12345/"
        let product = await lib.sharedProduct(url: url, title: nil, text: nil, transport: UnexpectedLookup())
        #expect(product["igRead"] as? String == "off")
        let result = try await lib.capture(product: product)
        let first = try #require(result.save)
        #expect(first.needsCollection)
        let group = try await lib.createCollection(named: "Weekend ideas")
        try await lib.put([first.id], in: group.id)
        try await lib.update(first.id, ["note": "Check the source first"])
        try await lib.confirmFiling(first.id)
        let repeatShare = await lib.sharedProduct(url: url, title: nil, text: "Workout routine\nSquats 3x12\nLunges 4x10", transport: UnexpectedLookup())
        let duplicate = try await lib.capture(product: repeatShare)
        #expect(duplicate.duplicateOf?.id == first.id)
        let item = try #require(try lib.save(first.id))
        #expect(item.collectionId == group.id)
        #expect(item.note == "Check the source first")
        #expect(try lib.saves().count == 1)
    }
}
