// Unit tests for the native helper. Built and run by scripts/test-native.sh
// (main.swift; compiled together with the app's Core and Providers sources).
import Foundation
import Security
import Network

var failures = 0
var passes = 0
func check(_ cond: @autoclosure () -> Bool, _ name: String, file: String = #file, line: Int = #line) {
    if cond() { passes += 1 } else { failures += 1; print("  ✗ \(name) (line \(line))") }
}
func section(_ s: String) { print("• \(s)") }

// MARK: JWT / RSA

section("RS256 ID token verification primitives")
do {
    // Fixed public test vector. The ephemeral signing key was discarded.
    let n = Data(base64URL: "xAHyk_aqd_nLknW23Z84BpAXwOv2Wwm8qHZ07uWBrDhMWVk_RIUQFEc1eou9-eFvlyDJib_i__Gxs3OQstNoKKhRn3l7VBmmIhH3wSgk8hRgSR081YehVun790_A_vWOHqNvhXn5UNF8EYXpSAodkForNjwP-swylyzvMo6BYlZnbMuTMhGxynvR9VAD9qwG0R00_B4iU5aZ8AATQzJxcgKE0vILaZRfeSZcmYw_ACRn3jpAPsMyF96Iqf0haIjYpYbEdy3HVCRj08zk6tsrqwh1KIKSW_fvvBl3OTGq7uam8X3v0YGnyN89iyfVcfa3h3K4-SoXWXiQ6kGKc_8ZMw")!
    let e = Data(base64URL: "AQAB")!
    let sig = Data(base64URL: "YhcTmkUf-HOX4kNxpB6dkklV0WqglJLO7vYSkDHK0oIfiDn_m02H_3Z27nm-kCW51Veg5BdiZjiK8x6wB3gJb51n1RVeDr2GTjRypFQNxz0rCcP0cFDZS0uxp826S7YU-2yv8bXknTQ6AM9H8iNj07895g1JSezIVYOZr4slv27CMa1gV0WRKVW6vD7gBG75lcuRUb_89Yr_giarfb-srctBKm5W4WiGovMU_4Z6P-ZXAJ6LnCasGvtTvp2b7jVr6GeqkA4R4QjsS119KjN8CDNx6BcxrnYiK2sR-eRQBQxEsaD-vVE9XWi3WURbXWFOlnHPMvNwcU6uiDqBi2XlWg")!
    guard let rebuilt = OIDC.rsaPublicKey(modulus: n, exponent: e) else {
        throw AgentError("test_fixture", "Could not create fixture verification key")
    }
    let header = Data(#"{"alg":"RS256","kid":"k1"}"#.utf8).base64URLEncoded()
    let payload = Data(#"{"sub":"user-1"}"#.utf8).base64URLEncoded()
    let input = Data("\(header).\(payload)".utf8)

    check(SecKeyVerifySignature(rebuilt, .rsaSignatureMessagePKCS1v15SHA256, input as CFData, sig as CFData, nil), "valid signature verifies with rebuilt key")
    var tampered = input; tampered[tampered.count - 1] ^= 1
    check(!SecKeyVerifySignature(rebuilt, .rsaSignatureMessagePKCS1v15SHA256, tampered as CFData, sig as CFData, nil), "tampered payload fails")
    check(OIDC.derInteger(Data([0x80])) == Data([0x02, 0x02, 0x00, 0x80]), "DER integer adds sign byte")
    check(OIDC.derLength(300) == Data([0x82, 0x01, 0x2c]), "DER long length")
}

section("ID token claims")
do {
    let now = 1_800_000_000.0
    let good: JSONObject = ["iss": SIWC.issuer, "aud": "oaiapp_1", "exp": now + 100, "sub": "u1", "nonce": "n1"]
    check((try? OIDC.validateClaims(good, clientId: "oaiapp_1", nonce: "n1", now: now)) != nil, "valid claims accepted")
    func rejects(_ mod: (inout JSONObject) -> Void, _ name: String, nonce: String? = "n1") {
        var c = good; mod(&c)
        check((try? OIDC.validateClaims(c, clientId: "oaiapp_1", nonce: nonce, now: now)) == nil, name)
    }
    rejects({ $0["iss"] = "https://evil.test" }, "wrong issuer rejected")
    rejects({ $0["aud"] = "other" }, "wrong audience rejected")
    rejects({ $0["exp"] = now - 60 }, "expired token rejected")
    rejects({ $0["nonce"] = "n2" }, "wrong nonce rejected")
    rejects({ $0["sub"] = "" }, "empty subject rejected")
    rejects({ $0["aud"] = ["oaiapp_1", "x"] }, "multi-audience without azp rejected")
}

// MARK: OAuth callback & token response

section("Loopback OAuth callback validation")
do {
    let cb = LoopbackCallback(state: "STATE123")
    // port is 0 before start; requests must carry Host 127.0.0.1:0
    let ok = cb.process(request: "GET /auth/callback?code=abc&state=STATE123&client_id=oaiapp_9 HTTP/1.1\r\nHost: 127.0.0.1:0\r\n\r\n")
    if case .success(let q)? = ok.2 { check(q["code"] == "abc" && q["client_id"] == "oaiapp_9", "valid callback returns code + client id") } else { check(false, "valid callback accepted") }
    check(cb.process(request: "GET /auth/callback?code=abc&state=WRONG HTTP/1.1\r\nHost: 127.0.0.1:0\r\n\r\n").2 == nil, "wrong state ignored (does not consume sign-in)")
    check(cb.process(request: "GET /auth/callback?code=abc&state=STATE123 HTTP/1.1\r\nHost: evil.test\r\n\r\n").2 == nil, "foreign Host rejected (DNS rebinding)")
    check(cb.process(request: "GET /auth/callback?code=a&code=b&state=STATE123 HTTP/1.1\r\nHost: 127.0.0.1:0\r\n\r\n").2 == nil, "duplicate params rejected")
    check(cb.process(request: "POST /auth/callback?code=a&state=STATE123 HTTP/1.1\r\nHost: 127.0.0.1:0\r\n\r\n").2 == nil, "POST rejected")
    if case .failure(let e)? = cb.process(request: "GET /auth/callback?error=access_denied&state=STATE123 HTTP/1.1\r\nHost: 127.0.0.1:0\r\n\r\n").2 {
        check(e.code == "access_denied", "denial reported")
    } else { check(false, "denial reported") }
}

section("Token response handling")
do {
    let ident = OIDC.Identity(subject: "u", email: "a@b.c", name: nil)
    let full: JSONObject = ["access_token": "at", "refresh_token": "rt", "token_type": "Bearer", "expires_in": 3600, "scope": "openid offline_access chatgpt.tokens.use.direct"]
    let c = try? ChatGPTOAuth.credentials(from: full, clientId: "oaiapp_1", identity: ident, requireRefresh: false)
    check(c?.scopes.contains("chatgpt.tokens.use.direct") == true && c?.refreshToken == "rt", "credentials parsed")
    var noRefresh = full; noRefresh["refresh_token"] = nil
    check((try? ChatGPTOAuth.credentials(from: noRefresh, clientId: "x", identity: ident, requireRefresh: false)) == nil, "offline_access without refresh token rejected")
    var badType = full; badType["token_type"] = "mac"
    check((try? ChatGPTOAuth.credentials(from: badType, clientId: "x", identity: ident, requireRefresh: false)) == nil, "non-bearer rejected")
    let form = String(decoding: ChatGPTOAuth.form(["a": "x+y&z=1 /", "b": "ok"]), as: UTF8.self)
    check(form == "a=x%2By%26z%3D1%20%2F&b=ok", "form encoding escapes reserved characters (\(form))")
    check(ChatGPTOAuth.pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk") == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", "PKCE S256 matches RFC 7636 example")
}

// MARK: Responses API helpers

section("SSE parsing and history handling")
do {
    var p = SSEParser()
    check(p.feed("event: response.output_text.delta") == nil, "event line ignored")
    check(p.feed("data: {\"a\":1}") == nil, "data buffered")
    check(p.feed("") == "{\"a\":1}", "blank line completes event")
    _ = p.feed(": keepalive")
    _ = p.feed("data: x"); _ = p.feed("data: y")
    check(p.flush() == "x\ny", "multi-line data joined")

    let usage = ChatGPTProvider.apiError(["error": ["code": "subscription_sharing_usage_limit_exceeded"]], status: 200)
    check(usage.message.contains("사용 한도"), "plan usage limit mapped to friendly message")
}

// MARK: Conversation transcript

section("Conversation event application")
do {
    var c = Conversation(id: "c", title: "t", provider: "chatgpt", model: nil, createdAt: 0, updatedAt: 0, messages: [], profileId: "p1", accountId: "a1")
    c.apply(["kind": "message_start", "messageId": "m"])
    c.apply(["kind": "text_delta", "messageId": "m", "text": "Hel"])
    c.apply(["kind": "text_delta", "messageId": "m", "text": "lo"])
    c.apply(["kind": "tool_start", "messageId": "m", "toolId": "t1", "name": "click", "summary": "Clicking"])
    c.apply(["kind": "tool_end", "messageId": "m", "toolId": "t1", "status": "done", "detail": "ok"])
    c.apply(["kind": "tool_start", "messageId": "m", "toolId": "t2", "name": "read_page", "summary": "Reading"])
    c.apply(["kind": "done", "messageId": "m", "cancelled": true])
    let b = c.messages[0].blocks
    check(b.count == 4 && b[0].text == "Hello", "text deltas merged")
    check(b[1].status == "done" && b[2].status == "error", "unfinished tool marked on cancel")
    check(b[3].type == "notice", "cancel notice appended")
}

// MARK: WebSocket origin policy

section("WebSocket origin allowlist")
do {
    check(!WebSocketServer.isAllowedOrigin(nil), "anonymous origin refused")
    check(WebSocketServer.isAllowedOrigin("safari-web-extension://ABCD-1234"), "extension origin allowed")
    check(!WebSocketServer.isAllowedOrigin("https://evil.example"), "web origin refused")
    check(!WebSocketServer.isAllowedOrigin("http://127.0.0.1:8765"), "localhost web page refused")

}

section("Authorization request and registration boundaries")
let authEndpoint = URL(string: "https://auth.openai.com/api/accounts/authorize")!
let sample = ChatGPTCredentials(clientId: "client-1", accessToken: "access-key", refreshToken: "refresh-key",
                                expiresAt: Date().timeIntervalSince1970 + 3600, scopes: [SIWC.usageScope],
                                subject: "user-1", email: "user+work@example.org", idToken: "token-hint")
do {
    let index = AccountIndex()
    func params(_ registration: Registration?, _ previous: ChatGPTCredentials?) throws -> [String: String] {
        let url = try ChatGPTOAuth.authorizationURL(endpoint: authEndpoint, registration: registration, previous: previous,
                                                  hostID: index.hostID, redirect: "http://127.0.0.1:5000/auth/callback",
                                                  state: "one", nonce: "two", verifier: "three")
        check(!url.absoluteString.contains(sample.accessToken) && !url.absoluteString.contains(sample.refreshToken!), "no bearer secrets in URL")
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)!.queryItems!
        return Dictionary(uniqueKeysWithValues: items.map { ($0.name, $0.value ?? "") })
    }
    let initial = try params(nil, nil)
    check(initial["client_id"] == "dynamic_agent_client" && initial["agent_name_hint"] == "GPT for Safari", "first registration")
    check(initial["ext_agent_host_id"] == index.hostID && index.hostID.hasPrefix("urn:uuid:"), "persistent host ID")
    check(initial["code_challenge_method"] == "S256" && initial["scope"] == SIWC.scopes, "PKCE and direct scopes")
    let next = try params(sample.registration, sample)
    check(next["agent_name_hint"] == nil && next["client_id"] == "client-1", "issued client reused")
    check(next["id_token_hint"] == sample.idToken && next["login_hint"] == sample.email, "verified hints")
    let loggedOut = try params(sample.registration, nil)
    check(loggedOut["id_token_hint"] == nil, "sign-out removes ID hint")
    check((try? params(nil, sample)) == nil, "no hints on new registrations")
}

let source: JSONObject = ["tabId": 42, "kind": "page", "title": "자료", "text": "PRIVATE_EXCERPT [링크 l1]",
                          "url": "https://user:secret@example.org/a?q=123#private"]
let testTool: JSONObject = ["name": "find", "description": "Search", "input_schema": ["type": "object"]]
section("Permission boundaries and request assembly")
do {
    let choices = ChatGPTProvider.modelChoices([
        ["slug":"gpt-6.2-sol", "visibility":"list", "supported_reasoning_levels":[["effort":"low"],["effort":"high"]]],
        ["slug":"gpt-6.2-astra", "visibility":"list"],
        ["slug":"gpt-6.3-astra-2026-10-15", "visibility":"list"],
        ["slug":"gpt-6.3-astra", "visibility":"list"],
        ["slug":"gpt-6.3-astra-pro", "visibility":"list"]])
    check(choices.compactMap { $0["id"] as? String } == ["gpt-6.3-astra","gpt-6.2-sol"], "filter and deduplicate model catalog")
    check(choices.last?["efforts"] as? [String] == ["low","high"], "respect account-specific reasoning levels")
    check((choices.first?["efforts"] as? [String])?.last == "max", "Astra fixed maximum reasoning")
    check(ChatGPTProvider.modelChoices([["slug":"gpt-6.2-sol","visibility":"hidden"]]).isEmpty, "never offer hidden models")
    var screen = source
    screen["kind"] = "screenshot"
    screen["text"] = ""
    let imageURL = "data:image/jpeg;base64," + Data([0xff,0xd8,0xff,0xe0,0xff,0xd9]).base64EncodedString()
    screen["imageURL"] = imageURL
    let visual = try TurnInput(params:["text":"화면 설명", "actions":true, "sources":[screen]])
    let visualParts = visual.input(history: []).last?["content"] as? [JSONObject]
    check(visual.actionTabs.isEmpty && visualParts?[1]["type"] as? String == "input_image" &&
          visualParts?[1]["image_url"] as? String == imageURL, "screenshot is an image, not an actionable page")
    check(!JSON.string(visual.sources).contains("base64"), "screenshot bytes omitted from text metadata")
    screen["imageURL"] = "https://example.org/tracker"
    check((try? TurnInput(params: ["text":"test","actions":false,"sources":[screen]])) == nil, "no remote images")
    let input = try TurnInput(params: ["text": "차이를 알려줘", "actions": true, "sources": [source]])
    let items = input.input(history: [])
    let shared = JSON.string(items)
    check(input.actionTabs == [42] && shared.contains("tabId") && shared.contains("PRIVATE_EXCERPT"), "only attached pages are actionable")
    check(!shared.contains("secret") && !shared.contains("q=123") && !shared.contains("#private"), "URL sanitized")
    let body = ChatGPTProvider.requestBody(model: "gpt-6.3-astra", effort: "high", items: items, tools: [testTool, ["name": "unlisted"]])
    check((body["reasoning"] as? JSONObject)?["effort"] as? String == "high", "reasoning effort on the wire")
    check(body["stream"] as? Bool == true && body["store"] as? Bool == false, "plan usage stream without persistence")
    check((body["tools"] as? [JSONObject])?.compactMap { $0["type"] as? String } == ["web_search", "namespace"], "hosted search separate from approved Safari tools")
    let plain = ChatGPTProvider.requestBody(model: "gpt-6.2-sol", effort: "medium", items: items, tools: [])
    check((plain["tools"] as? [JSONObject])?.compactMap { $0["type"] as? String } == ["web_search"] &&
          plain["tool_choice"] == nil, "automatic web search without granting any Safari actions")
    check(!JSON.string(body).contains("unlisted") && body["previous_response_id"] == nil, "support only approved tools")
    var selection = source
    selection["kind"] = "selection"
    let read = try TurnInput(params: ["text": "선택", "actions": true, "sources": [selection]])
    check(read.actionTabs.isEmpty, "selection cannot authorize tools")
    let readPage = try TurnInput(params: ["text": "본문", "actions": false, "sources": [source]])
    check(readPage.actionTabs.isEmpty, "page cannot authorize tools without consent")
    func message(_ role: String, _ text: String, _ extra: String? = nil) -> UIMessage {
        var blocks = [Block(type: "text", text: text)]
        if let extra { blocks.append(Block(type: extra, text: "discard")) }
        return UIMessage(id: UUID().uuidString, role: role, blocks: blocks, createdAt: 0)
    }
    let context = readPage.input(history: [
        message("user", "history-question"), message("assistant", "history-answer"),
        message("user", "cancelled-question"), message("assistant", "unfinished", "notice"),
        message("user", "failed-question"), message("assistant", "failure", "error"),
        message("user", "abandoned-question")
    ])
    let replay = context.compactMap { ($0["content"] as? [JSONObject])?.first }
    check(context.count == 3 && replay.count == 3 && replay[0]["text"] as? String == "history-question"
          && replay[1]["text"] as? String == "history-answer", "only completed exchanges go to follow-up requests")
    check(replay.compactMap { $0["type"] as? String } == ["input_text", "output_text", "input_text"],
          "typed follow-up history")
    let invalid = ChatGPTProvider.apiError(["error": ["param": "tools[0]", "message": "PRIVATE_EXCERPT"]], status: 400)
    check(invalid.message.contains("tools") && !invalid.message.contains("PRIVATE_EXCERPT"), "no server text in validation errors")
    check((try? TurnInput(params: ["text": "질문", "actions": true, "sources": Array(repeating: source, count: 6)])) == nil, "source count cap")
    check((try? TurnInput(params: ["text": String(repeating: "👋", count: 5001), "actions": false, "sources": []])) == nil, "UTF-16 input cap")
}

final class MemoryStore: CredentialStorage {
    var values: [String: Data] = [:]
    var reads: [String] = []
    var writes: [String] = []
    var deniedRead: String?
    var deniedWrite: String?
    func read(account: String) throws -> Data? {
        reads.append(account)
        if deniedRead == account { throw AgentError("keychain_error", "Mock Keychain read denied") }
        return values[account]
    }
    func write(account: String, data: Data) throws {
        writes.append(account)
        if deniedWrite == account { throw AgentError("keychain_error", "Mock Keychain write denied") }
        values[account] = data
    }
    func delete(account: String) { values[account] = nil }
}

final class StubHTTP: URLProtocol {
    static var replies: [String] = []
    static var requests: [URLRequest] = []
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.requests.append(request)
        guard let url = request.url, url.host == "api.openai.com", !Self.replies.isEmpty else {
            client?.urlProtocol(self, didFailWithError: URLError(.unsupportedURL))
            return
        }
        let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        let data = Data(Self.replies.removeFirst().utf8)
        client?.urlProtocol(self, didLoad: data.prefix(data.count / 2))
        client?.urlProtocol(self, didLoad: data.suffix(data.count - data.count / 2))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

final class Browser: BrowserConnection {
    let id = UUID()
    var profileId: String?
    var tools: [JSONObject] = []
    var sent: [JSONObject] = []
    var closed = false
    func send(_ obj: JSONObject) { sent.append(obj) }
    func close() { closed = true }
    var chats: [JSONObject] { sent.compactMap { $0["event"] as? JSONObject } }
    func eventCount(_ kind: String) -> Int { chats.filter { $0["kind"] as? String == kind }.count }
}

@MainActor
func waitFor(_ label: String, _ check: () -> Bool) async throws {
    for _ in 0..<300 {
        if check() { return }
        try await Task.sleep(nanoseconds: 10_000_000)
    }
    throw AgentError("timeout", label)
}

@MainActor
func sessionTests() async throws {
    section("Mocked OAuth sessions, refresh rotation and sign-out")
    let storage = MemoryStore()
    var renewals = 0
    let accounts = Accounts(storage: storage) { current in
        renewals += 1
        try await Task.sleep(nanoseconds: 20_000_000)
        var renewed = current
        renewed.expiresAt = Date().timeIntervalSince1970 + 3600
        renewed.refreshToken = "rotated"
        renewed.accessToken = "renewed"
        return renewed
    }
    let first = try await accounts.index()
    var expired = sample
    expired.expiresAt = 0
    try await accounts.signIn(selected: nil) { _, _, _ in expired }
    let account = sample.registration.id
    async let a = accounts.accessToken(account)
    async let b = accounts.accessToken(account)
    let tokens = try await [a, b]
    check(tokens == ["renewed", "renewed"] && renewals == 1, "rotating refresh shared by concurrent tabs")
    let cached = try await accounts.accessToken(account)
    check(cached == "renewed" && storage.reads == ["index"], "fresh login and rotation reuse memory without rereading credentials")
    let restored = try await Accounts(storage: storage).index()
    check(restored.activeID == account && first.hostID == restored.hostID, "registration and host restored")
    var other = sample
    other.clientId = "workspace-two"
    do {
        try await accounts.signIn(selected: account) { _, _, _ in other }
        check(false, "wrong registration rejected")
    } catch { check(true, "wrong registration rejected") }
    let stillActive = try await accounts.index()
    check(stillActive.activeID == account, "failed sign in does not switch accounts")
    let remote = try await accounts.signOut { c in
        check(c.refreshToken == "rotated", "revoke latest refresh token")
        return false
    }
    let left = try await accounts.index()
    check(!remote && left.activeID == nil && storage.values[account] == nil && left.get(account) != nil, "remote failure reported, local secrets erased, mapping retained")
    let afterSignOut = try? await accounts.accessToken(account)
    check(afterSignOut == nil, "signed-out account has no usable cached token")
    other.scopes = ["openid"]
    try await accounts.signIn(selected: nil) { _, _, _ in other }
    let work = try await accounts.index()
    check(work.records.count == 2 && work.activeID != account, "same user and two separate workspaces")
    do {
        _ = try await accounts.accessToken(other.registration.id)
        check(false, "identity only cannot infer")
    } catch let e as AgentError { check(e.code == "plan_usage_not_granted", "identity without plan permission rejected") }
}

@MainActor
func sessionCacheTests() async throws {
    section("Keychain reads, relaunch, switching accounts and failed token renewal")
    let store = MemoryStore()
    let account = sample.registration.id
    try await Accounts(storage: store).signIn(selected: nil) { _, _, _ in sample }
    store.reads.removeAll()
    store.writes.removeAll()
    var rotations = 0
    let app = Accounts(storage: store) { old in
        rotations += 1
        var next = old
        next.expiresAt = Date().timeIntervalSince1970 + 3600
        next.accessToken = "renewal-\(rotations)"
        next.refreshToken = "new-refresh-\(rotations)"
        return next
    }
    for _ in 0..<30 {
        let token = try await app.accessToken(account)
        guard token == sample.accessToken else { throw AgentError("cache", "Unexpected session") }
    }
    check(store.reads == ["index", account] && store.writes.isEmpty, "30 requests perform only the two cold-start reads")
    let renewed = try await app.accessToken(account, rejectedToken: sample.accessToken)
    let late401 = try await app.accessToken(account, rejectedToken: sample.accessToken)
    check(renewed == "renewal-1" && late401 == renewed && rotations == 1, "late rejection of old token reuses new token")
    check(store.reads.count == 2 && store.writes == [account], "401 refresh writes only once without additional reads")
    let relaunch = Accounts(storage: store)
    let restored = try await relaunch.accessToken(account)
    check(restored == renewed && store.reads == ["index", account, "index", account], "relaunch reads durable rotated credentials once")

    var other = sample
    other.clientId = "workspace-two"
    other.accessToken = "workspace-token"
    try await app.signIn(selected: nil) { _, _, _ in other }
    let previous = try? await app.accessToken(account)
    let current = try await app.accessToken(other.registration.id)
    check(previous == nil && current == other.accessToken, "switching workspaces replaces the active token")
    _ = try await app.signOut { _ in true }
    var replacement = other
    replacement.accessToken = "replacement"
    try await app.signIn(selected: other.registration.id) { _, prior, _ in
        check(prior == nil, "signed-out credentials are unavailable on next sign-in")
        return replacement
    }
    let replacementToken = try await app.accessToken(other.registration.id)
    check(replacementToken == replacement.accessToken, "new login to the same workspace uses its own token")

    store.deniedWrite = other.registration.id
    let failed = try? await app.accessToken(other.registration.id, rejectedToken: replacementToken)
    let writeCount = store.writes.count
    let failedAgain = try? await app.accessToken(other.registration.id)
    check(failed == nil && failedAgain == nil, "neither the rejected nor the unpersisted token can be reused")
    check(rotations == 2 && store.writes.count == writeCount, "denied write does not trigger another prompt or refresh")
    store.deniedWrite = nil
    try await app.savePendingRotation()
    let recovered = try await app.accessToken(other.registration.id)
    check(recovered == "renewal-2" && rotations == 2 && store.writes.count == writeCount + 1, "manual retry persists the already rotated token")
}

@MainActor
func hubTests() async throws {
    section("Loopback protocol, mocked Responses stream and transcript isolation")
    let base = FileManager.default.temporaryDirectory.appendingPathComponent("luma-tests-" + UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: base) }
    let storage = MemoryStore()
    try await Accounts(storage: storage).signIn(selected: nil) { _, _, _ in sample }
    storage.reads.removeAll()
    let accounts = Accounts(storage: storage)
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [StubHTTP.self]
    let provider = ChatGPTProvider(accounts: accounts, session: URLSession(configuration: config))
    let hub = Hub(provider: provider, store: ConversationStore(dir: base), secret: "launch")
    let browser = Browser(), sibling = Browser()
    func hello(_ b: Browser, _ profile: String, proofFor: String? = nil) {
        let token = Bridge.proof(secret: "launch", profile: proofFor ?? profile)
        hub.receive(b, ["type": "hello", "role": "extension", "profile": profile, "token": token, "tools": [testTool]])
    }
    let wrong = Browser()
    hello(wrong, "private", proofFor: "home")
    check(wrong.closed && wrong.profileId == nil, "wrong profile token rejected")
    hello(browser, "home")
    hello(sibling, "work")
    check(browser.sent.first?["type"] as? String == "welcome", "profile authenticated")
    let account = sample.registration.id
    func request(_ b: Browser, _ method: String, _ params: JSONObject) -> JSONObject {
        let id = UUID().uuidString
        hub.receive(b, ["type": "req", "id": id, "method": method, "params": ["accountId": account].merging(params) { $1 }])
        return b.sent.first(where: { $0["id"] as? String == id }) ?? [:]
    }

    StubHTTP.replies = [#"{"models":[{"slug":"gpt-6.2-sol","visibility":"list"},{"slug":"gpt-6.3-astra","visibility":"list"}]}"#]
    storage.deniedRead = account
    hub.refresh()
    try await waitFor("keychain dismissed") { hub.state == "error" }
    storage.deniedRead = nil
    _ = request(browser, "providers", [:])
    _ = request(sibling, "providers", ["retry": false])
    try await Task.sleep(nanoseconds: 30_000_000)
    check(storage.reads == ["index", account] && hub.state == "error", "reconnecting panels do not reopen a dismissed Keychain prompt")
    _ = request(browser, "providers", ["retry": true])
    try await waitFor("model list") { hub.state == "ready" }
    check(storage.reads == ["index", account, account], "explicit retry reads only the credential that was denied")
    storage.reads.removeAll()
    storage.writes.removeAll()
    check(StubHTTP.requests.count == 1 && StubHTTP.requests.first?.url?.path == "/v1/models", "account model list only")
    check(request(browser, "conversations", ["accountId": "another"])["error"] != nil, "account mismatch denied")

    let answer = "event: response.output_text.delta\r\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"안녕\"}\r\n\r\ndata: {\"type\":\"response.completed\",\"response\":{\"output\":[]}}\n\n"
    let action = "data: " + JSON.string(["type": "response.completed", "response": ["output": [
        ["type": "function_call", "name": "find", "namespace": "luma_safari", "call_id": "call-1",
         "arguments": JSON.string(["tabId": 42, "query": "내용"])]
    ]]]) + "\n\n"
    StubHTTP.replies = [answer]
    var send: JSONObject = ["runId": UUID().uuidString, "text": "자료 요약", "actions": false, "sources": [source], "model": "gpt-6.2-sol", "effort": "none"]
    check(request(browser, "send", send)["error"] != nil, "unsupported effort rejected before send")
    send["effort"] = "high"
    let start = request(browser, "send", send)
    guard let cid = (start["result"] as? JSONObject)?["conversationId"] as? String else {
        throw AgentError("send", "Failed to create chat")
    }
    send["conversationId"] = cid
    send["runId"] = UUID().uuidString
    check(request(browser, "send", send)["error"] != nil, "parallel sends on one chat denied")
    try await waitFor("first response") { browser.eventCount("done") == 1 }
    check(browser.chats.contains(where: { $0["text"] as? String == "안녕" }), "Korean stream delivered")
    check(!browser.chats.contains { $0["text"] as? String == "웹 검색 중…" } && browser.eventCount("web_citations") == 0, "no false search progress or links")
    check(sibling.chats.isEmpty, "no chat events to other profiles")
    let different = request(sibling, "load", ["conversationId": cid])
    check(different["error"] != nil, "cross-profile load denied")
    let foreignDelete = request(sibling, "delete", ["conversationId": cid])
    check(foreignDelete["error"] != nil, "cross-profile delete denied")
    let file = base.appendingPathComponent("\(cid).json")
    let data = try Data(contentsOf: file)
    let transcript = String(decoding: data, as: UTF8.self)
    check(transcript.contains("gpt-6.2-sol") && transcript.contains("high"), "conversation remembers model and reasoning level")
    check(!transcript.contains("PRIVATE_EXCERPT") && !transcript.contains("secret") && transcript.contains("안녕"), "only transcript persisted")
    let attributes = try FileManager.default.attributesOfItem(atPath: file.path)
    check(attributes[.posixPermissions] as? Int == 0o600, "transcript permissions")
    let owner = Owner(profile: "home", account: account)
    check(ConversationStore(dir: base).list(owner).first?.id == cid, "conversation survives restart")
    check(ConversationStore(dir: base).list(Owner(profile: "home", account: "other")).isEmpty, "restored history isolated by account")

    StubHTTP.replies = [action, answer]
    send["actions"] = true
    _ = request(browser, "send", send)
    try await waitFor("tool call") { browser.sent.contains { $0["type"] as? String == "tool_call" } }
    let tool = browser.sent.last!
    let reply: JSONObject = ["type": "tool_result", "id": tool["id"]!, "runId": tool["runId"]!,
                             "result": ["content": [["type": "text", "text": "PRIVATE_RESULT"]]]]
    hub.receive(sibling, reply)
    check(browser.eventCount("tool_end") == 0, "foreign result ignored")
    hub.receive(browser, reply)
    hub.receive(browser, reply)
    try await waitFor("tool completion") { browser.eventCount("done") == 2 }
    check(browser.eventCount("tool_end") == 1 && browser.eventCount("text_delta") == 2, "follow-up and single-use tool reply")
    check(storage.reads.isEmpty && storage.writes.isEmpty, "zero Keychain accesses for initial chat, follow-up and tool response")
    let updated = try String(contentsOf: file, encoding: .utf8)
    check(!updated.contains("PRIVATE_RESULT"), "tool outputs kept out of transcript")
    check(!JSON.string(browser.sent).contains("access-key") && !JSON.string(browser.sent).contains("PRIVATE_EXCERPT"), "tokens and source not sent back to UI")

    StubHTTP.replies = [action]
    send["runId"] = UUID().uuidString
    _ = request(browser, "send", send)
    try await waitFor("pending call") { browser.eventCount("tool_start") == 2 }
    _ = request(browser, "cancel", ["runId": send["runId"]!])
    check(browser.eventCount("done") == 3 && browser.chats.last?["cancelled"] as? Bool == true, "stop cancels pending action")
    StubHTTP.replies = [action]
    send["runId"] = UUID().uuidString
    send["actions"] = false
    _ = request(browser, "send", send)
    try await waitFor("no tools in read-only mode") { browser.eventCount("done") == 4 }
    check(browser.eventCount("tool_start") == 2 && browser.eventCount("error") == 1, "unexpected tool rejected without shared action scope")
    StubHTTP.replies = [action]
    send["actions"] = true
    send["runId"] = UUID().uuidString
    _ = request(browser, "send", send)
    try await waitFor("disconnect during action") { browser.eventCount("tool_start") == 3 }
    hub.disconnected(browser)
    check(browser.eventCount("done") == 5 && browser.chats.last?["cancelled"] as? Bool == true, "disconnect cancels pending work")
    let newClient = Browser()
    hello(newClient, "home")
    section("Hosted search progress and transcript citations")
    let search: JSONObject = ["type":"web_search_call", "id":"ws-1", "action":["type":"search", "query":"UNSAVED_QUERY"]]
    let first = "🔍 확인한 결과"
    let claim = "평일 9시입니다."
    let citation: JSONObject = ["type":"url_citation", "url":"https://library.test/schedule", "title":"운영 시간",
                                "start_index":0, "end_index":claim.unicodeScalars.count]
    let invalid: JSONObject = ["type":"url_citation", "url":"javascript:alert(1)", "title":"UNSAFE_LINK"]
    let part: JSONObject = ["type":"output_text", "text":claim, "annotations":[citation, invalid]]
    let messages: [JSONObject] = [search, ["type":"message", "content":[["type":"output_text","text":first]]],
                                  ["type":"message", "content":[part]]]
    func stream(_ events: [JSONObject]) -> String {
        events.map { "data: " + JSON.string($0) + "\n\n" }.joined()
    }
    StubHTTP.replies = [stream([
        ["type":"response.output_item.added", "item":search],
        ["type":"response.web_search_call.in_progress"],
        ["type":"response.web_search_call.searching"],
        ["type":"response.web_search_call.completed"],
        ["type":"response.output_item.done", "item":search],
        ["type":"response.output_item.added", "item":["type":"message"]],
        ["type":"response.output_text.delta", "delta":first],
        ["type":"response.output_item.added", "item":["type":"message"]],
        ["type":"response.output_text.delta", "delta":claim],
        ["type":"response.output_text.annotation.added", "annotation":citation],
        ["type":"response.completed", "response":["output":messages]]
    ])]
    send["actions"] = false
    send["sources"] = [JSONObject]()
    send["runId"] = UUID().uuidString
    _ = request(newClient, "send", send)
    try await waitFor("search completion") { newClient.eventCount("done") == 1 }
    let statuses = newClient.chats.filter { $0["kind"] as? String == "status" }.compactMap { $0["text"] as? String }
    check(statuses.filter { $0 == "웹 검색 중…" }.count == 1 && statuses.last == "답변 작성 중…", "show search only during the hosted call")
    check(newClient.eventCount("web_citations") == 1 && newClient.eventCount("tool_start") == 0, "no Safari action or duplicate citation event")
    let restored = try ConversationStore(dir: base).get(cid, owner: owner)
    let block = restored.messages.last?.blocks.last
    check(block?.webCitations?.count == 1 && block?.webCitations?.first?.title == "운영 시간" &&
          block?.webCitations?.first?.end == (first + "\n\n" + claim).unicodeScalars.count, "restored inline citation after two message items")
    let serialized = JSON.string(restored.json())
    check(!serialized.contains("UNSAVED_QUERY") && !serialized.contains("UNSAFE_LINK") && serialized.contains("webCitations"), "store only presentable citations")
    StubHTTP.replies = [stream([
        ["type":"response.web_search_call.searching"],
        ["type":"response.output_text.delta","delta":claim],
        ["type":"response.output_text.annotation.added","annotation":citation],
        ["type":"response.completed","response":["output":[]]]
    ])]
    send["runId"] = UUID().uuidString
    _ = request(newClient, "send", send)
    try await waitFor("annotation-only stream") { newClient.eventCount("done") == 2 }
    check(newClient.eventCount("web_citations") == 2, "recover citations from streaming annotations")
    check(request(newClient, "delete", ["conversationId": cid])["error"] == nil && !FileManager.default.fileExists(atPath: file.path), "deletion on disk after reconnect")
}
// Optional transport coverage binds only 127.0.0.1. No app state, provider,
// Keychain or external URL is accessed.
@MainActor
func loopbackTests() async throws {
    section("Real loopback transport with synthetic requests")
    let listener = WebSocketServer(queue: .main)
    var clients: [WSClient] = []
    listener.onClient = { client in
        clients.append(client)
        client.onMessage = { socket, message in socket.send(["echo": message["x"] ?? ""]) }
    }
    defer {
        clients.forEach { $0.close() }
        listener.stop()
    }
    let port: UInt16 = try await withCheckedThrowingContinuation { continuation in
        listener.start { result in continuation.resume(with: result) }
    }
    let local = URLSession(configuration: .ephemeral)
    defer { local.invalidateAndCancel() }
    func attempt(_ origin: String) async throws -> String {
        var request = URLRequest(url: URL(string: "ws://127.0.0.1:\(port)/extension")!, timeoutInterval: 3)
        request.setValue(origin, forHTTPHeaderField: "Origin")
        let socket = local.webSocketTask(with: request)
        defer { socket.cancel() }
        socket.resume()
        try await socket.send(.string(#"{"x":"sample"}"#))
        if case let .string(text) = try await socket.receive() { return text }
        return ""
    }
    let echo = try await attempt("safari-web-extension://ABCD-1234")
    check(JSON.parse(echo)?["echo"] as? String == "sample", "extension origin transported")
    let rejects = try? await attempt("https://web.example")
    check(rejects == nil, "ordinary web origin blocked on live socket")
    let callback = LoopbackCallback(state: "only-this-request")
    try await callback.start(preferred: 0)
    defer { callback.cancel() }
    let target = URL(string: callback.redirectURI + "?code=test-value&state=only-this-request&client_id=client-1")!
    let (_, response) = try await local.data(from: target)
    check((response as? HTTPURLResponse)?.statusCode == 200, "callback listener replied")
    let values = try await callback.wait(timeout: 3)
    check(values["code"] == "test-value", "callback received before wait is retained")
}

Task { @MainActor in
    do {
        try await sessionTests()
        try await sessionCacheTests()
        try await hubTests()
        if CommandLine.arguments.contains("--loopback") { try await loopbackTests() }
    } catch { check(false, "Unexpected test error \(error)") }
    print("Native tests: \(passes) passed, \(failures) failed")
    exit(failures == 0 ? 0 : 1)
}
dispatchMain()
