import Foundation

/// Server-sent events parser for the Responses API stream.
struct SSEParser {
    private var dataLines: [String] = []
    /// Feed one line (without newline). Returns a complete event's data when a blank line ends it.
    mutating func feed(_ line: String) -> String? {
        if line.isEmpty {
            defer { dataLines.removeAll() }
            return dataLines.isEmpty ? nil : dataLines.joined(separator: "\n")
        }
        if line.hasPrefix(":") { return nil }
        if line.hasPrefix("data:") {
            var v = String(line.dropFirst(5))
            if v.hasPrefix(" ") { v.removeFirst() }
            dataLines.append(v)
        }
        return nil
    }
    mutating func flush() -> String? {
        defer { dataLines.removeAll() }
        return dataLines.isEmpty ? nil : dataLines.joined(separator: "\n")
    }
}

/// ChatGPT via Sign in with ChatGPT + the public Responses API (plan usage, no API key).
struct ChatGPTProvider {
    private static let namespace = "luma_safari"
    let accounts: Accounts
    var session = OpenAIHTTP.session

    private func authorizedRequest(_ endpoint: String, account: String, body: Data? = nil,
                                   rejectedToken: String? = nil) async throws -> (URLSession.AsyncBytes, HTTPURLResponse) {
        try Task.checkCancellation()
        let token = try await accounts.accessToken(account, rejectedToken: rejectedToken)
        try Task.checkCancellation()
        var req = URLRequest(url: URL(string: "\(SIWC.resource)/\(endpoint)")!)
        req.httpMethod = body == nil ? "GET" : "POST"
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue(body == nil ? "application/json" : "text/event-stream", forHTTPHeaderField: "Accept")
        if let body { req.httpBody = body; req.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        req.timeoutInterval = body == nil ? 20 : 180
        let (bytes, resp) = try await session.bytes(for: req)
        guard let http = resp as? HTTPURLResponse else { throw AgentError("network_error", "ChatGPT에 연결하지 못했습니다.") }
        if http.statusCode == 401 && rejectedToken == nil {
            bytes.task.cancel()
            return try await authorizedRequest(endpoint, account: account, body: body, rejectedToken: token)
        }
        guard http.statusCode == 200 else {
            let data = try await Self.readAll(bytes, limit: 64_000)
            throw Self.apiError(JSON.parse(data), status: http.statusCode)
        }
        return (bytes, http)
    }

    private static func readAll(_ bytes: URLSession.AsyncBytes, limit: Int = 4_000_000) async throws -> Data {
        var d = Data()
        for try await b in bytes { d.append(b); if d.count > limit { bytes.task.cancel(); break } }
        return d
    }

    func listModels(account: String) async throws -> [JSONObject] {
        let (bytes, _) = try await authorizedRequest("models", account: account)
        let data = try await Self.readAll(bytes)
        guard let arr = JSON.parse(data)?["models"] as? [JSONObject] else {
            throw AgentError("invalid_model_catalog", "모델 목록을 읽지 못했습니다.")
        }
        return Self.modelChoices(arr)
    }

    // Keep the account's actual identifiers and availability, including a
    // dated snapshot only if there is no unversioned entry for that model.
    static func modelChoices(_ catalog: [JSONObject]) -> [JSONObject] {
        let requested = [("gpt-6.3-astra", "6.3 Astra"), ("gpt-6.2-sol", "6.2 Sol")]
        return requested.compactMap { slug, name -> JSONObject? in
            let matches = catalog.filter { item in
                guard item["visibility"] as? String == "list", let id = item["slug"] as? String else { return false }
                return id == slug || id.range(of: "^" + NSRegularExpression.escapedPattern(for: slug) + "-[0-9]{4}-[0-9]{2}-[0-9]{2}$", options: .regularExpression) != nil
            }
            guard let item = matches.first(where: { $0["slug"] as? String == slug }) ?? matches.first,
                  let id = item["slug"] as? String else { return nil }
            let levels = ["low", "medium", "high", "xhigh", "max"]
            let reported = (item["supported_reasoning_levels"] ?? item["supported_reasoning_efforts"]) as? [Any]
            let supported = reported?.compactMap { ($0 as? String) ?? (($0 as? JSONObject)?["effort"] as? String) }
            let efforts = levels.filter { supported?.contains($0) ?? (slug == "gpt-6.3-astra" || $0 != "max") }
            guard !efforts.isEmpty else { return nil }
            let preferred = (item["default_reasoning_level"] ?? item["default_reasoning_effort"]) as? String ?? "medium"
            return ["id": id, "name": name, "efforts": efforts,
                    "defaultEffort": efforts.contains(preferred) ? preferred : efforts[0]]
        }
    }

    static func apiError(_ body: JSONObject?, status: Int) -> AgentError {
        let err = body?["error"] as? JSONObject
        let code = (err?["code"] as? String) ?? (body?["code"] as? String) ?? (body?["error"] as? String)
            ?? (err?["type"] as? String) ?? "http_\(status)"
        switch code {
        case "subscription_sharing_usage_limit_exceeded":
            return AgentError(code, "ChatGPT 앱 사용 한도에 도달했습니다. ChatGPT에서 사용량을 확인해 주세요.")
        case "subscription_sharing_usage_unavailable":
            return AgentError(code, "이 계정에서는 현재 ChatGPT 플랜을 사용할 수 없습니다. 플랜과 워크스페이스 설정을 확인해 주세요.")
        case "subscription_sharing_unsupported_capability":
            return AgentError(code, "현재 모델이나 워크스페이스에서 요청한 도구를 지원하지 않습니다.")
        default: break
        }
        if status == 401 { return Accounts.unauthorized }
        if status == 403 { return AgentError("forbidden", "ChatGPT 플랜 사용 권한을 확인해 주세요.") }
        if status == 429 { return AgentError("rate_limited", "요청 한도에 도달했습니다. 잠시 후 다시 시도해 주세요.") }
        if status == 400 {
            // Only surface known field names, never prompts, server text or credentials.
            let detail = [code, err?["param"], err?["message"], body?["detail"]]
                .compactMap { $0 as? String }.joined(separator: " ").lowercased()
            let fields = ["web_search", "parallel_tool_calls", "tool_choice", "function_call_output", "function_call",
                          "namespace", "parameters", "tools", "output_text", "input_text", "content",
                          "assistant", "input", "reasoning", "model", "instructions"]
            let field = fields.filter { detail.contains($0) }.prefix(3).joined(separator: ", ")
            let hint = field.isEmpty ? "" : " · " + field
            return AgentError("invalid_request", "ChatGPT에서 요청 형식을 거부했습니다. (400\(hint))")
        }
        return AgentError(code, "ChatGPT에서 요청을 완료하지 못했습니다. (\(status))")
    }

    typealias Update = @MainActor (JSONObject) -> Void
    typealias ToolCall = @MainActor (String, JSONObject) async throws -> String

    static func requestBody(model: String, effort: String, items: [JSONObject], tools: [JSONObject]) -> JSONObject {
        var body: JSONObject = [
            "model": model,
            "reasoning": ["effort": effort],
            "instructions": Prompts.system,
            "input": items,
            "store": false,
            "stream": true,
            "include": ["reasoning.encrypted_content"]
        ]
        let functions: [JSONObject] = tools.compactMap { t in
            guard let name = t["name"] as? String, Prompts.tools[name] != nil,
                  let params = (t["input_schema"] ?? t["inputSchema"]) as? JSONObject,
                  let description = t["description"] as? String else { return nil }
            return ["type": "function", "name": name, "description": description, "parameters": params, "strict": false]
        }
        // The default tool choice is automatic. Hosted search needs no Safari tab access.
        var available: [JSONObject] = [["type": "web_search"]]
        if !functions.isEmpty {
            available.append(["type": "namespace", "name": namespace,
                              "description": "Use only the user's explicitly attached Safari pages for this request.",
                              "tools": functions])
            body["parallel_tool_calls"] = false
        }
        body["tools"] = available
        return body
    }

    /// This turn's sources and tool output remain in memory until completion.
    /// A subsequent turn starts from the visible transcript only.
    func agentLoop(account: String, input: TurnInput, history: [UIMessage], model: String, effort: String, tools: [JSONObject],
                   update: Update, call: ToolCall) async throws {
        var items = input.input(history: history)
        var seen = Set<String>()
        for _ in 0..<12 {
            try Task.checkCancellation()
            let payload = Self.requestBody(model: model, effort: effort, items: items, tools: input.actionTabs.isEmpty ? [] : tools)
            let outputs = try await streamOnce(account: account, body: payload, update: update)
            let cleaned = outputs.map { o -> JSONObject in
                if o["type"] as? String == "web_search_call" { return o }
                var o = o
                if o["type"] as? String != "reasoning" { o["id"] = nil }
                o["status"] = nil
                return o
            }
            items.append(contentsOf: cleaned)
            let calls = cleaned.filter { $0["type"] as? String == "function_call" }
            if calls.isEmpty { return }
            for f in calls {
                try Task.checkCancellation()
                guard let callId = f["call_id"] as? String, !callId.isEmpty, seen.insert(callId).inserted,
                      seen.count <= 12, let rawName = f["name"] as? String,
                      (f["namespace"] as? String ?? Self.namespace) == Self.namespace,
                      let argsString = f["arguments"] as? String, let args = JSON.parse(argsString),
                      let tab = args["tabId"] as? Int, input.actionTabs.contains(tab) else {
                    throw AgentError("invalid_tool_call", "허용된 탭과 작업 범위를 벗어났습니다.")
                }
                let prefix = Self.namespace + "."
                let name = rawName.hasPrefix(prefix) ? String(rawName.dropFirst(prefix.count)) : rawName
                guard Prompts.tools[name] != nil, tools.contains(where: { $0["name"] as? String == name }) else {
                    throw AgentError("unsupported_tool", "이 작업은 지원하지 않습니다.")
                }
                let result = try await call(name, args)
                items.append(["type": "function_call_output", "call_id": callId, "output": result])
            }
        }
        throw AgentError("max_steps", "허용된 작업 횟수를 초과해 중지했습니다.")
    }

    private func streamOnce(account: String, body: JSONObject, update: Update) async throws -> [JSONObject] {
        let (bytes, _) = try await authorizedRequest("responses", account: account, body: JSON.data(body))
        defer { bytes.task.cancel() }
        var parser = SSEParser()
        var outputs: [JSONObject] = []
        var textLength = 0
        var searching = false
        var partStart = 0
        var streamedCitations: [WebCitation] = []
        func searchStatus(_ active: Bool) async {
            guard searching != active else { return }
            searching = active
            await update(["kind": "status", "text": active ? "웹 검색 중…" : "답변 작성 중…"])
        }
        func appendText(_ text: String) async {
            await searchStatus(false)
            textLength += text.unicodeScalars.count
            await update(["kind": "text_delta", "text": text])
        }
        func handle(_ data: String) async throws -> Bool {
            guard let ev = JSON.parse(data) else { return false }
            switch ev["type"] as? String {
            case "response.web_search_call.in_progress", "response.web_search_call.searching":
                await searchStatus(true)
            case "response.web_search_call.completed", "response.web_search_call.failed":
                await searchStatus(false)
            case "response.content_part.added":
                partStart = textLength
            case "response.output_text.annotation.added":
                if streamedCitations.count < 100, let a = ev["annotation"] as? JSONObject,
                   let citation = Self.citation(a, offset: partStart, length: textLength - partStart) {
                    streamedCitations.append(citation)
                }
            case "response.output_text.delta":
                if let d = ev["delta"] as? String { await appendText(d) }
            case "response.output_item.added":
                if let item = ev["item"] as? JSONObject {
                    switch item["type"] as? String {
                    case "web_search_call": await searchStatus(true)
                    case "reasoning": await update(["kind": "status", "text": "생각 중…"])
                    case "function_call": await update(["kind": "status", "text": "Safari 작업 준비 중…"])
                    case "message":
                        searching = false
                        if textLength > 0 { await appendText("\n\n") }
                        partStart = textLength
                        await update(["kind": "status", "text": "답변 작성 중…"])
                    default: break
                    }
                }
            case "response.output_item.done":
                if let item = ev["item"] as? JSONObject {
                    if item["type"] as? String == "web_search_call" { await searchStatus(false) }
                    outputs.append(item)
                }
            case "response.completed":
                if let all = (ev["response"] as? JSONObject)?["output"] as? [JSONObject], !all.isEmpty {
                    outputs = all
                }
                let needsText = textLength == 0
                var offset = 0
                var citations: [WebCitation] = []
                for output in outputs where output["type"] as? String == "message" {
                    if offset > 0 {
                        if needsText { await appendText("\n\n") }
                        offset += 2
                    }
                    for part in output["content"] as? [JSONObject] ?? [] {
                        guard let text = (part["text"] ?? part["refusal"]) as? String else { continue }
                        if needsText { await appendText(text) }
                        let length = text.unicodeScalars.count
                        for a in part["annotations"] as? [JSONObject] ?? [] {
                            if citations.count >= 100 { break }
                            if let citation = Self.citation(a, offset: offset, length: length) { citations.append(citation) }
                        }
                        offset += length
                    }
                }
                // Prefer final annotations (with authoritative positions). Some streams only send events.
                if citations.isEmpty { citations = streamedCitations }
                if textLength > 0 && !citations.isEmpty {
                    await update(["kind": "web_citations", "citations": citations.map { $0.json() }])
                }
                return true
            case "response.failed", "error": throw Self.apiError((ev["response"] as? JSONObject) ?? ev, status: 200)
            case "response.incomplete": throw AgentError("response_incomplete", "ChatGPT가 응답 도중 중단되었습니다.")
            default: break
            }
            return false
        }

        // Respect SSE framing, including multi-line data, CRLF and a final
        // unterminated event. URLSession's lines sequence may drop blank lines.
        var line = Data()
        var pendingBytes = 0
        for try await byte in bytes {
            pendingBytes += 1
            guard pendingBytes < 8_000_000 else { throw AgentError("event_limit", "응답 크기 한도를 초과했습니다.") }
            if byte != 10 {
                if byte != 13 { line.append(byte) }
                continue
            }
            try Task.checkCancellation()
            let value = String(decoding: line, as: UTF8.self)
            line.removeAll(keepingCapacity: true)
            if let event = parser.feed(value) {
                pendingBytes = 0
                if try await handle(event) { return outputs }
            }
        }
        try Task.checkCancellation()
        if !line.isEmpty { _ = parser.feed(String(decoding: line, as: UTF8.self)) }
        if let event = parser.flush(), try await handle(event) { return outputs }
        throw AgentError("stream_interrupted", "답변이 끝나기 전에 연결이 끊겼습니다.")
    }

    private static func citation(_ a: JSONObject, offset: Int, length: Int) -> WebCitation? {
        guard a["type"] as? String == "url_citation" else { return nil }
        let end = (a["end_index"] as? Int).flatMap { (0...length).contains($0) ? offset + $0 : nil }
        return WebCitation(a, end: end)
    }
}
