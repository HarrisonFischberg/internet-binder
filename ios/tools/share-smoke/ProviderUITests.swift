import XCTest
final class ProviderUITests: XCTestCase {
    func testPhoto() { share("-photo", "3 exercises · Check screenshot text") }
    func testRecipe() { share("-recipe", "3 ingredients · 2 steps") }
    func testWorkout() { share("-workout", "3 exercises") }
    func share(_ mode: String, _ expected: String) {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-fixtureHost",mode]
        app.launch()
        app.buttons["Send fixture"].tap()
        let binder = app.descendants(matching:.any).matching(NSPredicate(format:"label == 'Binder'")).firstMatch
        XCTAssertTrue(binder.waitForExistence(timeout: 50))
        // The activity row moves as the system inserts suggested destinations.
        sleep(2)
        binder.tap()
        let summary = app.descendants(matching:.any).matching(identifier:"capture.summary").firstMatch
        if !summary.waitForExistence(timeout: 6), binder.isHittable { binder.tap() }
        XCTAssertTrue(summary.waitForExistence(timeout: 30))
        XCTAssertEqual(summary.label, expected)
        if mode == "-recipe" {
            app.buttons["Add a note"].firstMatch.tap()
            app.typeText("Keep this recipe")
        }
        let done = app.buttons["Done"].firstMatch
        done.tap()
        XCTAssertTrue(done.waitForNonExistence(timeout: 10))
    }
}
