import Foundation
import Testing
@testable import KeepsakeKit

extension CaptureTests {
    @Test func mixedShareKeepsLinkAndStructuredScreenshotFields() async throws {
        let library = try library()
        let link = "https://www.instagram.com/p/shot123/"
        var product = Library.sharedProduct(url: link, title: "Leg day", text: nil)
        product["attachedOCR"] = ["lines": ["Leg workout", "Squats 3x10", "Lunges 3x12", "Calf raises 3x15"]]
        let result = try await library.capture(product: product)
        let id = try #require(result.save?.id)
        let saved = try #require(try library.save(id))
        #expect(saved.url == link)
        #expect(saved.title == "Leg day")
        #expect(saved.kind == "workout")
        #expect(saved.details?["exercises"]?.array?.count == 3)
        #expect(saved.details?["screenshotFields"]?.array == [.string("exercises")])
        #expect(saved.captureSummary.needsReview)
        #expect(saved.image == nil || saved.image == "")
    }
}
