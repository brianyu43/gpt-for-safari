import Foundation
import Network
import os
import Security
import CryptoKit
import AppKit

/// Sign in with ChatGPT (OpenAI's official OAuth flow for ChatGPT plan usage),
/// following https://developers.openai.com/siwc/token-sharing-open-source/sign-in
/// and the reference implementation in openai/sign-in-with-chatgpt-devkit.
enum SIWC {
    static let issuer = "https://auth.openai.com"
    static let resource = "https://api.openai.com/v1"
    static let scopes = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct"
    static let usageScope = "chatgpt.tokens.use.direct"
    static let callbackPath = "/auth/callback"
    static let preferredPort: UInt16 = 1455
    static let appName = Bridge.appName
}

struct ChatGPTCredentials: Codable {
    var clientId: String
    var accessToken: String
    var refreshToken: String?
    var expiresAt: Double          // seconds since 1970
    var scopes: [String]
    var subject: String
    var email: String?
    var name: String?
    var idToken: String?

    var canUsePlan: Bool { scopes.contains(SIWC.usageScope) }
    var registration: Registration { Registration(clientId: clientId, subject: subject, email: email) }
}

// MARK: - OIDC discovery & ID token verification

struct OIDCConfig {
    let authorizationEndpoint: URL
    let tokenEndpoint: URL
    let jwksURI: URL
    let revocationEndpoint: URL?
}

enum OIDC {

    static func discover() async throws -> OIDCConfig {
        let (d, r) = try await OpenAIHTTP.session.data(from: URL(string: "\(SIWC.issuer)/.well-known/openid-configuration")!)
        guard (r as? HTTPURLResponse)?.statusCode == 200, let o = JSON.parse(d), o["issuer"] as? String == SIWC.issuer,
              let a = (o["authorization_endpoint"] as? String).flatMap(URL.init(string:)),
              let t = (o["token_endpoint"] as? String).flatMap(URL.init(string:)),
              let j = (o["jwks_uri"] as? String).flatMap(URL.init(string:)),
              [a, t, j].allSatisfy({ $0.scheme == "https" && $0.host == "auth.openai.com" }) else {
            throw AgentError("discovery_failed", "ChatGPT 로그인 설정을 확인하지 못했습니다.")
        }
        let rev = (o["revocation_endpoint"] as? String).flatMap(URL.init(string:))
        guard rev == nil || (rev?.scheme == "https" && rev?.host == "auth.openai.com" && rev?.port == nil) else {
            throw AgentError("discovery_failed", "인증 서버 정보를 확인하지 못했습니다.")
        }
        let c = OIDCConfig(authorizationEndpoint: a, tokenEndpoint: t, jwksURI: j, revocationEndpoint: rev?.host == "auth.openai.com" ? rev : nil)
        return c
    }

    struct Identity { let subject: String; let email: String?; let name: String? }

    static func verify(idToken: String, clientId: String, nonce: String?, jwks: URL) async throws -> Identity {
        let parts = idToken.split(separator: ".").map(String.init)
        guard parts.count == 3, let hd = Data(base64URL: parts[0]), let pd = Data(base64URL: parts[1]), let sig = Data(base64URL: parts[2]),
              let header = JSON.parse(hd), let payload = JSON.parse(pd) else {
            throw AgentError("invalid_id_token", "ChatGPT 계정 정보를 확인하지 못했습니다.")
        }
        guard header["alg"] as? String == "RS256" else { throw AgentError("invalid_id_token", "지원하지 않는 계정 인증 방식입니다.") }
        let (jd, response) = try await OpenAIHTTP.session.data(from: jwks)
        guard (response as? HTTPURLResponse)?.statusCode == 200, let keys = JSON.parse(jd)?["keys"] as? [JSONObject] else { throw AgentError("identity_verification_unavailable", "인증 서버에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.") }
        let kid = header["kid"] as? String
        guard let jwk = keys.first(where: { kid == nil || $0["kid"] as? String == kid }), jwk["kty"] as? String == "RSA",
              let n = (jwk["n"] as? String).flatMap({ Data(base64URL: $0) }), let e = (jwk["e"] as? String).flatMap({ Data(base64URL: $0) }) else {
            throw AgentError("invalid_id_token", "ChatGPT 인증 키를 찾지 못했습니다.")
        }
        guard let key = rsaPublicKey(modulus: n, exponent: e) else { throw AgentError("invalid_id_token", "ChatGPT 서명 키를 확인하지 못했습니다.") }
        let signingInput = Data("\(parts[0]).\(parts[1])".utf8)
        var err: Unmanaged<CFError>?
        guard SecKeyVerifySignature(key, .rsaSignatureMessagePKCS1v15SHA256, signingInput as CFData, sig as CFData, &err) else {
            throw AgentError("invalid_id_token", "ChatGPT의 인증 서명을 확인하지 못했습니다.")
        }
        try validateClaims(payload, clientId: clientId, nonce: nonce, now: Date().timeIntervalSince1970)
        return Identity(subject: payload["sub"] as! String, email: payload["email"] as? String, name: payload["name"] as? String)
    }

    /// Claim checks (separate for unit testing).
    static func validateClaims(_ p: JSONObject, clientId: String, nonce: String?, now: Double) throws {
        let bad = AgentError("invalid_id_token", "계정 정보를 확인할 수 없습니다. 다시 로그인해 주세요.")
        guard p["iss"] as? String == SIWC.issuer else { throw bad }
        let audOK: Bool
        if let a = p["aud"] as? String { audOK = a == clientId }
        else if let a = p["aud"] as? [String] { audOK = a.contains(clientId) && (a.count == 1 || p["azp"] as? String == clientId) }
        else { audOK = false }
        guard audOK else { throw bad }
        if let azp = p["azp"] as? String, azp != clientId { throw bad }
        guard let exp = (p["exp"] as? NSNumber)?.doubleValue, exp + 5 > now else { throw bad }
        guard let sub = p["sub"] as? String, !sub.isEmpty else { throw bad }
        if let nonce { guard p["nonce"] as? String == nonce else { throw bad } }
    }

    /// Build a SecKey from an RSA modulus/exponent (PKCS#1 RSAPublicKey DER).
    static func rsaPublicKey(modulus: Data, exponent: Data) -> SecKey? {
        let der = derSequence([derInteger(modulus), derInteger(exponent)])
        let attrs: [String: Any] = [kSecAttrKeyType as String: kSecAttrKeyTypeRSA, kSecAttrKeyClass as String: kSecAttrKeyClassPublic]
        return SecKeyCreateWithData(der as CFData, attrs as CFDictionary, nil)
    }
    static func derLength(_ n: Int) -> Data {
        if n < 0x80 { return Data([UInt8(n)]) }
        var bytes: [UInt8] = []
        var v = n
        while v > 0 { bytes.insert(UInt8(v & 0xff), at: 0); v >>= 8 }
        return Data([0x80 | UInt8(bytes.count)] + bytes)
    }
    static func derInteger(_ raw: Data) -> Data {
        var b = [UInt8](raw)
        while b.count > 1 && b[0] == 0 { b.removeFirst() }
        if let f = b.first, f & 0x80 != 0 { b.insert(0, at: 0) }
        return Data([0x02]) + derLength(b.count) + Data(b)
    }
    static func derSequence(_ items: [Data]) -> Data {
        let body = items.reduce(Data(), +)
        return Data([0x30]) + derLength(body.count) + body
    }
}

// MARK: - Loopback callback listener

/// Minimal HTTP server on 127.0.0.1 that receives the OAuth redirect.
// The listener, terminal result and completion are serialized on queue.
// The public port is read only after the start continuation has resumed.
final class LoopbackCallback: @unchecked Sendable {
    private var listener: NWListener?
    private let queue = DispatchQueue(label: "app.safarigpt.Luma.oauth")
    private(set) var port: UInt16 = 0
    private let expectedState: String
    private var completion: ((Result<[String: String], AgentError>) -> Void)?
    private var result: Result<[String: String], AgentError>?

    init(state: String) { expectedState = state }

    var redirectURI: String { "http://127.0.0.1:\(port)\(SIWC.callbackPath)" }

    func start(preferred: UInt16) async throws {
        do { try await listen(on: preferred) }
        catch { try await listen(on: 0) }
    }

    private func listen(on p: UInt16) async throws {
        let params = NWParameters.tcp
        params.requiredLocalEndpoint = NWEndpoint.hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: p) ?? .any)
        params.requiredInterfaceType = .loopback
        let l = try NWListener(using: params)
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
            let resumed = OSAllocatedUnfairLock(initialState: false)
            l.stateUpdateHandler = { [weak self] st in
                switch st {
                case .ready:
                    self?.port = l.port?.rawValue ?? 0
                    if resumed.withLock({ done in defer { done = true }; return !done }) { cont.resume() }
                case .failed(let e):
                    if resumed.withLock({ done in defer { done = true }; return !done }) { cont.resume(throwing: e) }
                    l.cancel()
                default: break
                }
            }
            l.newConnectionHandler = { [weak self] c in self?.handle(c) }
            l.start(queue: queue)
        }
        listener = l
    }

    func wait(timeout: TimeInterval) async throws -> [String: String] {
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<[String: String], Error>) in
            queue.async { [self] in
                if let result = self.result {
                    cont.resume(with: result.mapError { $0 as Error })
                    return
                }
                self.completion = { r in
                    switch r {
                    case .success(let v): cont.resume(returning: v)
                    case .failure(let e): cont.resume(throwing: e)
                    }
                }
                self.queue.asyncAfter(deadline: .now() + timeout) { [weak self] in self?.finish(.failure(AgentError("timeout", "로그인 시간이 초과되었습니다."))) }
            }
        }
    }

    func cancel() { queue.async { self.finish(.failure(AgentError("cancelled", "로그인을 취소했습니다."))) } }

    private func finish(_ r: Result<[String: String], AgentError>) {
        guard result == nil else { return }
        result = r
        listener?.stateUpdateHandler = nil
        listener?.cancel()
        listener = nil
        completion?(r)
        completion = nil
    }

    private func handle(_ c: NWConnection) {
        c.start(queue: queue)
        queue.asyncAfter(deadline: .now() + 5) { [weak c] in c?.cancel() }
        receive(c, prefix: Data())
    }

    private func receive(_ c: NWConnection, prefix: Data) {
        c.receive(minimumIncompleteLength: 1, maximumLength: 16384 - prefix.count) { [weak self] data, _, closed, error in
            guard let self, let data, self.result == nil else { c.cancel(); return }
            let bytes = prefix + data
            let req = String(decoding: bytes, as: UTF8.self)
            if !req.contains("\r\n\r\n") {
                if bytes.count < 16384 && !closed && error == nil { self.receive(c, prefix: bytes) }
                else { c.cancel() }
                return
            }
            let (status, body, result) = self.process(request: req)
            let html = "<!doctype html><html lang=\"ko\"><meta charset=\"utf-8\"><title>\(Bridge.appName)</title><style>body{font:16px -apple-system,system-ui;max-width:32rem;margin:18vh auto;padding:24px;color:#1d1d1f}@media(prefers-color-scheme:dark){body{background:#1e1e20;color:#f2f2f4}}h1{font-size:24px}</style>\(body)</html>"
            let resp = "HTTP/1.1 \(status)\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'none'; style-src 'unsafe-inline'\r\nConnection: close\r\nContent-Length: \(html.utf8.count)\r\n\r\n\(html)"
            c.send(content: Data(resp.utf8), completion: .contentProcessed { _ in c.cancel() })
            if let result { self.finish(result) }
        }
    }

    /// Validates the callback request. Unrelated requests don't consume the pending sign-in.
    func process(request: String) -> (String, String, Result<[String: String], AgentError>?) {
        let lines = request.components(separatedBy: "\r\n")
        let parts = (lines.first ?? "").split(separator: " ")
        guard parts.count >= 2, parts[0] == "GET" else { return ("405 Method Not Allowed", "<p>허용되지 않은 요청입니다.</p>", nil) }
        let hosts = lines.filter { $0.lowercased().hasPrefix("host:") }
        guard hosts.count == 1, hosts[0].dropFirst(5).trimmingCharacters(in: .whitespaces) == "127.0.0.1:\(port)" else { return ("400 Bad Request", "<p>호스트가 올바르지 않습니다.</p>", nil) }
        guard parts[1].hasPrefix("/"), let comps = URLComponents(string: "http://127.0.0.1\(parts[1])"), comps.path == SIWC.callbackPath else {
            return ("404 Not Found", "<p>페이지를 찾지 못했습니다.</p>", nil)
        }
        var q: [String: String] = [:]
        var dup = false
        for item in comps.queryItems ?? [] {
            if q[item.name] != nil { dup = true }
            q[item.name] = item.value ?? ""
        }
        guard !dup, let st = q["state"], constantTimeEqual(st, expectedState) else {
            return ("400 Bad Request", "<h1>로그인 요청을 확인할 수 없습니다</h1><p>로그인을 시작한 탭으로 돌아가세요.</p>", nil)
        }
        if let e = q["error"] {
            let msg = e == "access_denied" ? "ChatGPT 접근을 허용하지 않았습니다." : "ChatGPT 로그인에 실패했습니다."
            return ("200 OK", "<h1>로그인이 완료되지 않았습니다</h1><p>\(msg) 이 탭을 닫아도 됩니다.</p>", .failure(AgentError(e, msg)))
        }
        return ("200 OK", "<h1>Safari로 돌아가세요</h1><p>\(Bridge.appName)에서 계정 연결을 확인하고 있습니다. 이 탭을 닫아도 됩니다.</p>", .success(q))
    }
}

// MARK: - OAuth flows

enum ChatGPTOAuth {
    static func pkceChallenge(_ verifier: String) -> String {
        Data(SHA256.hash(data: Data(verifier.utf8))).base64URLEncoded()
    }

    static func authorizationURL(endpoint: URL, registration: Registration?, previous: ChatGPTCredentials?, hostID: String,
                                 redirect: String, state: String, nonce: String, verifier: String) throws -> URL {
        guard var comps = URLComponents(url: endpoint, resolvingAgainstBaseURL: false),
              comps.scheme == "https", comps.host == "auth.openai.com", comps.port == nil,
              comps.path == "/api/accounts/authorize" || comps.path == "/oauth/authorize",
              !hostID.isEmpty, previous == nil || registration?.id == previous?.registration.id else {
            throw AgentError("invalid_authorization", "계정과 인증 정보를 다시 확인해 주세요.")
        }
        var items: [URLQueryItem] = [
            .init(name: "client_id", value: registration?.clientId ?? "dynamic_agent_client"),
            .init(name: "ext_agent_host_id", value: hostID),
            .init(name: "response_type", value: "code"),
            .init(name: "redirect_uri", value: redirect),
            .init(name: "scope", value: SIWC.scopes),
            .init(name: "resource", value: SIWC.resource),
            .init(name: "state", value: state),
            .init(name: "nonce", value: nonce),
            .init(name: "code_challenge_method", value: "S256"),
            .init(name: "code_challenge", value: pkceChallenge(verifier)),
        ]
        if let registration {
            if let email = registration.email { items.append(.init(name: "login_hint", value: email)) }
            if let hint = previous?.idToken { items.append(.init(name: "id_token_hint", value: hint)) }
        } else {
            items.append(.init(name: "agent_name_hint", value: SIWC.appName))
        }
        comps.queryItems = items
        comps.percentEncodedQuery = comps.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        guard let url = comps.url else { throw AgentError("invalid_authorization", "로그인 주소를 생성하지 못했습니다.") }
        return url
    }

    static func signIn(registration: Registration?, previous: ChatGPTCredentials?, hostID: String) async throws -> ChatGPTCredentials {
        let cfg = try await OIDC.discover()
        let state = Random.token(), nonce = Random.token(), verifier = Random.token()
        let cb = LoopbackCallback(state: state)
        try await cb.start(preferred: SIWC.preferredPort)
        defer { cb.cancel() }
        try Task.checkCancellation()
        let url = try authorizationURL(endpoint: cfg.authorizationEndpoint, registration: registration, previous: previous,
                                       hostID: hostID, redirect: cb.redirectURI, state: state, nonce: nonce, verifier: verifier)
        guard await MainActor.run(body: { NSWorkspace.shared.open(url) }) else {
            throw AgentError("browser_unavailable", "기본 브라우저에서 로그인 창을 열지 못했습니다.")
        }
        let q = try await withTaskCancellationHandler {
            try await cb.wait(timeout: 10 * 60)
        } onCancel: { cb.cancel() }
        try Task.checkCancellation()
        let savedClient = registration?.clientId
        guard let code = q["code"], !code.isEmpty else { throw AgentError("registration_incomplete", "ChatGPT 앱 등록을 마치지 못했습니다. 다시 시도해 주세요.") }
        let returnedClient = q["client_id"]
        let clientId = returnedClient ?? savedClient
        guard let clientId, clientId != "dynamic_agent_client", clientId.range(of: "^[A-Za-z0-9_-]{1,200}$", options: .regularExpression) != nil else {
            throw AgentError("registration_incomplete", "ChatGPT 앱 등록을 마치지 못했습니다. 다시 시도해 주세요.")
        }
        if let savedClient, let returnedClient, savedClient != returnedClient {
            throw AgentError("registration_mismatch", "기존 연결과 다른 앱 정보입니다. 다시 로그인해 주세요.")
        }
        let data = try await tokenRequest(cfg.tokenEndpoint, [
            "grant_type": "authorization_code", "client_id": clientId, "code": code, "code_verifier": verifier,
            "redirect_uri": cb.redirectURI, "resource": SIWC.resource,
        ])
        guard let idToken = data["id_token"] as? String else { throw AgentError("invalid_id_token", "ChatGPT 계정 정보를 확인하지 못했습니다.") }
        let ident = try await OIDC.verify(idToken: idToken, clientId: clientId, nonce: nonce, jwks: cfg.jwksURI)
        if let prev = registration, prev.subject != ident.subject {
            throw AgentError("account_mismatch", "선택한 계정과 다른 ChatGPT 계정입니다.")
        }
        return try credentials(from: data, clientId: clientId, identity: ident, requireRefresh: false)
    }

    static func refresh(_ c: ChatGPTCredentials) async throws -> ChatGPTCredentials {
        guard let rt = c.refreshToken else { throw AgentError("invalid_grant", "ChatGPT 연결이 만료되었습니다. 다시 로그인해 주세요.") }
        let cfg = try await OIDC.discover()
        var data = try await tokenRequest(cfg.tokenEndpoint, ["grant_type": "refresh_token", "client_id": c.clientId, "refresh_token": rt, "resource": SIWC.resource])
        if data["scope"] == nil { data["scope"] = c.scopes.joined(separator: " ") }
        var ident = OIDC.Identity(subject: c.subject, email: c.email, name: c.name)
        if let idt = data["id_token"] as? String {
            ident = try await OIDC.verify(idToken: idt, clientId: c.clientId, nonce: nil, jwks: cfg.jwksURI)
            guard ident.subject == c.subject else { throw AgentError("account_mismatch", "갱신된 계정 정보가 일치하지 않습니다. 다시 로그인해 주세요.") }
        }
        if data["id_token"] == nil { data["id_token"] = c.idToken }
        return try credentials(from: data, clientId: c.clientId, identity: ident, requireRefresh: true)
    }

    static func revoke(_ c: ChatGPTCredentials) async -> Bool {
        guard let rt = c.refreshToken else { return true }
        guard let cfg = try? await OIDC.discover(), let ep = cfg.revocationEndpoint else { return false }
        var req = URLRequest(url: ep)
        req.httpMethod = "POST"
        req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        req.httpBody = form(["token": rt, "token_type_hint": "refresh_token", "client_id": c.clientId])
        req.timeoutInterval = 8
        for attempt in 0...1 {
            if attempt == 1 { try? await Task.sleep(nanoseconds: 800_000_000) }
            if let (_, response) = try? await OpenAIHTTP.session.data(for: req), let http = response as? HTTPURLResponse,
               http.statusCode < 500 { return http.statusCode == 200 }
        }
        return false
    }

    static func credentials(from d: JSONObject, clientId: String, identity: OIDC.Identity, requireRefresh: Bool) throws -> ChatGPTCredentials {
        guard let scope = d["scope"] as? String else { throw AgentError("invalid_token_response", "ChatGPT 플랜 사용 권한을 확인하지 못했습니다.") }
        let scopes = scope.split(whereSeparator: { $0 == " " }).map(String.init)
        guard let at = d["access_token"] as? String, !at.isEmpty, (d["token_type"] as? String)?.lowercased() == "bearer",
              let exp = (d["expires_in"] as? NSNumber)?.doubleValue, exp > 0 else {
            throw AgentError("invalid_token_response", "인증 정보가 부족합니다. 다시 로그인해 주세요.")
        }
        let rt = d["refresh_token"] as? String
        if (requireRefresh || scopes.contains("offline_access")) && (rt ?? "").isEmpty {
            throw AgentError("invalid_token_response", "계정을 갱신할 수 없습니다. 다시 로그인해 주세요.")
        }
        return ChatGPTCredentials(clientId: clientId, accessToken: at, refreshToken: rt, expiresAt: Date().timeIntervalSince1970 + exp, scopes: scopes,
                                  subject: identity.subject, email: identity.email, name: identity.name, idToken: d["id_token"] as? String)
    }

    static func form(_ p: [String: String]) -> Data {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        let enc = { (s: String) in s.addingPercentEncoding(withAllowedCharacters: allowed) ?? "" }
        return Data(p.sorted { $0.key < $1.key }.map { "\(enc($0.key))=\(enc($0.value))" }.joined(separator: "&").utf8)
    }

    static func tokenRequest(_ url: URL, _ params: [String: String]) async throws -> JSONObject {
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.httpBody = form(params)
        req.timeoutInterval = 30
        let (d, r) = try await OpenAIHTTP.session.data(for: req)
        let obj = JSON.parse(d) ?? [:]
        guard let http = r as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            let code = (obj["error"] as? String) ?? ((obj["error"] as? JSONObject)?["code"] as? String) ?? "token_error"
            if code == "invalid_grant" { throw AgentError("invalid_grant", "ChatGPT 연결이 만료되거나 해제되었습니다. 다시 로그인해 주세요.") }
            throw AgentError(code, "ChatGPT 로그인에 실패했습니다. 다시 시도해 주세요.")
        }
        return obj
    }
}
