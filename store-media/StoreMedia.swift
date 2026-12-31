import XCTest

/// Drives the real app and pictures it. Nothing here ships.
final class StoreMedia: XCTestCase {
    let app = XCUIApplication()
    let out = ProcessInfo.processInfo.environment["SHOTS"] ?? "/tmp/shots"
    let samples = ProcessInfo.processInfo.environment["SAMPLES"] ?? "/tmp/samples"

    override func setUp() {
        continueAfterFailure = true
        try? FileManager.default.createDirectory(atPath: out, withIntermediateDirectories: true)
    }

    func pause(_ s: Double) { Thread.sleep(forTimeInterval: s) }

    func shot(_ name: String, tree: Bool = false) {
        let png = XCUIScreen.main.screenshot().pngRepresentation
        try? png.write(to: URL(fileURLWithPath: "\(out)/\(name).png"))
        if tree {
            try? app.debugDescription.write(toFile: "\(out)/\(name).txt", atomically: true, encoding: .utf8)
        }
    }

    func open(_ name: String) { app.open(URL(fileURLWithPath: "\(samples)/\(name).pdf")); pause(4) }

    @discardableResult
    func tap(_ label: String, wait: Double = 8) -> Bool {
        let hit = app.descendants(matching: .any).matching(NSPredicate(format: "label ==[c] %@", label)).firstMatch
        guard hit.waitForExistence(timeout: wait) else { NSLog("MISSING %@", label); return false }
        hit.tap(); return true
    }

    func testTabs() {
        app.launch(); pause(3); shot("home", tree: true)
        tap("Tools"); pause(2); shot("tools", tree: true)
        tap("Settings"); pause(2); shot("settings", tree: true)
    }
    func testReader() {
        open("Balcony garden guide"); shot("reader-actions", tree: true)
        app.swipeDown(velocity: .fast); pause(2); shot("reader")
    }
    func text(_ part: String) -> XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS[c] %@", part)).firstMatch
    }
    @discardableResult
    func tapText(_ part: String, wait: Double = 8) -> Bool {
        let hit = text(part)
        guard hit.waitForExistence(timeout: wait) else { NSLog("MISSING %@", part); return false }
        for _ in 0..<6 where !hit.isHittable { app.swipeUp(velocity: .slow); pause(0.6) }
        hit.tap(); return true
    }
    func start(_ doc: String, _ label: String, load: Double) { open(doc); tap(label); pause(load) }
    /// Chooses files in the system picker by name.
    func pick(_ names: [String], _ name: String) {
        pause(3); shot(name + "-picker", tree: true)
        if !text(names[0]).waitForExistence(timeout: 3) {
            tap("Browse", wait: 2); pause(1); tapText("On My iP", wait: 3); pause(2)
            shot(name + "-picker2", tree: true)
        }
        for n in names { tapText(n, wait: 4); pause(0.7) }
        if names.count > 1 || app.buttons["Open"].exists { tap("Open", wait: 3) }
        pause(4)
    }
    /// Accepts the system "save to Files" sheet.
    func save(_ name: String, wait: Double = 40) {
        let button = app.buttons["Save"].firstMatch
        let ok = button.waitForExistence(timeout: wait); pause(1.5)
        NSLog("SAVE %@ %@", name, ok ? "sheet" : "NONE"); shot(name + "-save", tree: true)
        if ok { button.tap(); pause(2) }
        if app.buttons["Replace"].exists { app.buttons["Replace"].tap(); pause(1) }
        shot(name + "-done", tree: true)
    }
    func tool(_ title: String) {
        app.launch(); tap("Tools"); pause(1.5)
        let field = app.searchFields.firstMatch; if field.waitForExistence(timeout: 4) { field.tap(); field.typeText(title) }
        pause(1.5); app.cells.containing(NSPredicate(format: "label BEGINSWITH[c] %@", title)).firstMatch.tap(); pause(7)
    }

    func testCompress() {
        start("Mountain photo book", "Compress", load: 8); shot("compress-page", tree: true)
        app.buttons["Compress PDF"].firstMatch.tap(); save("compress")
    }
    func testSign() { start("Studio rental agreement", "Sign", load: 14); shot("sign-page", tree: true) }
    func testMerge() {
        start("Balcony garden guide", "Merge with another PDF", load: 8); shot("merge-page", tree: true)
        tapText("Add More Files"); pick(["Bakery report"], "merge"); shot("merge-two", tree: true)
        tapText("Page Mode"); pause(4); shot("merge-pages", tree: true)
        app.buttons["Merge PDFs"].firstMatch.tap(); save("merge")
    }
    func testImages() {
        start("Balcony garden guide", "Convert to images", load: 8); shot("images-page", tree: true)
        app.buttons["Convert"].firstMatch.tap(); pause(12); shot("images-result", tree: true)
    }
    func testOCR() {
        start("Scanned notes", "Make text searchable", load: 8); shot("ocr-page", tree: true)
        tapText("Start OCR"); pause(25); shot("ocr-result", tree: true)
        tapText("Download Searchable"); save("ocr")
    }
    func testScan() {
        app.launch(); pause(2); tapText("Scan"); pause(2); shot("scan-empty", tree: true)
        tap("Add pages"); pause(1); tap("Import Photos"); pause(6); shot("scan-picker", tree: true)
    }
    func testExtract() {
        tool("Extract pages"); shot("extract-page", tree: true); tapText("select a file"); pick(["Balcony garden guide"], "extract")
        let field = app.webViews.textFields.firstMatch; field.tap(); field.typeText("2-3\n"); shot("extract-ready", tree: true)
        tapText("Extract & Download"); save("extract")
    }
    func testSplit() {
        tool("Split PDF"); tapText("select a file"); pick(["Balcony garden guide"], "split"); shot("split-ready", tree: true)
        let field = app.webViews.textFields.firstMatch; field.tap(); field.typeText("1-2\n")
        app.buttons["Split PDF"].firstMatch.tap(); save("split")
    }
    func testRotate() {
        tool("Rotate pages"); tapText("select a file"); pick(["Bakery report"], "rotate"); shot("rotate-ready", tree: true)
        app.webViews.buttons.element(boundBy: 2).tap(); tapText("Apply Rotations"); save("rotate")
    }
    func testDelete() {
        tool("Delete pages"); tapText("select a file"); pick(["Bakery report"], "delete"); shot("delete-ready", tree: true)
        let field = app.webViews.textFields.firstMatch; field.tap(); field.typeText("1\n"); shot("delete-typed", tree: true)
        app.webViews.buttons["Delete Pages"].firstMatch.tap(); save("delete")
    }
    func testWatermark() { tool("Add watermark"); shot("watermark-page", tree: true) }
}
