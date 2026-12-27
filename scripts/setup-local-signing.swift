// Opt-in, single-user signing for local builds. No change to certificate
// trust, application credentials, Safari preferences or system keychains.
import Foundation
import Security
import CryptoKit

func stop(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

func requireSuccess(_ status: OSStatus, _ step: String) {
    if status != errSecSuccess { stop("\(step) failed (OSStatus \(status)).") }
}

guard CommandLine.arguments.dropFirst() == ["--create"] else {
    stop("Usage: xcrun swift scripts/setup-local-signing.swift --create")
}
let name = "GPT for Safari Local Code Signing"
let fs = FileManager.default
let home = fs.homeDirectoryForCurrentUser
let folder = home.appendingPathComponent("Library/Application Support/Luma/Signing", isDirectory: true)
let pin = folder.appendingPathComponent("identity.sha1")
let certFile = folder.appendingPathComponent("signer.cer")
let login = home.appendingPathComponent("Library/Keychains/login.keychain-db")
guard !fs.fileExists(atPath: pin.path), !fs.fileExists(atPath: certFile.path) else {
    stop("An enrollment already exists. No key was created.")
}
var keychain: SecKeychain?
requireSuccess(SecKeychainOpen(login.path, &keychain), "Open login Keychain")
guard let keychain else { stop("Login Keychain unavailable.") }
let existing: [String: Any] = [kSecClass as String: kSecClassCertificate,
                               kSecMatchSearchList as String: [keychain], kSecAttrLabel as String: name]
guard SecItemCopyMatching(existing as CFDictionary, nil) == errSecItemNotFound else {
    stop("Cannot confirm the signing certificate is absent. No key was created.")
}
try fs.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
let config = folder.appendingPathComponent(UUID().uuidString + ".cnf")
let settings = """
[req]
prompt = no
distinguished_name = subject
x509_extensions = signing
[subject]
CN = \(name)
[signing]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
subjectKeyIdentifier = hash
"""
try settings.write(to: config, atomically: true, encoding: .utf8)
defer { try? fs.removeItem(at: config) }

// Private key bytes go through an anonymous pipe directly to Security.framework.
// Only the public certificate and its codesign identity selector are saved.
let openssl = Process()
openssl.executableURL = URL(fileURLWithPath: "/usr/bin/openssl")
openssl.arguments = ["req", "-batch", "-newkey", "rsa:3072", "-sha256", "-x509",
                     "-config", config.path, "-days", "1825", "-nodes",
                     "-keyout", "/dev/stdout", "-outform", "DER", "-out", certFile.path]
let pipe = Pipe()
openssl.standardOutput = pipe
openssl.standardError = FileHandle.nullDevice
try openssl.run()
var privatePEM = pipe.fileHandleForReading.readDataToEndOfFile()
defer { privatePEM.resetBytes(in: 0..<privatePEM.count) }
openssl.waitUntilExit()
guard openssl.terminationStatus == 0, !privatePEM.isEmpty else { stop("Code signing key generation failed.") }
let der = try Data(contentsOf: certFile)
guard let cert = SecCertificateCreateWithData(nil, der as CFData) else { stop("Invalid local certificate.") }
var signingTool: SecTrustedApplication?
requireSuccess(SecTrustedApplicationCreateFromPath("/usr/bin/codesign", &signingTool), "Locate codesign")
guard let signingTool else { stop("codesign not available.") }
var acl: SecAccess?
requireSuccess(SecAccessCreate(name as CFString, [signingTool] as CFArray, &acl), "Set signing key access")
guard let acl else { stop("No signing key access list.") }
let attributes = [kSecAttrIsPermanent, kSecAttrIsSensitive] as CFArray
let usage = [kSecAttrCanSign] as CFArray
var params = SecItemImportExportKeyParameters()
params.accessRef = Unmanaged.passUnretained(acl)
params.keyUsage = Unmanaged.passUnretained(usage)
params.keyAttributes = Unmanaged.passUnretained(attributes)
var format = SecExternalFormat.formatUnknown
var kind = SecExternalItemType.itemTypePrivateKey
let status = withExtendedLifetime((acl, usage, attributes)) {
    SecItemImport(privatePEM as CFData, nil, &format, &kind, [], &params, keychain, nil)
}
requireSuccess(status, "Import non-extractable signing key")
privatePEM.resetBytes(in: 0..<privatePEM.count)
requireSuccess(SecCertificateAddToKeychain(cert, keychain), "Store signing certificate")
var identity: SecIdentity?
requireSuccess(SecIdentityCreateWithCertificate(keychain, cert, &identity), "Match signing identity")
// codesign and security use the 40-digit SHA-1 certificate fingerprint for
// identity selection. The certificate itself is signed using SHA-256.
let fingerprint = Insecure.SHA1.hash(data: der).map { String(format: "%02X", $0) }.joined()
try Data((fingerprint + "\n").utf8).write(to: pin, options: .withoutOverwriting)
print("Enrolled GPT for Safari signing identity in the login Keychain.")
