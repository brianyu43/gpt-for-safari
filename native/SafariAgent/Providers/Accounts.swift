import Foundation
import Security
import CryptoKit

/// One person may have separate registrations for several workspaces.
struct Registration: Codable, Identifiable, Equatable {
    let clientId: String
    let subject: String
    let email: String?

    var id: String {
        Data(SHA256.hash(data: Data("\(clientId)\u{0}\(subject)".utf8))).base64URLEncoded()
    }
    var label: String { "\(email ?? "ChatGPT") · \(id.prefix(6))" }
}

struct AccountIndex: Codable {
    var hostID = "urn:uuid:" + UUID().uuidString.lowercased()
    var records: [Registration] = []
    var activeID: String?

    func get(_ id: String?) -> Registration? { records.first { $0.id == id } }

    mutating func activate(_ c: ChatGPTCredentials) throws {
        let registration = c.registration
        if let old = records.first(where: { $0.clientId == c.clientId }), old.id != registration.id {
            throw AgentError("account_mismatch", "기존 연결과 다른 계정입니다.")
        }
        records.removeAll { $0.id == registration.id }
        records.insert(registration, at: 0)
        activeID = registration.id
    }
}

protocol CredentialStorage {
    func read(account: String) throws -> Data?
    func write(account: String, data: Data) throws
    func delete(account: String) throws
}

struct CredentialStore: CredentialStorage {
    private func base(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: Bridge.bundleID + ".chatgpt",
         kSecAttrAccount as String: account]
    }
    private func check(_ status: OSStatus) throws {
        guard status == errSecSuccess else {
            throw AgentError("keychain_error", "키체인 접근을 확인해 주세요. (\(status))")
        }
    }
    func read(account: String) throws -> Data? {
        var q = base(account)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &out)
        if status == errSecItemNotFound { return nil }
        try check(status)
        guard let data = out as? Data else { throw AgentError("keychain_error", "키체인 정보를 읽지 못했습니다.") }
        return data
    }
    func write(account: String, data: Data) throws {
        let q = base(account)
        let attrs: [String: Any] = [kSecValueData as String: data]
        let status = SecItemUpdate(q as CFDictionary, attrs as CFDictionary)
        if status == errSecItemNotFound {
            var add = q
            add.merge(attrs) { $1 }
            add[kSecAttrLabel as String] = "\(Bridge.appName) · ChatGPT"
            add[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            try check(SecItemAdd(add as CFDictionary, nil))
        } else { try check(status) }
    }
    func delete(account: String) throws {
        let status = SecItemDelete(base(account) as CFDictionary)
        if status != errSecItemNotFound { try check(status) }
    }
}

/// Keychain calls are isolated from UI. One task renews rotating credentials
/// for the active registration even when several tabs reach expiry together.
actor Accounts {
    private let storage: CredentialStorage
    private var saved: AccountIndex?
    // Only the active account is retained, inside this process. A tab or an
    // extension reconnect never needs another Keychain read for the same session.
    private var session: ChatGPTCredentials?
    private var pendingRotation: ChatGPTCredentials?
    private var sessionVersion = 0
    private var refreshing: Task<ChatGPTCredentials, Error>?
    private var changing = false
    private let refresh: (ChatGPTCredentials) async throws -> ChatGPTCredentials

    init(storage: CredentialStorage = CredentialStore(),
         refresh: @escaping (ChatGPTCredentials) async throws -> ChatGPTCredentials = ChatGPTOAuth.refresh) {
        self.storage = storage
        self.refresh = refresh
    }

    func index() throws -> AccountIndex {
        if let saved { return saved }
        if let data = try storage.read(account: "index") {
            let index = try JSONDecoder().decode(AccountIndex.self, from: data)
            saved = index
            return index
        }
        let empty = AccountIndex()
        saved = empty
        return empty
    }

    private func persist(_ index: AccountIndex) throws {
        try storage.write(account: "index", data: JSONEncoder().encode(index))
        saved = index
    }

    private func credentials(_ id: String) throws -> ChatGPTCredentials? {
        // If sign-out follows a failed write, revoke the latest refresh token.
        if let pendingRotation, pendingRotation.registration.id == id { return pendingRotation }
        if let session, session.registration.id == id, saved?.activeID == id { return session }
        guard let data = try storage.read(account: id) else { return nil }
        let c = try JSONDecoder().decode(ChatGPTCredentials.self, from: data)
        guard c.registration.id == id else { throw AgentError("account_mismatch", "다른 계정의 인증 정보입니다.") }
        if saved?.activeID == id { session = c }
        return c
    }

    private func store(_ credentials: ChatGPTCredentials) throws {
        try storage.write(account: credentials.registration.id, data: JSONEncoder().encode(credentials))
    }

    // If the user dismissed Keychain during a rotation, retry the write only
    // on explicit reconnect. The old refresh token may already be invalid.
    func savePendingRotation() throws {
        guard let next = pendingRotation else { return }
        guard saved?.activeID == next.registration.id else { throw Self.unauthorized }
        try store(next)
        session = next
        pendingRotation = nil
    }

    func signIn(selected: String?,
                authorize: (Registration?, ChatGPTCredentials?, String) async throws -> ChatGPTCredentials = ChatGPTOAuth.signIn) async throws {
        guard !changing else { throw Self.busy }
        changing = true
        sessionVersion += 1
        defer { changing = false }
        _ = await refreshing?.result
        var index = try index()
        let registration = index.get(selected)
        guard selected == nil || registration != nil else { throw Self.unauthorized }
        // Host ID persists before launching the first authorization request.
        if index.records.isEmpty { try persist(index) }
        let previous = try selected.flatMap { try credentials($0) }
        let credentials = try await authorize(registration, previous, index.hostID)
        try Task.checkCancellation()
        guard selected == nil || selected == credentials.registration.id else {
            throw AgentError("account_mismatch", "기존 연결과 다른 계정입니다.")
        }
        try index.activate(credentials)
        try store(credentials)
        // Persisting the index may fail after replacing the old credentials.
        // Do not reuse those old credentials or expose a partially saved login.
        session = nil
        try persist(index)
        pendingRotation = nil
        session = credentials
    }

    func signOut(revoke: (ChatGPTCredentials) async -> Bool = ChatGPTOAuth.revoke) async throws -> Bool {
        guard !changing else { throw Self.busy }
        changing = true
        sessionVersion += 1
        defer { session = nil; pendingRotation = nil; changing = false }
        _ = await refreshing?.result
        var index = try index()
        guard let id = index.activeID else { return true }
        var revoked = true
        if let c = try credentials(id) { revoked = await revoke(c) }
        try storage.delete(account: id)
        index.activeID = nil
        try persist(index)
        return revoked
    }

    static let unauthorized = AgentError("unauthorized", "ChatGPT에 다시 로그인해 주세요.")
    static let busy = AgentError("busy", "계정을 변경하고 있습니다. 잠시 후 다시 시도해 주세요.")
    static let planDenied = AgentError("plan_usage_not_granted", "로그인은 완료했지만 플랜 사용이 허용되지 않았습니다. ChatGPT 설정에서 권한을 확인해 주세요.")

    func accessToken(_ account: String, rejectedToken: String? = nil) async throws -> String {
        guard !changing, try index().activeID == account else { throw Self.unauthorized }
        guard pendingRotation == nil else {
            throw AgentError("keychain_error", "인증 정보 저장을 완료하려면 연결을 새로고침해 주세요.")
        }
        let version = sessionVersion
        let task: Task<ChatGPTCredentials, Error>
        if let refreshing {
            task = refreshing
        } else {
            guard let current = try credentials(account) else { throw Self.unauthorized }
            guard current.canUsePlan else { throw Self.planDenied }
            if current.expiresAt > Date().timeIntervalSince1970 + 90 && current.accessToken != rejectedToken {
                return current.accessToken
            }
            // A 401 invalidates the cached token even if renewal later fails.
            session?.expiresAt = 0
            task = Task {
                defer { refreshing = nil }
                let next = try await refresh(current)
                guard next.registration.id == account else { throw Self.unauthorized }
                // Rotating refresh tokens must be durable before any caller uses them.
                pendingRotation = next
                try savePendingRotation()
                guard next.canUsePlan else { throw Self.planDenied }
                return next
            }
            refreshing = task
        }
        let renewed = try await task.value
        guard !changing, sessionVersion == version, saved?.activeID == account else { throw Self.unauthorized }
        return renewed.accessToken
    }
}

/// Prevent credential-bearing requests from following redirects or reaching
/// persistent HTTP caches, the shared cookie jar or default credential stores.
final class OpenAIHTTP: NSObject, URLSessionTaskDelegate {
    static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.timeoutIntervalForRequest = 20
        return URLSession(configuration: config, delegate: OpenAIHTTP(), delegateQueue: nil)
    }()
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
