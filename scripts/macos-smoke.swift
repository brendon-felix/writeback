// Native acceptance test. Run from a logged-in macOS desktop with Accessibility
// permission for the terminal. See README for the isolated release bundle.
import AppKit
import ApplicationServices

let smokeID = "dev.felixb.writeback.smoke"
let files = FileManager.default

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data(("FAIL: " + message + "\n").utf8))
    exit(1)
}

@discardableResult
func waitFor<T>(_ message: String, _ check: () -> T?) -> T {
    let deadline = ProcessInfo.processInfo.systemUptime + 8
    repeat {
        if let result = check() { return result }
        // AppKit delivers foreground-app and launch updates on the run loop.
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.05))
    } while ProcessInfo.processInfo.systemUptime < deadline
    fail(message)
}

func require(_ success: Bool, _ message: String) {
    if !success { fail(message) }
}

func running(_ id: String) -> NSRunningApplication? {
    NSRunningApplication.runningApplications(withBundleIdentifier: id).first
}

func inFront(_ id: String) -> Bool {
    NSWorkspace.shared.frontmostApplication?.bundleIdentifier == id
}

func activate(_ id: String) {
    waitFor("Could not activate \(id)") { () -> Bool? in
        if inFront(id) { return true }
        if let process = running(id), process.isFinishedLaunching { process.activate() }
        return nil
    }
}

func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    AXUIElementCopyAttributeValue(element, name as CFString, &value)
    return value
}

func label(_ element: AXUIElement, _ attributeName: String) -> String {
    attribute(element, attributeName) as? String ?? ""
}

func elements(_ element: AXUIElement) -> [AXUIElement] {
    [element] + (attribute(element, "AXChildren") as? [AXUIElement] ?? []).flatMap(elements)
}

func window() -> AXUIElement? {
    guard let pid = running(smokeID)?.processIdentifier,
          let value = attribute(AXUIElementCreateApplication(pid), "AXFocusedWindow"),
          CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return (value as! AXUIElement)
}

func lookup(_ title: String, role: String? = nil) -> AXUIElement? {
    guard let root = window() else { return nil }
    return elements(root).first { e in
        (role == nil || label(e, "AXRole") == role)
        && ["AXTitle", "AXDescription", "AXValue"].contains { label(e, $0) == title }
    }
}

func position(_ element: AXUIElement) -> CGPoint? {
    guard let value = attribute(element, "AXPosition"), CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
    var point = CGPoint.zero
    return AXValueGetValue(value as! AXValue, .cgPoint, &point) ? point : nil
}

func click(_ title: String, role: String? = "AXButton", right: Bool = false) {
    let e = waitFor("Could not find \(title) (\(role ?? "any role"))") { lookup(title, role: role) }
    guard inFront(smokeID), let point = position(e), let value = attribute(e, "AXSize"),
          CFGetTypeID(value) == AXValueGetTypeID() else { fail("Could not click \(title)") }
    var size = CGSize.zero
    require(AXValueGetValue(value as! AXValue, .cgSize, &size), "Missing size of \(title)")
    let center = CGPoint(x: point.x + size.width / 2, y: point.y + size.height / 2)
    let types: [CGEventType] = right ? [.mouseMoved, .rightMouseDown, .rightMouseUp] : [.mouseMoved, .leftMouseDown, .leftMouseUp]
    for type in types {
        CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: center, mouseButton: right ? .right : .left)?.post(tap: .cghidEventTap)
    }
    Thread.sleep(forTimeInterval: 0.14)
}

func key(_ code: CGKeyCode, _ modifiers: CGEventFlags = [], front: String = smokeID) {
    require(inFront(front), "Foreground changed before sending key \(code); leave the desktop idle")
    for down in [true, false] {
        let event = CGEvent(keyboardEventSource: CGEventSource(stateID: .hidSystemState), virtualKey: code, keyDown: down)!
        event.flags = modifiers
        event.post(tap: .cghidEventTap)
    }
    Thread.sleep(forTimeInterval: 0.08)
}

func paste(_ text: String, confirm: (() -> Bool)? = nil) {
    pasteContent(confirm: confirm) { board in board.setString(text, forType: .string) }
}

func pasteContent(confirm: (() -> Bool)? = nil, write: (NSPasteboard) -> Bool) {
    require(inFront(smokeID), "Writeback lost focus before paste")
    let board = NSPasteboard.general
    let saved = (board.pasteboardItems ?? []).map { item in
        item.types.compactMap { type in item.data(forType: type).map { (type, $0) } }
    }
    board.clearContents()
    require(write(board), "Could not put the fixture on the pasteboard")
    let change = board.changeCount
    key(9, .maskCommand) // V
    if let confirm {
        waitFor("The native dialog did not receive pasted text") { confirm() ? true : nil }
    } else {
        Thread.sleep(forTimeInterval: 0.06)
    }
    if board.changeCount == change {
        board.clearContents()
        if !saved.isEmpty {
            board.writeObjects(saved.map { entries in
                let item = NSPasteboardItem()
                for (type, data) in entries { item.setData(data, forType: type) }
                return item
            })
        }
    }
}

final class AttachmentDragSource: NSView, NSDraggingSource {
    let file: URL
    private(set) var started = false

    init(file: URL) {
        self.file = file
        super.init(frame: NSRect(x: 0, y: 0, width: 120, height: 60))
    }

    required init?(coder: NSCoder) { fatalError("Not loaded from a storyboard") }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) {}

    override func mouseDragged(with event: NSEvent) {
        guard !started else { return }
        started = true
        let item = NSDraggingItem(pasteboardWriter: file as NSURL)
        item.setDraggingFrame(NSRect(x: 45, y: 15, width: 30, height: 30), contents: NSWorkspace.shared.icon(forFile: file.path))
        beginDraggingSession(with: [item], event: event, source: self)
    }

    func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation { .copy }
}

func dropAttachment(_ file: URL, onto target: AXUIElement, confirm: () -> Bool) {
    guard let topLeft = position(target), let screen = NSScreen.screens.first else { fail("Could not locate the drag target") }
    let destination = CGPoint(x: topLeft.x + 10, y: topLeft.y + 7)
    let start = CGPoint(x: destination.x > screen.frame.midX ? destination.x - 180 : destination.x + 180, y: max(115, destination.y - 100))
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let source = AttachmentDragSource(file: file)
    let helper = NSWindow(contentRect: NSRect(x: start.x - 60, y: screen.frame.maxY - start.y - 30, width: 120, height: 60), styleMask: [.titled], backing: .buffered, defer: false)
    helper.isReleasedWhenClosed = false
    helper.level = .floating
    helper.title = "Attachment smoke fixture"
    helper.contentView = source
    helper.orderFrontRegardless()
    defer { helper.close(); activate(smokeID) }

    DispatchQueue.global().async {
        func mouse(_ type: CGEventType, _ at: CGPoint) {
            CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: at, mouseButton: .left)?.post(tap: .cghidEventTap)
        }
        Thread.sleep(forTimeInterval: 0.3)
        mouse(.mouseMoved, start)
        mouse(.leftMouseDown, start)
        for step in 1...25 {
            let t = Double(step) / 25
            Thread.sleep(forTimeInterval: 0.035)
            mouse(.leftMouseDragged, CGPoint(x: start.x + (destination.x - start.x) * t, y: start.y + (destination.y - start.y) * t))
        }
        Thread.sleep(forTimeInterval: 0.25)
        mouse(.leftMouseUp, destination)
    }
    let deadline = Date().addingTimeInterval(6)
    while !confirm(), Date() < deadline {
        if let event = app.nextEvent(matching: .any, until: Date().addingTimeInterval(0.05), inMode: .default, dequeue: true) { app.sendEvent(event) }
    }
    require(source.started, "The synthetic AppKit drag did not start")
    require(confirm(), "The native file drop did not embed its attachment")
}

func quickOpen(_ title: String, group: String = "Workspace") {
    key(35, .maskCommand) // P
    waitFor("Quick Open was not visible") { lookup("Find a note", role: "AXTextField") }
    paste(title)
    click("\(title) \(group)")
    waitFor("Quick Open did not dismiss") { lookup("Find a note", role: "AXTextField") == nil ? true : nil }
}

func currentLine() -> Int? {
    guard let root = window() else { return nil }
    return elements(root).compactMap { element in
        let text = label(element, "AXValue")
        return text.hasPrefix("Ln ") ? Int(text.dropFirst(3)) : nil
    }.first
}

let noteOnly = CommandLine.arguments.dropFirst(2).elementsEqual(["--new-note-only"])
let webEmbeds = CommandLine.arguments.dropFirst(2).elementsEqual(["--web-embeds"])
let vaultOnly = webEmbeds || CommandLine.arguments.dropFirst(2).elementsEqual(["--vault-only"])
require(CommandLine.arguments.count == 2 || noteOnly || vaultOnly, "Usage: swift scripts/macos-smoke.swift '/path/to/Writeback Smoke.app' [--new-note-only | --vault-only | --web-embeds]")
require(AXIsProcessTrusted(), "Grant the terminal Accessibility permission, then run again")
let bundleURL = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
require(Bundle(url: bundleURL)?.bundleIdentifier == smokeID, "Use the isolated \(smokeID) bundle, not your normal app")
require(running(smokeID) == nil, "Quit the smoke bundle before starting a new run")

func readyWorkspace() -> AXUIElement? {
    lookup("Markdown note", role: "AXTextArea") ?? lookup("Create or open a note", role: "AXGroup")
}

func launch() {
    let open = Process()
    open.executableURL = URL(fileURLWithPath: "/usr/bin/open")
    open.arguments = [bundleURL.path]
    do { try open.run(); open.waitUntilExit() } catch { fail("Launch failed: \(error)") }
    require(open.terminationStatus == 0, "Could not open the smoke bundle")
    waitFor("The smoke bundle did not start") { running(smokeID) }
    activate(smokeID)
    waitFor("The workspace did not load") {
        readyWorkspace() ?? lookup("Use Preview Workspace", role: "AXButton")
    }
    if !vaultOnly, lookup("Use Preview Workspace", role: "AXButton") != nil {
        click("Use Preview Workspace")
        waitFor("The preview workspace did not open") { readyWorkspace() }
    }
}

func checkTrafficLights() {
    guard let w = window(), let originalSize = attribute(w, "AXSize") else { fail("Window size unavailable") }
    func aligned() -> Bool {
        guard let origin = position(w) else { return false }
        return [("AXCloseButton", 26.0), ("AXMinimizeButton", 49.0), ("AXZoomButton", 72.0)].allSatisfy { role, expectedX in
            guard let raw = attribute(w, role), CFGetTypeID(raw) == AXUIElementGetTypeID(),
                  let topLeft = position(raw as! AXUIElement),
                  let value = attribute(raw as! AXUIElement, "AXSize"),
                  CFGetTypeID(value) == AXValueGetTypeID() else { return false }
            var size = CGSize.zero
            guard AXValueGetValue(value as! AXValue, .cgSize, &size) else { return false }
            return abs(topLeft.x + size.width / 2 - origin.x - expectedX) < 0.5
                && abs(topLeft.y + size.height / 2 - origin.y - 26) < 0.5
        }
    }
    waitFor("Traffic lights did not align with the unified titlebar") { aligned() ? true : nil }
    var smaller = CGSize(width: 1010, height: 740)
    let value = AXValueCreate(.cgSize, &smaller)!
    let result = AXUIElementSetAttributeValue(w, "AXSize" as CFString, value)
    require(result == .success, "Could not resize the workspace window")
    waitFor("Window did not resize") { () -> Bool? in
        guard let value = attribute(w, "AXSize"), CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
        var size = CGSize.zero
        return AXValueGetValue(value as! AXValue, .cgSize, &size) && size == smaller ? true : nil
    }
    waitFor("Traffic lights moved off the titlebar centerline after resize") { aligned() ? true : nil }
    require(AXUIElementSetAttributeValue(w, "AXSize" as CFString, originalSize) == .success, "Could not restore the window size")
    print("PASS native traffic lights aligned with the 52 pt titlebar before and after resize")
}

func quit() {
    key(12, .maskCommand) // Q
    waitFor("The smoke bundle did not quit") { running(smokeID) == nil ? true : nil }
}

func exerciseVault() throws {
    let folder = files.temporaryDirectory.appendingPathComponent("Writeback Vault \(UUID().uuidString)")
    let nested = folder.appendingPathComponent("Nested")
    let attachments = folder.appendingPathComponent("Attachments")
    try files.createDirectory(at: nested, withIntermediateDirectories: true)
    try files.createDirectory(at: attachments, withIntermediateDirectories: true)
    defer { try? files.removeItem(at: folder) }
    let body = "A synthetic note in a nested folder."
    let existing = folder.appendingPathComponent("Untitled.md")
    let note = body + "\n\n![[Diagram.png#invert|48]]\n\n![[Attachments/Diagram.png|Fixed image|40x28]]\n\nAn equation: $x^2$.\n\n![[Excerpt#^passage]]\n\n![[Vector.svg#invert|40]]\n\n![[Paper.pdf#page=1&height=180]]\n\n![[Map.canvas]]\n\n```query\nunique-embed-needle\n```\n\n```mermaid\nflowchart LR\nA --> B\n```"
    try Data(note.utf8).write(to: nested.appendingPathComponent("Field notes.md"))
    try Data("A passage from another note. ^passage\n\nThis is outside the block. unique-embed-needle".utf8).write(to: nested.appendingPathComponent("Excerpt.md"))
    let raster = Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLrtAAAAABJRU5ErkJggg==")!
    try raster.write(to: attachments.appendingPathComponent("Diagram.png"))
    let svg = "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"4\" height=\"2\"><rect width=\"4\" height=\"2\" fill=\"#b23b3b\"/></svg>"
    try Data(svg.utf8).write(to: attachments.appendingPathComponent("Vector.svg"))
    let canvas = #"{"nodes":[{"id":"a","type":"text","x":0,"y":0,"width":80,"height":40,"text":"Do not render this"}],"edges":[]}"#
    try Data(canvas.utf8).write(to: attachments.appendingPathComponent("Map.canvas"))
    let pdfURL = attachments.appendingPathComponent("Paper.pdf") as CFURL
    var mediaBox = CGRect(x: 0, y: 0, width: 120, height: 100)
    guard let pdf = CGContext(pdfURL, mediaBox: &mediaBox, nil) else { fail("Could not create fixture PDF") }
    pdf.beginPDFPage(nil)
    pdf.setFillColor(red: 0.1, green: 0.4, blue: 0.7, alpha: 1)
    pdf.fill(CGRect(x: 10, y: 10, width: 60, height: 30))
    pdf.endPDFPage()
    pdf.closePDF()
    try Data("Keep this file".utf8).write(to: existing)

    launch()
    key(31, [.maskCommand, .maskAlternate]) // Option-Command-O: Open Folder as Vault
    waitFor("The native folder chooser did not open") {
        window().flatMap { root in elements(root).first { label($0, "AXRole") == "AXSheet" || label($0, "AXSubrole") == "AXDialog" } }
    }
    key(5, [.maskCommand, .maskShift]) // Go to Folder
    waitFor("Go to Folder did not open") {
        window().flatMap { root in elements(root).first { label($0, "AXRole") == "AXTextField" && attribute($0, "AXFocused") as? Bool == true } }
    }
    key(0, .maskCommand) // Select old path, if any
    paste(folder.path) { lookup(folder.path, role: "AXTextField") != nil }
    key(36)
    let accept = waitFor("The folder chooser did not return from Go to Folder") {
        lookup("Open", role: "AXButton") ?? lookup("Choose", role: "AXButton")
    }
    require(AXUIElementPerformAction(accept, kAXPressAction as CFString) == .success, "Could not accept the folder chooser")
    waitFor("The selected vault did not show its folder tree") { lookup("Nested", role: "AXButton") }
    require(lookup("Field notes.md", role: "AXButton") == nil, "A collapsed folder showed its note")
    click("Nested")
    waitFor("The expanded folder did not show its note") { lookup("Field notes.md", role: "AXButton") }
    quickOpen("Field notes", group: "Nested/Field notes.md")
    waitFor("Quick Open did not load the nested note") { lookup(body, role: "AXStaticText") }
    waitFor("The sized wikilink did not find the image in Attachments") { lookup("Diagram.png", role: "AXImage") }
    waitFor("The explicit attachment path did not render with its alt text") { lookup("Fixed image", role: "AXImage") }
    waitFor("The wiki block embed did not render from the other note") { lookup("A passage from another note.", role: "AXStaticText") }
    require(lookup("This is outside the block.", role: "AXStaticText") == nil, "The block embed showed unrelated note content")
    waitFor("The SVG #invert embed did not render from Attachments") { lookup("Vector.svg", role: "AXImage") }
    waitFor("The packaged PDF worker did not render the requested page") { lookup("PDF page 1 of 1") }
    waitFor("The Canvas preview did not render from Attachments") { lookup("Canvas with 1 nodes and 0 connections") }
    waitFor("The packaged search embed did not find the other note") { lookup("1 matching note") }
    waitFor("The packaged Mermaid diagram did not render") { lookup("Mermaid diagram", role: "AXImage") }

    click("Nested", right: true)
    click("New folder…")
    waitFor("New folder did not offer a name field") { lookup("Name", role: "AXTextField") }
    paste("Ideas") { lookup("Ideas", role: "AXTextField") != nil }
    click("Create")
    let ideas = nested.appendingPathComponent("Ideas")
    waitFor("New folder was not created on disk") { files.fileExists(atPath: ideas.path) ? true : nil }
    click("Ideas", right: true)
    click("New note here…")
    waitFor("New note did not offer a name field") { lookup("Name", role: "AXTextField") }
    paste("Draft") { lookup("Draft", role: "AXTextField") != nil }
    click("Create")
    let draft = ideas.appendingPathComponent("Draft.md")
    waitFor("Named note was not created in Ideas") { files.fileExists(atPath: draft.path) ? true : nil }
    click("Draft.md", right: true)
    click("Rename…")
    waitFor("Rename did not offer the original filename") { lookup("Draft.md", role: "AXTextField") }
    key(0, .maskCommand) // Select filename
    paste("Updated.md") { lookup("Updated.md", role: "AXTextField") != nil }
    click("Rename")
    let updated = ideas.appendingPathComponent("Updated.md")
    waitFor("Renaming the note did not move it on disk") {
        !files.fileExists(atPath: draft.path) && files.fileExists(atPath: updated.path) ? true : nil
    }
    key(43, [.maskCommand]) // Settings
    click("Files and links", role: nil)
    click("Move to system trash", role: "AXPopUpButton")
    key(125) // Down: Move to vault trash
    key(36) // Return
    waitFor("Did not select the vault trash destination") {
        lookup("Move to vault trash (.trash)", role: "AXPopUpButton")
    }
    click("Close settings")
    click("Ideas", right: true)
    click("Move to Trash…")
    click("Move to Trash")
    let trash = folder.appendingPathComponent(".trash")
    waitFor("Trashed folder did not leave the original location") { !files.fileExists(atPath: ideas.path) ? true : nil }
    require(files.fileExists(atPath: trash.appendingPathComponent("Ideas/Updated.md").path), "Trashed folder did not retain the renamed note")

    key(45, .maskCommand) // New Note
    waitFor("New note did not open in the selected folder") {
        lookup("Untitled 2", role: "AXButton")
    }
    let content = "Vault test\n\nSave this in the selected root."
    paste(content)
    let newFile = folder.appendingPathComponent("Untitled 2.md")
    waitFor("New note was not saved to the vault root") {
        (try? Data(contentsOf: newFile)) == Data(content.utf8) ? true : nil
    }
    require((try? Data(contentsOf: existing)) == Data("Keep this file".utf8), "An existing file was overwritten")
    quit()
    launch()
    waitFor("Relaunch did not restore the vault and active note") {
        lookup("Save this in the selected root.", role: "AXStaticText")
    }
    let downloaded = attachments.appendingPathComponent("Downloaded #1.png")
    try raster.write(to: downloaded)
    key(43, [.maskCommand]) // Command-comma: Settings
    click("Insert attachment")
    paste("Downloaded #1") { lookup("Embed Attachments/Downloaded #1.png", role: "AXButton") != nil }
    click("Embed Attachments/Downloaded #1.png")
    waitFor("A file saved directly into the vault was not embedded") {
        (try? String(contentsOf: newFile, encoding: .utf8))?.contains("![](/Attachments/Downloaded%20%231.png)") == true ? true : nil
    }
    require(!files.fileExists(atPath: folder.appendingPathComponent("Downloaded #1.png").path), "Existing attachment was copied instead of linked")

    let outside = files.temporaryDirectory.appendingPathComponent("Writeback Clipboard \(UUID().uuidString).png")
    defer { try? files.removeItem(at: outside) }
    try raster.write(to: outside)
    let copied = folder.appendingPathComponent(outside.lastPathComponent)
    pasteContent(confirm: { lookup("Insert attachment", role: "AXButton") != nil }) { board in board.writeObjects([outside as NSURL]) }
    require(!files.fileExists(atPath: copied.path), "Clipboard attachment was written before confirmation")
    click("Insert attachment")
    waitFor("Pasting a Finder file did not insert the copied attachment") {
        (try? String(contentsOf: newFile, encoding: .utf8))?.contains("![[/\(outside.lastPathComponent)]]") == true ? true : nil
    }
    require((try? Data(contentsOf: copied)) == raster, "Pasted file bytes changed")
    let priorCount = try files.contentsOfDirectory(atPath: folder.path).filter { $0.hasSuffix(".png") }.count
    pasteContent(confirm: { lookup("Insert attachment", role: "AXButton") != nil }) { board in board.setData(raster, forType: .png) }
    require((try? files.contentsOfDirectory(atPath: folder.path).filter { $0.hasSuffix(".png") }.count) == priorCount, "PNG was written before confirmation")
    click("Insert attachment")
    waitFor("Pasting raw PNG clipboard data did not insert another embed") {
        let saved = (try? String(contentsOf: newFile, encoding: .utf8)) ?? ""
        return saved.components(separatedBy: "![[/").count == 3 ? true : nil
    }
    print("PASS pasted a Finder file and raw PNG bytes, and embedded a file downloaded to the vault in place")
    let dropped = files.temporaryDirectory.appendingPathComponent("Writeback Drag \(UUID().uuidString).png")
    defer { try? files.removeItem(at: dropped) }
    try raster.write(to: dropped)
    let target = waitFor("Could not find the text to drop onto") { lookup("Save this in the selected root.", role: "AXStaticText") }
    dropAttachment(dropped, onto: target) { lookup("Insert attachment", role: "AXButton") != nil }
    click("Insert attachment")
    waitFor("The native drop did not insert an attachment") {
        (try? String(contentsOf: newFile, encoding: .utf8))?.contains("![[/\(dropped.lastPathComponent)]]") == true ? true : nil
    }
    require((try? Data(contentsOf: folder.appendingPathComponent(dropped.lastPathComponent))) == raster, "Dropped file bytes changed")
    print("PASS copied and embedded a file delivered by a native AppKit drag")
    if webEmbeds {
        key(45, .maskCommand) // New Note, so the web test changes only a synthetic note.
        paste("Web embed fixture\n\n<iframe src=\"https://example.com/\" title=\"Fixture page\" height=\"250\"></iframe>\n\n![](https://x.com/obsdmd/status/1580548874246443010)\n\nEnd of fixture.")
        waitFor("The packaged embed controls did not appear") { lookup("Load preview: Fixture page", role: "AXButton") }
        func framedText() -> AXUIElement? {
            window().flatMap { root in elements(root).first { label($0, "AXRole") == "AXStaticText" && label($0, "AXValue").contains("use in documentation examples") } }
        }
        require(framedText() == nil && lookup("Obsidian 1.0 is live!") == nil, "Web content appeared without consent")
        click("Load preview: Fixture page")
        waitFor("The bundled WebView did not load the framed site", framedText)
        click("Unload preview: Fixture page")
        waitFor("Unloading did not remove the frame") { framedText() == nil ? true : nil }
        click("Load preview: X / Twitter post")
        waitFor("The packaged app did not load the public post text") {
            window().flatMap { root in elements(root).first { label($0, "AXValue").contains("Obsidian 1.0 is live!") } }
        }
        print("PASS packaged HTTPS iframe (load/unload) and sanitized X post preview")
        key(45, .maskCommand)
        paste("YouTube fixture\n\n![](https://www.youtube.com/watch?v=M7lc1UVf-VE)\n\nEnd of video fixture.")
        let title = "YouTube Developers Live: Embedded Web Player Customization"
        waitFor("YouTube card did not appear") { lookup("Load player", role: "AXButton") }
        require(lookup(title) == nil, "YouTube loaded without a click")
        click("Load player")
        waitFor("YouTube player did not load") { lookup(title) }
        click("Play video")
        waitFor("YouTube did not advance playback") {
            window().flatMap { root in elements(root).first { item in
                ["AXValue", "AXDescription", "AXTitle"].contains { key in
                    label(item, key).range(of: "Time elapsed [1-9][0-9]* second", options: .regularExpression) != nil
                }
            } }
        }
        click("Unload player")
        waitFor("YouTube player was not removed") { lookup(title) == nil ? true : nil }
        print("PASS inline YouTube advanced playback before unloading")
    }
    quit()
    print("PASS opened a temporary vault, expanded folders, created and renamed a nested note, trashed its folder without losing contents, saved exact bytes, and restored the vault")
}

if vaultOnly {
    do { try exerciseVault() } catch { fail(String(describing: error)) }
    exit(0)
}

let token = String(UUID().uuidString.prefix(8))
let title = "Smoke \(token)"
let thought = "\(title)\nCompare brass and nylon before drilling."
let root = files.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/\(smokeID)/Preview workspace")
let noteDirectory = root.appendingPathComponent("Workspace")
let hub = root.appendingPathComponent("Workspace/project.md")

launch()
checkTrafficLights()
let mainPosition = window().flatMap(position)
func tabCount() -> Int {
    guard let tabs = lookup("Vertical note tabs") else { return 0 }
    return elements(tabs).filter { label($0, "AXDescription").hasPrefix("Close ") }.count
}
let beforeTabs = tabCount()
key(45, .maskCommand) // N
waitFor("New note did not open a fresh tab in the current window") {
    guard let current = window(), label(current, "AXTitle") == "Writeback", position(current) == mainPosition,
          tabCount() == beforeTabs + 1,
          let editor = lookup("Markdown note", role: "AXTextArea"), label(editor, "AXValue").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil as Bool? }
    return true
}
paste(thought)
let noteFile = waitFor("New note did not receive and save the exact Markdown") {
    ((try? files.contentsOfDirectory(at: noteDirectory, includingPropertiesForKeys: nil)) ?? [])
        .first { $0.lastPathComponent.hasPrefix("note-") && (try? Data(contentsOf: $0)) == Data(thought.utf8) }
}
let noteID = noteFile.deletingPathExtension().lastPathComponent
print("PASS New Note opens in the existing window, focuses editing, and saves exact Markdown")

key(13, .maskCommand) // W
waitFor("Closing the note must leave the other tabs open") { tabCount() == beforeTabs ? true : nil }
quickOpen(title)
waitFor("Quick Open did not load the saved note text") { lookup("Compare brass and nylon before drilling.", role: "AXStaticText") }
if noteOnly {
    quit()
    print("PASS New Note, tab close, and Quick Open")
    exit(0)
}
quickOpen("Desk Lamp")
key(35, [.maskCommand, .maskShift]) // P
waitFor("Command palette did not open") { lookup("Find a command") }
paste("vim mode") { lookup("Enable Vim Editing") != nil || lookup("Disable Vim Editing") != nil }
key(lookup("Enable Vim Editing") != nil ? 36 : 53) // Enable Vim, or dismiss if already enabled.
if lookup("Switch to Source", role: "AXButton") != nil { click("Switch to Source") }
key(53); key(5, .maskShift); key(31) // Escape, G, o
let lines = (1...58).map { "Smoke \(token) project progress \($0)" }.joined(separator: "\n")
paste(lines + "\nResume here: ")
key(53)
key(40, .maskCommand) // K
waitFor("Insert wikilink did not open") { lookup("Find a note", role: "AXTextField") }
paste(title)
waitFor("Link picker did not find the note") { lookup("\(title) Workspace", role: "AXButton") }
key(36)
let wiki = "[[\(noteID)|\(title)]]"
let hubBytes = waitFor("Vim edit and inserted wikilink were not saved to Desk Lamp") { () -> Data? in
    guard let bytes = try? Data(contentsOf: hub),
          let string = String(data: bytes, encoding: .utf8), string.contains(lines), string.contains(wiki) else { return nil }
    return bytes
}
click("Switch to Live Preview")
key(29) // Vim 0 moves away from the link to render its alias.
// Sample the final viewport, not a frame of the keyboard scroll animation.
RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.3))
let linkPosition = waitFor("Live Preview did not render the linked alias") { lookup(title, role: "AXLink").flatMap(position) }
require((try? Data(contentsOf: hub)) == hubBytes, "Changing display modes mutated the Markdown bytes")
let beforeLine = waitFor("The hub should be scrolled to the appended progress") { currentLine().flatMap { $0 > 58 ? $0 : nil } }
click(title, role: "AXLink")
waitFor("Clicking the alias did not reopen the note body") { lookup("Compare brass and nylon before drilling.", role: "AXStaticText") }
quickOpen("Desk Lamp")
let returnPosition = waitFor("Switching back did not return to the same caret and viewport (expected line \(beforeLine), y=\(linkPosition.y))") { () -> CGPoint? in
    guard currentLine() == beforeLine, let point = lookup(title, role: "AXLink").flatMap(position),
          abs(point.y - linkPosition.y) <= 2 else { return nil }
    return point
}
print("PASS Quick Open, Vim edit, persisted wikilink, unchanged Source/Live bytes, click through and return to line \(beforeLine)")

quit()
launch()
waitFor("Relaunch did not restore the active hub, caret line, and viewport") { () -> Bool? in
    guard currentLine() == beforeLine, let point = lookup(title, role: "AXLink").flatMap(position),
          abs(point.y - returnPosition.y) <= 2 else { return nil }
    return true
}
print("PASS relaunch restored Desk Lamp at line \(beforeLine) and the same viewport")

click("Switch to Source")
key(53); key(5, .maskShift); key(31) // Escape, G, o
let lastEdit = "Smoke \(token) immediate quit"
paste(lastEdit)
quit()
require((try? String(contentsOf: hub, encoding: .utf8))?.contains(lastEdit) == true,
        "The last Markdown edit was lost on immediate quit")
print("PASS immediate quit flushed the last edit before process exit")
print("PASS native create note → return → resume (\(token))")
