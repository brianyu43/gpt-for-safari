import SafariServices
import AppKit
import os

/// Native side of the Safari web extension (runs sandboxed inside Safari's
/// extension host). Its only job is to hand the extension the helper's
/// loopback port and per-launch secret, launching the helper app if needed.
final class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {
    private static let log = Logger(subsystem: "app.safarigpt.Luma.Extension", category: "handler")
    private static let appBundleId = Bridge.bundleID
    private static let connectionFile = Bridge.connectionFile
    private static let quitMarker = Bridge.quitMarker

    func beginRequest(with context: NSExtensionContext) {
        let item = context.inputItems.first as? NSExtensionItem
        let message = item?.userInfo?[SFExtensionMessageKey] as? [String: Any]
        let type = message?["type"] as? String ?? ""
        // Safari runs one extension instance per profile and tells us which one is asking.
        let provided = Self.profileId(item?.userInfo?[SFExtensionProfileKey])
        let profile = provided ?? (message?["fallbackProfile"] as? String ?? "default")
        DispatchQueue.global().async {
            var reply: [String: Any]
            switch type {
            case "connection_info" where Bridge.validProfile(profile):
                reply = Self.connectionInfo()
                if let secret = reply["token"] as? String {
                    reply["token"] = Bridge.proof(secret: secret, profile: profile)
                }
                reply["profile"] = profile
                reply["profileKeyPresent"] = provided != nil
            default: reply = ["error": "unknown request"]
            }
            let response = NSExtensionItem()
            response.userInfo = [SFExtensionMessageKey: reply]
            context.completeRequest(returningItems: [response], completionHandler: nil)
        }
    }

    /// The Safari profile identifier (a UUID) of the extension instance that sent the request.
    static func profileId(_ raw: Any?) -> String? {
        if let u = raw as? UUID { return u.uuidString }
        if let u = raw as? NSUUID { return u.uuidString }
        if let s = raw as? String, !s.isEmpty { return s }
        return nil
    }

    private static func readInfo() -> [String: Any]? {
        guard let d = try? Data(contentsOf: connectionFile),
              let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
              o["port"] is Int, o["token"] is String else { return nil }
        return o
    }

    private static func helperRunning() -> Bool {
        !NSRunningApplication.runningApplications(withBundleIdentifier: appBundleId).isEmpty
    }

    /// Whether the helper that wrote the connection file still runs. The process list above
    /// is not always complete inside the extension's sandbox; launching a helper that already
    /// runs makes macOS send it a "reopen", which shows its settings window.
    private static func writerAlive(_ info: [String: Any]) -> Bool {
        guard let pid = info["pid"] as? Int, pid > 0 else { return false }
        if kill(pid_t(pid), 0) == 0 { return true }
        return errno == EPERM // exists, but the sandbox may not signal it
    }

    /// The extension stops waiting for this answer after 8 s; answer before that, so it shows
    /// the real reason instead of "could not reach the native extension".
    private static let answerWithin: TimeInterval = 7

    private static func launchHelper(until deadline: Date) {
        // Only launch the app containing this extension.
        let appURL = Bundle.main.bundleURL.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        guard Bundle(url: appURL)?.bundleIdentifier == appBundleId else { return }
        let config = NSWorkspace.OpenConfiguration()
        config.activates = false
        config.addsToRecentItems = false
        config.arguments = ["--background"]
        let sem = DispatchSemaphore(value: 0)
        NSWorkspace.shared.openApplication(at: appURL, configuration: config) { _, error in
            if let error { log.error("could not launch helper: \(error.localizedDescription, privacy: .public)") }
            sem.signal()
        }
        _ = sem.wait(timeout: .now() + max(0.5, deadline.timeIntervalSinceNow))
    }

    static func connectionInfo() -> [String: Any] {
        if let info = readInfo(), writerAlive(info) {
            return ["port": info["port"]!, "token": info["token"]!]
        }
        // The app may run without a readable connection file yet (it is just starting): don't
        // launch it a second time.
        if helperRunning() {
            let until = Date().addingTimeInterval(answerWithin)
            while Date() < until {
                usleep(150_000)
                if let info = readInfo(), writerAlive(info) { return ["port": info["port"]!, "token": info["token"]!] }
            }
            return ["error": "\(Bridge.appName)를 준비 중입니다. 잠시 후 자동으로 연결합니다."]
        }
        // The user quit the app: don't start it again behind their back.
        if FileManager.default.fileExists(atPath: quitMarker.path) {
            return ["error": "\(Bridge.appName) 앱이 종료되었습니다. 다시 실행한 뒤 연결해 주세요."]
        }
        let deadline = Date().addingTimeInterval(answerWithin)
        let before = (try? FileManager.default.attributesOfItem(atPath: connectionFile.path)[.modificationDate] as? Date) ?? .distantPast
        launchHelper(until: deadline)
        // Wait for the freshly launched helper to publish its connection file.
        while Date() < deadline {
            usleep(150_000)
            let mod = (try? FileManager.default.attributesOfItem(atPath: connectionFile.path)[.modificationDate] as? Date) ?? .distantPast
            if mod > before, let info = readInfo() {
                return ["port": info["port"]!, "token": info["token"]!]
            }
        }
        return ["error": "응용 프로그램에서 \(Bridge.appName)를 열어 주세요. Safari가 다시 연결을 시도합니다."]
    }
}
