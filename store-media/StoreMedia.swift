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
    func action(_ doc: String, _ label: String, _ name: String, load: Double = 9) {
        open(doc); tap(label); pause(load); shot(name + "-1", tree: true)
        app.swipeUp(); pause(2); shot(name + "-2")
    }
    func testCompress() { action("Mountain photo book", "Compress", "compress") }
    func testSign() { action("Studio rental agreement", "Sign", "sign", load: 14) }
    func testMerge() { action("Balcony garden guide", "Merge with another PDF", "merge") }
    func testImages() { action("Balcony garden guide", "Convert to images", "images", load: 14) }
    func testOCR() { action("Scanned notes", "Make text searchable, Pro", "ocr") }
    func testScan() {
        app.launch(); pause(2); tap("Scan, Paper to PDF", wait: 3); pause(2); shot("scan-empty", tree: true)
        tap("Add pages"); pause(1); tap("Import Photos"); pause(5); shot("scan-picker", tree: true)
    }
}
