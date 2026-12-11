// Native acceptance test. Run from a logged-in macOS desktop with Accessibility
// permission for the terminal. See README for the isolated release bundle.
import AppKit
import ApplicationServices

let smokeID = "dev.felixb.writeback.smoke"
let finderID = "com.apple.finder"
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

func click(_ title: String, role: String = "AXButton") {
    let e = waitFor("Could not find \(title) (\(role))") { lookup(title, role: role) }
    guard inFront(smokeID), let point = position(e), let value = attribute(e, "AXSize"),
          CFGetTypeID(value) == AXValueGetTypeID() else { fail("Could not click \(title)") }
    var size = CGSize.zero
    require(AXValueGetValue(value as! AXValue, .cgSize, &size), "Missing size of \(title)")
    let center = CGPoint(x: point.x + size.width / 2, y: point.y + size.height / 2)
    for type: CGEventType in [.mouseMoved, .leftMouseDown, .leftMouseUp] {
        CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: center, mouseButton: .left)?.post(tap: .cghidEventTap)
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

func paste(_ text: String) {
    require(inFront(smokeID), "Writeback lost focus before paste")
    let board = NSPasteboard.general
    let saved = (board.pasteboardItems ?? []).map { item in
        item.types.compactMap { type in item.data(forType: type).map { (type, $0) } }
    }
    board.clearContents()
    board.setString(text, forType: .string)
    let change = board.changeCount
    key(9, .maskCommand) // V
    Thread.sleep(forTimeInterval: 0.06)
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

func focusedCapture() -> AXUIElement? {
    guard inFront(smokeID), let w = window(), label(w, "AXTitle") == "Quick Capture — Writeback" else { return nil }
    return lookup("Thought to capture", role: "AXTextArea")
}

func quickOpen(_ title: String, group: String = "Workspace") {
    key(35, .maskCommand) // P
    waitFor("Quick Open was not visible") { lookup("Find a note", role: "AXTextField") }
    paste(title)
    waitFor("Quick Open did not find \(title)") { lookup("\(title) \(group)", role: "AXButton") }
    key(36) // Return
    waitFor("Quick Open did not dismiss") { lookup("Find a note", role: "AXTextField") == nil ? true : nil }
}

func currentLine() -> Int? {
    guard let root = window() else { return nil }
    return elements(root).compactMap { element in
        let text = label(element, "AXValue")
        return text.hasPrefix("Ln ") ? Int(text.dropFirst(3)) : nil
    }.first
}

require(CommandLine.arguments.count == 2, "Usage: swift scripts/macos-smoke.swift '/path/to/Writeback Smoke.app'")
require(AXIsProcessTrusted(), "Grant the terminal Accessibility permission, then run again")
let bundleURL = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
require(Bundle(url: bundleURL)?.bundleIdentifier == smokeID, "Use the isolated \(smokeID) bundle, not your normal app")
require(running("dev.felixb.writeback") == nil && running("dev.felixb.writeback.acceptance") == nil,
        "Quit other Writeback copies first so the test can register the global shortcut")
require(running(smokeID) == nil, "Quit the smoke bundle before starting a new run")

func launch() {
    let open = Process()
    open.executableURL = URL(fileURLWithPath: "/usr/bin/open")
    open.arguments = [bundleURL.path]
    do { try open.run(); open.waitUntilExit() } catch { fail("Launch failed: \(error)") }
    require(open.terminationStatus == 0, "Could not open the smoke bundle")
    waitFor("The smoke bundle did not start") { running(smokeID) }
    activate(smokeID)
    waitFor("The workspace did not load") { lookup("Quick open", role: "AXButton") }
}

func checkTrafficLights() {
    guard let w = window(), let originalSize = attribute(w, "AXSize") else { fail("Window size unavailable") }
    func aligned() -> Bool {
        guard let origin = position(w) else { return false }
        return [("AXCloseButton", 27.0), ("AXMinimizeButton", 47.0), ("AXZoomButton", 67.0)].allSatisfy { role, expectedX in
            guard let raw = attribute(w, role), CFGetTypeID(raw) == AXUIElementGetTypeID(),
                  let topLeft = position(raw as! AXUIElement),
                  let value = attribute(raw as! AXUIElement, "AXSize"),
                  CFGetTypeID(value) == AXValueGetTypeID() else { return false }
            var size = CGSize.zero
            guard AXValueGetValue(value as! AXValue, .cgSize, &size) else { return false }
            return abs(topLeft.x + size.width / 2 - origin.x - expectedX) < 0.5
                && abs(topLeft.y + size.height / 2 - origin.y - 27) < 0.5
        }
    }
    waitFor("Traffic lights did not align with the sidebar corner") { aligned() ? true : nil }
    var smaller = CGSize(width: 1010, height: 740)
    let value = AXValueCreate(.cgSize, &smaller)!
    let result = AXUIElementSetAttributeValue(w, "AXSize" as CFString, value)
    require(result == .success, "Could not resize the workspace window")
    waitFor("Window did not resize") { () -> Bool? in
        guard let value = attribute(w, "AXSize"), CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
        var size = CGSize.zero
        return AXValueGetValue(value as! AXValue, .cgSize, &size) && size == smaller ? true : nil
    }
    waitFor("Traffic lights moved off the sidebar corner after resize") { aligned() ? true : nil }
    require(AXUIElementSetAttributeValue(w, "AXSize" as CFString, originalSize) == .success, "Could not restore the window size")
    print("PASS native traffic lights aligned with the sidebar before and after resize")
}

func quit() {
    key(12, .maskCommand) // Q
    waitFor("The smoke bundle did not quit") { running(smokeID) == nil ? true : nil }
}

let token = String(UUID().uuidString.prefix(8))
let title = "Smoke \(token)"
let thought = "\(title)\nCompare brass and nylon before drilling."
let root = files.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/\(smokeID)/Preview workspace")
let captureDirectory = root.appendingPathComponent("Capture")
let hub = root.appendingPathComponent("Workspace/project.md")

launch()
checkTrafficLights()
activate(finderID)
key(49, [.maskCommand, .maskShift], front: finderID) // Space
waitFor("Global shortcut did not show Capture") { focusedCapture() }
paste(thought)
waitFor("Capture did not receive typing without a click") { focusedCapture().flatMap { label($0, "AXValue") == thought ? true : nil } }
key(53) // Escape
waitFor("Escape did not return focus to Finder") { inFront(finderID) ? true : nil }
key(49, [.maskCommand, .maskShift], front: finderID)
waitFor("The dismissed draft was not restored verbatim") { focusedCapture().flatMap { label($0, "AXValue") == thought ? true : nil } }
key(36, .maskCommand)
waitFor("Saving did not return focus to Finder") { inFront(finderID) ? true : nil }
let matching = ((try? files.contentsOfDirectory(at: captureDirectory, includingPropertiesForKeys: nil)) ?? [])
    .filter { $0.pathExtension == "md" && (try? Data(contentsOf: $0)) == Data(thought.utf8) }
require(matching.count == 1, "Expected exactly one Markdown file with the exact captured bytes")
let captureID = matching[0].deletingPathExtension().lastPathComponent
print("PASS capture focus, Escape/reopen draft, return to Finder, exact Markdown (\(matching[0].lastPathComponent))")

activate(smokeID)
quickOpen(title, group: "Capture")
waitFor("Quick Open did not load the saved capture text") { lookup("Compare brass and nylon before drilling.", role: "AXStaticText") }
quickOpen("Desk Lamp")
if lookup("Vim off", role: "AXCheckBox") != nil { click("Vim off", role: "AXCheckBox") }
click("Source", role: "AXCheckBox")
key(53); key(5, .maskShift); key(31) // Escape, G, o
let lines = (1...58).map { "Smoke \(token) project progress \($0)" }.joined(separator: "\n")
paste(lines + "\nResume here: ")
key(53)
key(40, .maskCommand) // K
waitFor("Insert wikilink did not open") { lookup("Find a note", role: "AXTextField") }
paste(title)
waitFor("Link picker did not find the capture") { lookup("\(title) Capture", role: "AXButton") }
key(36)
let wiki = "[[\(captureID)|\(title)]]"
let hubBytes = waitFor("Vim edit and inserted wikilink were not saved to Desk Lamp") { () -> Data? in
    guard let bytes = try? Data(contentsOf: hub),
          let string = String(data: bytes, encoding: .utf8), string.contains(lines), string.contains(wiki) else { return nil }
    return bytes
}
click("Live Preview", role: "AXCheckBox")
key(29) // Vim 0 moves away from the link to render its alias.
let linkPosition = waitFor("Live Preview did not render the linked alias") { lookup(title, role: "AXLink").flatMap(position) }
require((try? Data(contentsOf: hub)) == hubBytes, "Changing display modes mutated the Markdown bytes")
let beforeLine = waitFor("The hub should be scrolled to the appended progress") { currentLine().flatMap { $0 > 58 ? $0 : nil } }
click(title, role: "AXLink")
waitFor("Clicking the alias did not reopen the capture body") { lookup("Compare brass and nylon before drilling.", role: "AXStaticText") }
quickOpen("Desk Lamp")
let returnPosition = waitFor("Switching back did not return to the same caret and viewport") { () -> CGPoint? in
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

click("Source", role: "AXCheckBox")
key(53); key(5, .maskShift); key(31) // Escape, G, o
let lastEdit = "Smoke \(token) immediate quit"
paste(lastEdit)
quit()
require((try? String(contentsOf: hub, encoding: .utf8))?.contains(lastEdit) == true,
        "The last Markdown edit was lost on immediate quit")
print("PASS immediate quit flushed the last edit before process exit")
print("PASS native capture → return → resume (\(token))")
