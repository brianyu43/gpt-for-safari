// A fresh offscreen WebKit context. Test only the production content bundle,
// not Safari extension permissions, toolbar integration or account access.
import AppKit
import WebKit

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data("WebKit smoke test failed — \(message)\n".utf8))
    exit(1)
}

func read(_ file: String) -> String {
    do { return try String(contentsOfFile: file, encoding: .utf8) }
    catch { fail("Cannot read \(file): \(error)") }
}

@MainActor
final class WebKitCheck: NSObject, WKNavigationDelegate {
    let isolated = WKContentWorld.world(name: "LumaSmoke")
    let view: WKWebView
    private var ran = false

    override init() {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        for file in ["tests/webkit/bootstrap.js", "extension/dist/content.js"] {
            let script = WKUserScript(source: read(file), injectionTime: .atDocumentEnd,
                                      forMainFrameOnly: true, in: isolated)
            configuration.userContentController.addUserScript(script)
        }
        view = WKWebView(frame: NSRect(x: 0, y: 0, width: 1200, height: 780), configuration: configuration)
        super.init()
        view.navigationDelegate = self
    }

    func run() {
        // A base URL gives WebKit a secure context and normal URL resolution.
        // All bytes are local. CSP blocks requests and the iframe is about:blank.
        let base = URL(string: "https://luma.invalid/article")!
        view.loadHTMLString(read("tests/webkit/fixture.html"), baseURL: base)
        DispatchQueue.main.asyncAfter(deadline: .now() + 30) { fail("Test timed out") }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard !ran else { return }
        ran = true
        Task { @MainActor in
            do {
                let suite = read("tests/webkit/checks.js")
                for phase in ["open", "narrow", "restore", "actions", "close"] {
                    if phase == "narrow" { view.setFrameSize(NSSize(width: 540, height: 780)) }
                    if phase == "restore" { view.setFrameSize(NSSize(width: 1200, height: 780)) }
                    let result = try await view.callAsyncJavaScript(suite, arguments: ["phase": phase],
                                                                  in: nil, contentWorld: isolated)
                    guard let report = result as? String else { fail("Missing result for \(phase)") }
                    print(report)
                    if phase == "open" {
                        let isolation = try await view.evaluateJavaScript("""
                            !window.__lumaHandle && !window.browser && !window.__harness &&
                            document.querySelector("luma-chat-panel").shadowRoot === null
                            """)
                        guard isolation as? Bool == true else { fail("Page has access to isolated extension state") }
                        print("✓ Web content has no access to the extension handler or shadow root")
                    }
                }
                print("WebKit content smoke test passed")
                exit(0)
            } catch { fail("\((error as NSError).userInfo)") }
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        fail(error.localizedDescription)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        fail(error.localizedDescription)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        fail("The isolated web content process stopped")
    }
}

MainActor.assumeIsolated {
    let application = NSApplication.shared
    application.setActivationPolicy(.prohibited)
    let smoke = WebKitCheck()
    smoke.run()
    withExtendedLifetime(smoke) { application.run() }
}
