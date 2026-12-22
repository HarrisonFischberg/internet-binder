import Foundation
import Testing
@testable import KeepsakeKit

extension CaptureTests {
    @Test func recipeEditPreservesDraftAndMetadataThroughReadback() async throws {
        let lib = try library()
        let result = try await lib.capture(product: ["url": "https://example.com/recipe-edit", "title": "Soup"])
        let id = try #require(result.save?.id)
        let details: [String: Any] = ["ingredients": ["Water"], "steps": ["Boil."], "totalMinutes": 12,
                                      "source": "ai-draft", "drafted": ["ingredients", "steps"]]
        try await lib.update(id, ["kind": "recipe", "details": details])
        try await lib.editSave(id, patch: ["title": "Onion soup", "ingredients": ["2 onions", "Water"]])
        let edited = try #require(try await lib.detail(id))
        #expect(edited.drafted == ["steps"])
        #expect(edited.item.userFields?.contains("details") == true)
        #expect(edited.item.title == "Onion soup")
        #expect(edited.item.details?["steps"]?.array == [.string("Boil.")])
        #expect(edited.time == "12 min")
        try await lib.editSave(id, patch: ["steps": [], "note": "Serve hot"])
        let saved = try #require(try lib.save(id))
        #expect(saved.details?["ingredients"]?.array == [.string("2 onions"), .string("Water")])
        #expect(saved.details?["steps"]?.array == [])
        #expect(saved.details?["drafted"] == nil)
        #expect(saved.note == "Serve hot")
        #expect(!saved.captureSummary.text.contains("AI draft"))
    }

    @Test func workoutEditsKeepNamesRangesAndRefuseStaleEdits() async throws {
        let lib = try library()
        let result = try await lib.capture(product: ["url": "https://example.com/workout-edit", "title": "Morning"])
        let id = try #require(result.save?.id)
        try await lib.update(id, ["kind": "workout"])
        let rows: [[String: Any]] = [["name": "深蹲", "sets": 3, "reps": 8, "repsMax": 12,
                                      "restSeconds": 30, "restMaxSeconds": 60], ["name": "L-sit", "durationSeconds": 45]]
        try await lib.editSave(id, patch: ["exercises": rows])
        try await lib.update(id, ["note": "Warm up"])
        let detail = try #require(try await lib.detail(id))
        #expect(detail.exercises == ["深蹲 3×8–12 rest 30–60s", "L-sit 45s"])
        #expect(detail.item.details?["source"] == .string("you"))
        await #expect(throws: (any Error).self) {
            try await lib.editSave(id, patch: ["title": "Wrong", "steps": ["Boil"]])
        }
        #expect(try lib.save(id)?.title == "Morning")
    }
}
