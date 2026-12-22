import XCTest

/// The M3.2 vertical slice: save → Library → open the save, on the Simulator.
final class SaveFlowTests: XCTestCase {
    /// A Chrome export made by the extension's own code (ios/tools/make-fixtures.mjs).
    let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        .appendingPathComponent("../KeepsakeKit/Tests/KeepsakeKitTests/Fixtures/chrome-export.json").standardized.path

    override func setUp() { continueAfterFailure = false }

    func launch(seeded: Bool) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["KEEPSAKE_DB"] = "uitest-\(UUID().uuidString)"
        if seeded { app.launchArguments += ["-importOnLaunch", fixture] }
        app.launch()
        return app
    }

    func tab(_ app: XCUIApplication, _ name: String) {
        let button = app.tabBars.buttons[name]
        XCTAssertTrue(button.waitForExistence(timeout: 5))
        button.tap()
    }

    func card(_ app: XCUIApplication, _ title: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch
    }

    func testPlacesReviewFixesWholeQueue() throws {
        let app = XCUIApplication()
        app.launchEnvironment["KEEPSAKE_DB"] = "uitest-\(UUID().uuidString)"
        app.launchArguments += ["-simulatePlaceLookup", "YES", "-ks.appleAIStatus", "unsupported"]
        app.launchArguments += ["-importOnLaunch", fixture.replacingOccurrences(of: "chrome-export.json", with: "place-choices-export.json"), "-ksMode", "dark"]
        app.launch()
        tab(app, "Places")
        let review = card(app, "Review ")
        XCTAssertTrue(review.waitForExistence(timeout: 5))
        review.tap()
        let fix = app.buttons["fixPlacesReview"]
        XCTAssertTrue(fix.waitForExistence(timeout: 5))
        XCTAssertEqual(fix.label, "Fix with AI")
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.lifetime = .keepAlways
        add(shot)
        fix.tap()
        XCTAssertTrue(app.buttons["Turn on OpenStreetMap and continue"].waitForExistence(timeout: 5))
        // Apple Intelligence may finish one of the imported places while this screen opens.
        let count = try XCTUnwrap(Int(review.label.split(separator: " ").last ?? ""))
        let question = count == 1 ? "Fix 1 place in Review?" : "Fix all \(count) places in Review?"
        XCTAssertTrue(app.staticTexts[question].exists)
        app.buttons["Turn on OpenStreetMap and continue"].tap()
        let background = app.buttons["workInBackground"]
        XCTAssertTrue(background.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["aiRunBar"].exists)
        background.tap()
        let bar = app.buttons["aiRunBar"]
        XCTAssertTrue(bar.waitForExistence(timeout: 5))
        bar.tap()
        XCTAssertTrue(background.waitForExistence(timeout: 5))
    }

    func testScrollPlacesReviewFromCard() throws {
        let source = URL(fileURLWithPath: fixture).deletingLastPathComponent().appendingPathComponent("place-choices-export.json")
        var data = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: source)) as? [String: Any])
        let items = try XCTUnwrap(data["items"] as? [String: [String: Any]])
        let sample = try XCTUnwrap(items.values.first { $0["placeChoices"] != nil })
        var places = [String: [String: Any]]()
        for n in 1...12 {
            let id = UUID().uuidString
            var item = sample
            item["id"] = id
            let key = "instagram.com/p/ShopPizza\(n)"
            item["urlKey"] = key
            for field in ["url", "sourceUrl", "canonicalUrl"] { item[field] = "https://www.\(key)/" }
            item["title"] = "Pizza Shop \(n)"
            places[id] = item
        }
        data["items"] = places
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID()).json")
        defer { try? FileManager.default.removeItem(at: file) }
        try JSONSerialization.data(withJSONObject: data).write(to: file)
        let app = XCUIApplication()
        app.launchEnvironment["KEEPSAKE_DB"] = "uitest-\(UUID())"
        app.launchArguments += ["-importOnLaunch", file.path, "-ks.appleAIStatus", "unsupported"]
        app.launch()
        tab(app, "Places")
        let review = card(app, "Review ")
        XCTAssertTrue(review.waitForExistence(timeout: 6))
        review.tap()
        let cards = app.buttons.matching(identifier: "placeReviewCard")
        XCTAssertTrue(cards.element(boundBy: 1).waitForExistence(timeout: 5))
        let second = cards.element(boundBy: 1)
        let start = second.coordinate(withNormalizedOffset: CGVector(dx: 0.45, dy: 0.5))
        let y = second.frame.midY
        start.press(forDuration: 0.15, thenDragTo: start.withOffset(CGVector(dx: -14, dy: -205)), withVelocity: 320, thenHoldForDuration: 0.2)
        XCTAssertTrue(app.buttons["fixPlacesReview"].isHittable)
        XCTAssertLessThan(second.frame.midY, y - 100)
        second.tap()
        XCTAssertTrue(app.staticTexts["Which place is it?"].waitForExistence(timeout: 5))
    }

    func testOpenAPlaceAndStampIt() {
        let app = launch(seeded: true)
        tab(app, "Library")
        XCTAssertTrue(app.staticTexts["Library"].waitForExistence(timeout: 5))
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Places,'")).firstMatch.tap()
        let place = card(app, "Café Azulejo")
        for _ in 0..<6 where !place.isHittable { app.swipeUp() }
        place.tap()
        XCTAssertTrue(app.buttons["Directions"].waitForExistence(timeout: 5), "a place's one primary action")
        let been = app.buttons["Been"]
        XCTAssertTrue(been.exists)
        been.tap()
        XCTAssertTrue(app.buttons["Been, done"].waitForExistence(timeout: 3))
    }

    func testCorrectPlaceAddressFromDetail() {
        let app = launch(seeded: true)
        tab(app, "Library")
        let places = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Places,'")).firstMatch
        XCTAssertTrue(places.waitForExistence(timeout: 5))
        places.tap()
        let place = card(app, "Café Azulejo")
        for _ in 0..<6 where !place.isHittable { app.swipeUp() }
        place.tap()
        XCTAssertTrue(app.buttons["Directions"].waitForExistence(timeout: 5))
        let fix = app.buttons["Fix place"]
        for _ in 0..<3 where !fix.isHittable { app.swipeUp() }
        fix.tap()
        let city = app.textFields["City"]
        XCTAssertTrue(city.waitForExistence(timeout: 5))
        XCTAssertEqual(app.textFields["Street address"].value as? String, "Rua de São Miguel")
        city.tap()
        city.typeText("Alfama")
        app.navigationBars["Fix place"].buttons["Save"].tap()
        let updated = app.staticTexts["Rua de São Miguel, Alfama, Lisboa, Portugal"]
        XCTAssertTrue(updated.waitForExistence(timeout: 5))
        XCTAssertFalse(app.otherElements["Map of Café Azulejo"].exists, "A changed address should drop the previous pin")
        XCTAssertTrue(app.buttons["Directions"].exists, "The corrected street still supports directions")
    }

    func testPasteALinkThenUndo() {
        let app = launch(seeded: false)
        tab(app, "Library")
        XCTAssertTrue(app.staticTexts["Library"].waitForExistence(timeout: 5))
        UIPasteboard.general.url = URL(string: "https://www.youtube.com/watch?v=abcdefghijk")
        let paste = app.buttons["Save the link you copied"]
        XCTAssertTrue(paste.waitForExistence(timeout: 3))
        paste.tap()
        XCTAssertTrue(app.staticTexts["Saved to Videos"].waitForExistence(timeout: 5), "Chrome's rule: anything on YouTube is a video")
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label CONTAINS 'Video'")).firstMatch.waitForExistence(timeout: 3))
        app.buttons["Undo"].tap()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Save something worth coming back to'")).firstMatch.waitForExistence(timeout: 5))
    }

    func testSearchForgivesATypo() {
        let app = launch(seeded: true)
        tab(app, "Library")
        let search = app.textFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("lisbon")
        XCTAssertTrue(app.staticTexts["Showing results for “lisboa”"].waitForExistence(timeout: 5))
        XCTAssertTrue(card(app, "Café Azulejo").exists)
    }

    func testSearchTabFindsASave() {
        let app = launch(seeded: true)
        tab(app, "Search")
        let search = app.textFields["Search your saves"]
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Kinds"].waitForExistence(timeout: 5), "nothing typed: the kinds you have")
        search.tap()
        search.typeText("lisbon")
        XCTAssertTrue(card(app, "Café Azulejo").waitForExistence(timeout: 5))
    }

    func testAppearanceFromHome() {
        let app = launch(seeded: true)
        let button = app.buttons["Appearance"]
        XCTAssertTrue(button.waitForExistence(timeout: 5), "Appearance sits next to Settings on Home")
        button.tap()
        let paper = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Paper & Ink.'")).firstMatch
        XCTAssertTrue(paper.waitForExistence(timeout: 5))
        paper.tap()
        XCTAssertEqual(paper.value as? String, "Selected")
        XCTAssertFalse(app.buttons["Dark"].exists, "each appearance is light or dark on its own")
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Nocturne.'")).firstMatch.tap()
        app.buttons["Done"].tap()
        XCTAssertTrue(app.buttons["Settings"].waitForExistence(timeout: 3))
    }

    func testReviewShowsWhatNeedsACollection() {
        let app = launch(seeded: true)
        tab(app, "Library")
        let review = app.buttons["Review 1"]
        XCTAssertTrue(review.waitForExistence(timeout: 5))
        review.tap()
        XCTAssertTrue(card(app, "Dutch oven").waitForExistence(timeout: 3))
        XCTAssertFalse(card(app, "Café Azulejo").exists)
    }
}
