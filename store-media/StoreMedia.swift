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
    /// Pictures every main screen in one look, for comparing SDKs.
    func look(_ style: String) {
        let p = "look-" + style.lowercased()
        app.launch(); tap("Settings"); pause(1); tap(style); pause(2); shot(p + "-settings", tree: true)
        if text("days left").exists { press(text("days left")); pause(4); shot(p + "-pro", tree: true); tap("Done"); pause(1.5) }
        tap("Home"); pause(1.5); shot(p + "-home", tree: true)
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Scan'")).firstMatch.tap(); pause(3); shot(p + "-scan")
        app.navigationBars.buttons.firstMatch.tap(); pause(1)
        tap("Tools"); pause(1.5); shot(p + "-tools", tree: true); app.swipeUp(velocity: 900); pause(2); shot(p + "-tools-low")
        open("Balcony garden guide"); pause(1); shot(p + "-actions", tree: true); app.swipeDown(velocity: .fast); pause(2); shot(p + "-reader", tree: true)
        XCUIDevice.shared.orientation = .landscapeLeft; pause(3); shot(p + "-reader-wide")
        XCUIDevice.shared.orientation = .portrait; pause(2)
        tap("Actions"); pause(2); tap("Compress"); _ = web("Balcony garden guide.pdf", .staticText).waitForExistence(timeout: 60); pause(2); shot(p + "-tool")
        app.terminate()
    }
    func testLookLight() { look("Light") }
    func testLookDark() { look("Dark"); app.launch(); tap("Settings"); tap("System") }
    func testReader() {
        open("Balcony garden guide"); shot("reader-actions", tree: true)
        app.swipeDown(velocity: .fast); pause(2); shot("reader")
    }
    /// The part of the screen a finger can reach, below the bars and above the home indicator.
    var reach: ClosedRange<CGFloat> { 130...(app.frame.height - 60) }
    func press(_ e: XCUIElement) {
        e.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
    }
    func text(_ part: String) -> XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS[c] %@", part)).firstMatch
    }
    func web(_ label: String, _ type: XCUIElement.ElementType = .any) -> XCUIElement {
        app.webViews.firstMatch.descendants(matching: type)
            .matching(NSPredicate(format: "label ==[c] %@", label)).firstMatch
    }
    @discardableResult
    func reveal(_ e: XCUIElement, _ name: String, wait: Double = 45) -> Bool {
        guard e.waitForExistence(timeout: wait) else { NSLog("MISSING %@", name); return false }
        for _ in 0..<12 {
            let y = e.frame.midY; if reach.contains(y) { break }
            let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.03, dy: 0.6))
            let by = max(-300, min(300, app.frame.height / 2 - y))
            from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: by)),
                       withVelocity: 500, thenHoldForDuration: 0.3)
        }
        return true
    }
    @discardableResult
    func tapWeb(_ label: String, _ type: XCUIElement.ElementType = .button, wait: Double = 45) -> Bool {
        let e = web(label, type); guard reveal(e, label, wait: wait) else { return false }
        pause(0.4); press(e); return true
    }
    @discardableResult
    func tapText(_ part: String, wait: Double = 8) -> Bool {
        let hit = text(part)
        guard hit.waitForExistence(timeout: wait) else { NSLog("MISSING %@", part); return false }
        press(hit); return true
    }
    func start(_ doc: String, _ label: String, _ ready: String) {
        open(doc); tap(label); reveal(web(ready, .any), ready); pause(2)
    }
    /// Chooses files in the system picker by name, and stays until the picker has gone.
    func pick(_ names: [String], _ name: String, many: Bool = false) {
        func cell(_ n: String) -> XCUIElement { app.cells["\(n), pdf"].firstMatch }
        let first = cell(names[0])
        if !first.waitForExistence(timeout: 8) {
            let browse = app.buttons["Browse"].firstMatch
            if browse.waitForExistence(timeout: 20) { press(browse); pause(2) }
            if !first.waitForExistence(timeout: 6) { tapText("On My iP", wait: 4) }
        }
        guard first.waitForExistence(timeout: 25) else { NSLog("MISSING picker %@", name); shot(name + "-picker", tree: true); return }
        pause(1.5); shot(name + "-picker")
        for n in names { cell(n).tap(); pause(1) }
        for _ in 0..<6 {
            if many { let open = app.buttons["Open"].firstMatch; if open.waitForExistence(timeout: 5) { press(open) } }
            pause(3); if !first.exists { NSLog("PICKED %@", name); return }
            if !many { first.tap() }
        }
        NSLog("MISSING pick %@", name)
    }
    /// iOS 27 names the sheet's button; before that it is the "Save" in the sheet's own bar, or "Move" on some.
    var saveButton: XCUIElement {
        if #available(iOS 27, *) { return app.buttons["DOCPicker.actionButton"].firstMatch }
        return app.navigationBars.buttons["Save"].firstMatch
    }
    /// Accepts the system "save to Files" sheet.
    func save(_ name: String, wait: Double = 40) {
        // The viewer has a Save button of its own, so only the system sheet counts.
        let button = saveButton
        let ok = button.waitForExistence(timeout: wait); pause(1.5)
        NSLog("SAVE %@ %@", name, ok ? "sheet" : "NONE"); shot(name + "-save", tree: true)
        if ok { button.tap(); pause(2) }
        NSLog("ASKED %@ %@", name, app.buttons["Replace"].exists ? "to replace the file" : "nothing")
        if app.buttons["Replace"].exists { app.buttons["Replace"].tap(); pause(1) }
        pause(6); shot(name + "-done", tree: true); keepCopy(name)
    }
    /// Copies the newest file on the phone out, so its contents can be checked.
    func keepCopy(_ name: String) {
        let data = ProcessInfo.processInfo.environment["SIMULATOR_SHARED_RESOURCES_DIRECTORY"] ?? ""
        let groups = URL(fileURLWithPath: data).appendingPathComponent("Containers/Shared/AppGroup"), files = FileManager.default
        var newest: (URL, Date)?
        for group in (try? files.contentsOfDirectory(at: groups, includingPropertiesForKeys: nil)) ?? [] {
            let folder = group.appendingPathComponent("File Provider Storage")
            for file in (try? files.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.contentModificationDateKey])) ?? [] {
                let date = (try? file.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? .distantPast
                if date > newest?.1 ?? .distantPast { newest = (file, date) }
            }
        }
        guard let newest else { NSLog("MISSING saved file %@", name); return }
        NSLog("SAVED %@ as %@", name, newest.0.lastPathComponent)
        let to = URL(fileURLWithPath: "\(out)/saved-\(name).\(newest.0.pathExtension)"); try? files.removeItem(at: to)
        do { try files.copyItem(at: newest.0, to: to) } catch { NSLog("MISSING copy %@", "\(error)") }
    }
    func cancelSave(_ name: String) {
        let button = saveButton
        NSLog("SAVE %@ first %@", name, button.waitForExistence(timeout: 40) ? "sheet" : "NONE"); pause(1.5)
        let close = app.buttons.matching(NSPredicate(format: "label IN {'Cancel', 'Close', 'close'}")).firstMatch
        if close.exists { press(close) } else { shot(name + "-cancel", tree: true); NSLog("MISSING cancel") }
        pause(3); shot(name + "-kept", tree: true)
    }
    /// Opens a tool from the Tools list by scrolling to it.
    func tool(_ title: String) {
        app.launch(); app.buttons["Tools"].firstMatch.tap(); pause(1.5)
        let row = app.staticTexts[title].firstMatch
        for _ in 0..<14 where !(row.exists && row.frame.midY < app.frame.height - 130) { app.swipeUp(velocity: 900); pause(0.5) }
        row.tap()
    }
    func fill(_ value: String) {
        let field = app.webViews.textFields.firstMatch
        guard reveal(field, "text field") else { return }
        press(field); pause(1); field.typeText(value); pause(0.5)
        if app.toolbars.buttons["Done"].exists { app.toolbars.buttons["Done"].tap() } else { field.typeText("\n") }
        pause(1)
    }

    func testCompress() {
        start("Mountain photo book", "Compress", "Compress PDF"); shot("compress-page", tree: true)
        reveal(web("Compress PDF", .button), "Compress button"); shot("compress-button", tree: true)
        tapWeb("Compress PDF"); save("compress")
    }
    /// Opens the agreement in Sign, a second time if the page missed the file on the first.
    func openSign() {
        start("Studio rental agreement", "Sign", "Sign PDF"); pause(6)
        if !web("Studio rental agreement.pdf", .staticText).waitForExistence(timeout: 20) {
            NSLog("EMPTY sign on first open"); shot("sign-empty")
            app.navigationBars.buttons.firstMatch.tap(); pause(1); tap("Actions"); pause(1.5); tap("Sign"); pause(10)
        }
        _ = web("Add signature").waitForExistence(timeout: 60); pause(3)
    }
    /// Types a made-up name as the signature and puts it on the page.
    func testSign() {
        openSign(); shot("sign-page", tree: true)
        reveal(web("Add signature"), "Add signature")
        if app.frame.width > 700 { for _ in 0..<5 { press(web("Zoom Out")); pause(0.6) } }
        let bar = web("Add signature").frame
        let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.03, dy: 0.75))
        from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: -min(330, bar.midY - 170))), withVelocity: 500, thenHoldForDuration: 0.3)
        pause(1); if app.frame.width > 700 { shot("sign-zoom", tree: true) }
        press(web("Add signature")); pause(2.5); shot("sign-1", tree: true)
        NSLog("CUT sign menu"); if web("Add new signature").exists { press(web("Add new signature")); pause(2.5); shot("sign-2", tree: true) }
        let field = app.webViews.textFields.matching(NSPredicate(format: "placeholderValue CONTAINS[c] 'signature' OR label CONTAINS[c] 'signature'")).firstMatch
        if field.waitForExistence(timeout: 10) { press(field); pause(1.5); app.typeText("Mira Lane"); pause(1) } else { NSLog("MISSING signature field") }
        shot("sign-3", tree: true)
        if app.toolbars.buttons["Done"].exists { app.toolbars.buttons["Done"].tap(); pause(1.5) }
        NSLog("CUT sign typed"); press(web("Add", .button)); pause(3); shot("sign-4", tree: true)
        // Drags the signature from the middle of the page onto the line above the printed word.
        let remove = web("Remove signature"), word = web("Signature", .staticText)
        if remove.exists && word.exists {
            let k = word.frame.height / 11, zero = app.coordinate(withNormalizedOffset: .zero)
            let start = zero.withOffset(CGVector(dx: app.frame.width / 2, dy: remove.frame.midY - 24 - 10 * k))
            let end = zero.withOffset(CGVector(dx: word.frame.minX + 50 * k, dy: word.frame.minY - 14 * k))
            let before = remove.frame.midY; NSLog("CUT sign drag")
            // The iPad ignores some drags, so try a few kinds until the signature moves.
            for (hold, speed) in [(0.4, 260.0), (0.05, 260), (0.12, 120), (1.0, 200)] {
                start.press(forDuration: hold, thenDragTo: end, withVelocity: XCUIGestureVelocity(speed), thenHoldForDuration: 0.4)
                pause(1); let moved = remove.exists && abs(remove.frame.midY - before) > 40
                NSLog("DRAG %.2f %@", hold, moved ? "moved" : "still"); if moved { break }
                if !remove.exists { start.tap(); pause(1) }
            }
        } else { NSLog("MISSING signature on page") }
        pause(1.5); shot("sign-drag", tree: true)
        let left = app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.5))
        left.press(forDuration: 0.05, thenDragTo: left.withOffset(CGVector(dx: 0, dy: 70)), withVelocity: 400, thenHoldForDuration: 0.3)
        pause(1); press(web("Add signature")); pause(2); shot("sign-5", tree: true); NSLog("CUT sign end")
        // A save that is called off keeps the signature and claims nothing.
        tapWeb("Save & Download Signed PDF"); cancelSave("sign")
        NSLog("KEPT sign %@ %@", web("Signature", .staticText).exists ? "page" : "GONE", text("successfully").exists ? "CLAIMS SUCCESS" : "no claim")
        tapWeb("Save & Download Signed PDF"); save("sign")
    }
    func testFilmSign() { testSign() }
    /// Fills the first box of a form and saves it.
    func testForms() {
        file("Fill PDF forms", "Market stall form", "forms"); pause(10)
        let box = app.webViews.textFields.matching(NSPredicate(format: "label CONTAINS[c] 'name'")).firstMatch
        let first = box.exists ? box : app.webViews.textFields.element(boundBy: 1)
        if reveal(first, "form box") { press(first); pause(1.5); app.typeText("Honey and jam"); pause(1); shot("forms-typed", tree: true) }
        if app.toolbars.buttons["Done"].exists { app.toolbars.buttons["Done"].tap(); pause(1.5) }
        // The iPad has no Done key, only one that hides the keyboard, in its corner.
        if app.keyboards.firstMatch.exists && app.frame.width > 700 {
            app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: app.frame.width - 32, dy: app.frame.height - 46)).tap(); pause(1.5)
        }
        shot("forms-before-save", tree: true); tapWeb("Save & Download Filled Form"); save("forms")
    }
    /// Opens the viewer tools with a stylesheet that comes late, to see which come up blank.
    func testManyForms() {
        func check(_ name: String) {
            let ok = text("of 1").waitForExistence(timeout: 45)
            NSLog("FORM %@ %@", name, ok ? "shown" : "BLANK"); shot("viewer-\(name)", tree: true)
        }
        file("Fill PDF forms", "Market stall form", "a"); check("forms1")
        file("Add stamps", "Studio rental agreement", "b"); check("stamps")
        open("Studio rental agreement"); tap("Sign"); check("sign")
        file("Fill PDF forms", "Market stall form", "c"); check("forms2")
        file("Fill PDF forms", "Market stall form", "d"); check("forms3")
    }
    func testStamps() {
        file("Add stamps", "Studio rental agreement", "stamps"); pause(15); shot("stamps-late", tree: true)
        tapWeb("Save Stamped PDF"); save("stamps")
    }
    /// Opens tools with the PDF from the reader, as people do, and checks that each one has it.
    func opened(_ label: String, _ title: String) {
        for i in 1...3 {
            open("Studio rental agreement"); tap(label); _ = web(title, .any).waitForExistence(timeout: 60)
            let ok = web("Studio rental agreement.pdf", .staticText).waitForExistence(timeout: 40)
            NSLog("OPENED %@ %d %@", label, i, ok ? "has the PDF" : "EMPTY"); if !ok { shot("opened-\(title)-\(i)", tree: true) }
        }
    }
    func testOpenedCompress() { opened("Compress", "Compress PDF") }
    func testOpenedSign() { opened("Sign", "Sign PDF") }
    func testOpenedMerge() { opened("Merge with another PDF", "Merge PDF") }
    func testOpenedOCR() { opened("Make text searchable", "OCR PDF") }
    func testDark() {
        app.launch(); tap("Settings"); pause(1); tap("Dark"); pause(1.5); shot("dark-settings")
        tap("Home"); pause(1.5); shot("dark-home"); tap("Tools"); pause(1.5); shot("dark-tools")
        open("Mountain photo book"); shot("dark-actions"); tap("Convert to images"); reveal(web("Convert to images"), "dark images"); shot("dark-images")
        app.terminate(); app.launch(); tap("Settings"); tap("System")
    }
    func testOrganize() {
        file("Organize pages", "Balcony garden guide", "organize"); pause(15); shot("organize-late", tree: true)
        app.swipeUp(velocity: 400); pause(3); shot("organize-low", tree: true)
        tapWeb("Save Changes"); save("organize")
    }
    func testFilmOrganize() {
        tool("Organize pages"); pause(2); NSLog("CUT organize page")
        let input = app.webViews.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Choose File'")).firstMatch
        guard reveal(input, "file input") else { return }
        press(input); pick(["Balcony garden guide"], "film-organize"); pause(20); NSLog("CUT organize ready"); pause(6)
        app.swipeUp(velocity: 300); pause(4); NSLog("CUT organize end")
    }
    func testMerge() {
        start("Balcony garden guide", "Merge with another PDF", "Add More Files"); shot("merge-page", tree: true)
        tapWeb("Add More Files"); pick(["Bakery report"], "merge", many: true); shot("merge-two", tree: true)
        tapWeb("Page Mode"); pause(5); reveal(web("Merge PDFs", .button), "merge button")
        for i in 1...4 { pause(12); shot("merge-pages\(i)", tree: true) }
        tapWeb("Merge PDFs"); save("merge")
    }
    func testImages() {
        start("Balcony garden guide", "Convert to images", "Convert to images"); shot("images-page", tree: true)
        tapWeb("Convert to images"); reveal(web("Save all to Photos"), "images result"); pause(4); shot("images-result", tree: true)
    }
    func testOCR() {
        start("Scanned notes", "Make text searchable", "Start OCR"); shot("ocr-page", tree: true)
        tapWeb("English", .any); pause(1); shot("ocr-language", tree: true); tapWeb("Start OCR"); for i in 1...8 { pause(15); shot("ocr-\(i)", tree: true); if text("Searchable PDF").exists { break } }
        tapWeb("Download Searchable PDF"); save("ocr")
    }
    /// Imports the three sample photos of paper, newest group first in the picker.
    func importPaper(_ name: String) {
        app.launch(); pause(2); NSLog("CUT %@ home", name); pause(1.5)
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Scan'")).firstMatch.tap()
        _ = app.buttons["Add pages"].waitForExistence(timeout: 15); pause(1.5); shot(name + "-empty")
        app.buttons["Add pages"].tap(); pause(1); shot(name + "-menu"); app.buttons["Import Photos"].firstMatch.tap()
        let photos = app.images.matching(NSPredicate(format: "label BEGINSWITH 'Photo'"))
        _ = photos.firstMatch.waitForExistence(timeout: 60); pause(4); shot(name + "-picker", tree: true)
        NSLog("CUT %@ picker", name)
        for i in [2, 1, 0] { press(photos.element(boundBy: i)); pause(0.8) }
        shot(name + "-chosen", tree: true)
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: app.frame.width - 38, dy: 110)).tap()
        if !app.staticTexts["Page 1"].waitForExistence(timeout: 30) {
            for label in ["Add", "Done"] { let b = app.buttons[label].firstMatch; if b.exists && b.isHittable { b.tap(); break } }
            _ = app.staticTexts["Page 1"].waitForExistence(timeout: 30)
        }
        pause(3)
        NSLog("CUT %@ pages", name); shot(name + "-pages", tree: true)
    }
    func testScan() {
        importPaper("scan")
        app.staticTexts["Page 1"].tap(); pause(3); shot("scan-edit", tree: true); NSLog("CUT scan edit")
        if app.buttons["B&W"].exists { app.buttons["B&W"].tap(); pause(2.5); shot("scan-bw"); NSLog("CUT scan bw") }
        app.navigationBars.buttons.firstMatch.tap(); pause(2); shot("scan-pages2")
        app.buttons["Export PDF"].tap(); save("scan"); NSLog("CUT scan end")
    }
    func testFilmOpen() {
        app.launch(); pause(2); NSLog("CUT open home"); pause(3)
        open("Balcony garden guide"); NSLog("CUT open actions"); pause(3)
        tap("Convert to images"); reveal(web("Convert to images"), "convert"); pause(1); NSLog("CUT open convert"); pause(2)
        tapWeb("Convert to images"); reveal(web("Save all to Photos"), "images"); pause(1.5); NSLog("CUT open images"); pause(2)
        app.swipeUp(velocity: 500); pause(3); NSLog("CUT open end")
    }
    func testFilmCompress() {
        open("Mountain photo book"); NSLog("CUT compress actions"); pause(2.5)
        tap("Compress"); reveal(web("Mountain photo book.pdf", .staticText), "compress file"); pause(1); NSLog("CUT compress page"); pause(2.5)
        app.swipeUp(velocity: 500); pause(1.5); tapWeb("Compress PDF"); NSLog("CUT compress run"); save("film-compress")
        pause(3); NSLog("CUT compress result"); pause(3); shot("compress-result", tree: true)
    }
    func file(_ title: String, _ doc: String, _ name: String) {
        tool(title)
        let input = app.webViews.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Choose File'")).firstMatch
        guard reveal(input, "file input") else { return }
        let many = input.label == "Choose Files"; pause(2); press(input)
        pick([doc], name, many: many); pause(5); shot(name + "-ready", tree: true)
    }
    func testExtract() { file("Extract pages", "Balcony garden guide", "extract"); fill("2-3"); tapWeb("Extract & Download ZIP"); save("extract") }
    func testSplit() { file("Split PDF", "Balcony garden guide", "split"); fill("1-2"); tapWeb("Split PDF"); save("split") }
    func testRotate() { file("Rotate pages", "Bakery report", "rotate"); tapWeb("Right"); tapWeb("Apply Rotations"); save("rotate") }
    func testDelete() { file("Delete pages", "Balcony garden guide", "delete"); fill("2"); shot("delete-typed", tree: true); tapWeb("Delete Pages & Download"); save("delete") }
    func testWatermark() { file("Add watermark", "Bakery report", "watermark") }
}
