import Foundation
import CryptoKit

/// Shared between the sandboxed Safari handler and the host. The handler can
/// read Bridge/ only. It returns a per-profile proof, never the launch secret.
enum Bridge {
    static let appName = "GPT for Safari"
    // Preserve the original bundle and storage identifiers across the rename.
    static let bundleID = "app.safarigpt.Luma"
    static var support: URL {
        var home = FileManager.default.homeDirectoryForCurrentUser
        if let path = getpwuid(getuid())?.pointee.pw_dir {
            home = URL(fileURLWithPath: String(cString: path), isDirectory: true)
        }
        return home.appendingPathComponent("Library/Application Support/Luma", isDirectory: true)
    }
    static var directory: URL { support.appendingPathComponent("Bridge", isDirectory: true) }
    static var connectionFile: URL { directory.appendingPathComponent("connection.json") }
    static var quitMarker: URL { directory.appendingPathComponent("quit-by-user") }

    static func validProfile(_ profile: String) -> Bool {
        profile.utf8.count <= 96 && !profile.isEmpty && profile.utf8.allSatisfy {
            (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 45 || $0 == 95
        }
    }

    static func proof(secret: String, profile: String) -> String {
        let key = SymmetricKey(data: Data(secret.utf8))
        return Data(HMAC<SHA256>.authenticationCode(for: Data(profile.utf8), using: key)).base64EncodedString()
    }
}
