import Foundation
import Testing
@testable import KeepsakeKit

struct CaptureSummaryTests {
    private func summary(_ kind: String, _ details: String, extra: String = "") throws -> CaptureSummary {
        let json = #"{"id":"test","kind":"\#(kind)","title":"Sample","details":\#(details)\#(extra)}"#
        return try JSONDecoder().decode(Save.self, from: Data(json.utf8)).captureSummary
    }

    @Test func recipeCountsOnlyUsableLines() throws {
        let partial = try summary("recipe", #"{"ingredients":["salt","  "],"steps":["."]}"#)
        #expect(partial.text == "1 ingredient · No steps")
        #expect(partial.missing)
        let ready = try summary("recipe", #"{"ingredients":["salt","water"],"steps":["Mix"]}"#)
        #expect(ready.text == "2 ingredients · 1 step")
        #expect(!ready.needsReview)
    }

    @Test func reviewWarningsSurviveCompleteCounts() throws {
        let workout = try summary("workout", #"{"exercises":[{"name":"Row"},{"name":""}],"screenshotFields":["exercises"]}"#)
        #expect(workout.text == "1 exercise · Check screenshot text")
        #expect(!workout.missing && workout.needsReview)
        let draft = try summary("recipe", #"{"ingredients":["egg"],"steps":["Fry"],"drafted":["steps"]}"#)
        #expect(draft.needsReview)
        #expect(draft.text.contains("AI draft"))
    }

    @Test func distinguishesSourceLinkFromShopAndPinFromAddress() throws {
        let product = try summary("product", "{}", extra: #","price":14,"url":"https://example.com/post""#)
        #expect(product.text == "Price · No shop link")
        let place = try summary("place", #"{"lat":42,"lng":-74}"#)
        #expect(place.text == "Map pin · No street address")
        #expect(try summary("link", "{}", extra: #","url":"https://example.com""#).missing)
    }
}
