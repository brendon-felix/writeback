import AppKit
import WebKit

final class Smoke: NSObject, NSApplicationDelegate, WKNavigationDelegate {
    var window: NSWindow!
    var webView: WKWebView!
    let source: String
    let url: URL

    init(source: String, url: URL) {
        self.source = source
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
        webView.load(URLRequest(url: url))
        DispatchQueue.main.asyncAfter(deadline: .now() + 15) {
            FileHandle.standardError.write(Data("WebKit smoke test timed out.\n".utf8))
            exit(1)
        }
    }

    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        let script = "return JSON.stringify(await (\(source))({ evaluate: fn => fn() }));"
        view.callAsyncJavaScript(script, arguments: [:], in: nil, in: .page) { result in
            switch result {
            case .success(let value): print(value); exit(0)
            case .failure(let error): print(error); exit(1)
            }
        }
    }

    func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        print(error)
        exit(1)
    }
}

let args = CommandLine.arguments
let defaultURL = "http://127.0.0.1:1486/scripts/webkit-fixture.html"
guard (2...3).contains(args.count),
      let source = try? String(contentsOfFile: args[1], encoding: .utf8),
      let url = URL(string: args.count == 3 ? args[2] : defaultURL) else {
    print("Usage: swift scripts/webkit-smoke.swift path/to/test.js [fixture URL]")
    exit(2)
}
let app = NSApplication.shared
let smoke = Smoke(source: source, url: url)
app.setActivationPolicy(.regular)
app.delegate = smoke
app.run()
