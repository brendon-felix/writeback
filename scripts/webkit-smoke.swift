import AppKit
import WebKit

final class Smoke: NSObject, NSApplicationDelegate, WKNavigationDelegate {
    var window: NSWindow!
    var webView: WKWebView!
    var tests: [(name: String, source: String)]
    let url: URL
    var started = Date()
    var run = 0

    init(tests: [(name: String, source: String)], url: URL) {
        self.tests = tests
        self.url = url
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        window = NSWindow(contentRect: NSRect(x: 40, y: 120, width: 1060, height: 560),
                          styleMask: [.titled], backing: .buffered, defer: false)
        window.title = "Writeback WebKit smoke test"
        webView = WKWebView(frame: window.contentView!.bounds)
        window.contentView = webView
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(webView)
        webView.navigationDelegate = self
        next()
    }

    // Each test gets a fresh page and its own time limit.
    func next() {
        guard !tests.isEmpty else { exit(0) }
        run += 1
        started = Date()
        webView.load(URLRequest(url: url))
        let current = run, name = tests[0].name
        DispatchQueue.main.asyncAfter(deadline: .now() + 15) {
            guard current == self.run else { return }
            print("\(name): timed out after 15 s")
            exit(1)
        }
    }

    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        let script = "return JSON.stringify(await (\(tests[0].source))({ evaluate: fn => fn() }));"
        view.callAsyncJavaScript(script, arguments: [:], in: nil, in: .page) { result in
            switch result {
            case .success(let value):
                print("\(self.tests.removeFirst().name): \(value) in \(String(format: "%.1f", Date().timeIntervalSince(self.started))) s")
                self.next()
            case .failure(let error):
                print("\(self.tests[0].name): \((error as NSError).userInfo["WKJavaScriptExceptionMessage"] ?? error)")
                exit(1)
            }
        }
    }

    func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        print(error)
        exit(1)
    }
}

var paths = Array(CommandLine.arguments.dropFirst())
let address = paths.last?.hasPrefix("http") == true ? paths.removeLast() : "http://127.0.0.1:1486/scripts/webkit-fixture.html"
let tests = paths.compactMap { path in
    (try? String(contentsOfFile: path, encoding: .utf8)).map { (name: URL(fileURLWithPath: path).lastPathComponent, source: $0) }
}
guard !tests.isEmpty, tests.count == paths.count, let url = URL(string: address) else {
    print("Usage: swift scripts/webkit-smoke.swift path/to/test.js... [fixture URL]")
    exit(2)
}
let app = NSApplication.shared
let smoke = Smoke(tests: tests, url: url)
app.setActivationPolicy(.regular)
app.delegate = smoke
app.run()
