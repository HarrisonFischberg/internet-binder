import XCTest

final class StructuredEditTests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    private func open(_ kind: String, _ title: String) -> XCUIApplication {
        let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../KeepsakeKit/Tests/KeepsakeKitTests/Fixtures/chrome-export.json").standardized.path
        let app = XCUIApplication()
        app.launchEnvironment["KEEPSAKE_DB"] = "uitest-\(UUID())"
        app.launchArguments += ["-importOnLaunch", fixture, "-ks.appleAIStatus", "unsupported"]
        app.launch()
        XCTAssertTrue(app.tabBars.buttons["Library"].waitForExistence(timeout: 6))
        app.tabBars.buttons["Library"].tap()
        app.chip(kind).tap()
        let card = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 5))
        card.tap()
        let edit = app.buttons["edit.details"]
        XCTAssertTrue(edit.waitForExistence(timeout: 5))
        if !edit.isHittable { app.swipeUp() }
        edit.tap()
        return app
    }

    private func change(_ app: XCUIApplication, _ key: String, _ text: String) {
        let field = app.descendants(matching: .any).matching(identifier: key).firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText(text)
    }

    func testRecipeEdit() {
        let app = open("Recipes", "Brown butter pasta")
        change(app, "edit.ingredients", "\nFresh basil\n")
        change(app, "edit.steps", "\nServe warm\n")
        app.buttons["edit.save"].tap()
        XCTAssertTrue(app.buttons["Fresh basil"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Serve warm"].waitForExistence(timeout: 5))
    }

    func testWorkoutEdit() {
        let app = open("Workouts", "Push-up ladder")
        change(app, "edit.exercise", "Weighted ")
        app.buttons["edit.save"].tap()
        let line = app.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] 'weighted' AND label CONTAINS '3×12'")).firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 5))
    }
}
