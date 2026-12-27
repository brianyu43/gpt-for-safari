import Foundation
import Combine

protocol BrowserConnection: AnyObject {
    var id: UUID { get }
    var profileId: String? { get set }
    var tools: [JSONObject] { get set }
    func send(_ obj: JSONObject)
    func close()
}
extension WSClient: BrowserConnection {}

private final class Run {
    let id: String
    let messageID = UUID().uuidString
    let client: BrowserConnection
    var conversation: Conversation
    var task: Task<Void, Never>?
    var pending: (id: String, reply: CheckedContinuation<String, Error>)?

    init(id: String, client: BrowserConnection, conversation: Conversation) {
        self.id = id
        self.client = client
        self.conversation = conversation
    }
}

/// One serial owner for application state, client routing and the transcript.
/// The model stream and Keychain work execute outside this actor.
@MainActor
final class Hub: ObservableObject {
    private let server = WebSocketServer(queue: .main)
    private let secret: String
    private let store: ConversationStore
    private let provider: ChatGPTProvider
    private var clients: [UUID: BrowserConnection] = [:]
    private var runs: [String: Run] = [:]
    private var authTask: Task<Void, Never>?
    private var modelTask: Task<Void, Never>?
    private var keychainNeedsRetry = false

    @Published private(set) var accounts: [Registration] = []
    @Published private(set) var active: Registration?
    @Published private(set) var state = "checking"
    @Published private(set) var detail = "계정 확인 중…"
    @Published private(set) var notice: String?
    @Published private(set) var bridgeError: String?
    @Published private(set) var signingIn = false
    private var models: [JSONObject] = []
    var showSettings: (() -> Void)?

    init(provider: ChatGPTProvider = ChatGPTProvider(accounts: Accounts()),
         store: ConversationStore = ConversationStore(), secret: String = Random.token()) {
        self.provider = provider
        self.store = store
        self.secret = secret
    }

    func start() {
        try? FileManager.default.removeItem(at: Bridge.quitMarker)
        server.onClient = { [weak self] client in
            guard let self, self.clients.count < 32 else { client.close(); return }
            self.clients[client.id] = client
            client.onMessage = { [weak self] client, message in self?.receive(client, message) }
            client.onClose = { [weak self] client in self?.disconnected(client) }
            DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak client] in
                if client?.profileId == nil { client?.close() }
            }
        }
        server.start { [weak self] result in
            guard let self else { return }
            do {
                let port = try result.get()
                let info: JSONObject = ["port": Int(port), "token": self.secret, "pid": Int(getpid())]
                try Paths.writePrivate(JSON.data(info), to: Bridge.connectionFile)
            } catch {
                self.bridgeError = "확장 연결을 시작하지 못했습니다. \(Bridge.appName)를 다시 실행해 주세요."
                self.server.stop()
            }
        }
        refresh()
    }

    func stop() {
        authTask?.cancel()
        modelTask?.cancel()
        cancelAll()
        for client in Array(clients.values) { client.close() }
        server.stop()
        if let data = try? Data(contentsOf: Bridge.connectionFile),
           JSON.parse(data)?["token"] as? String == secret {
            try? Paths.writePrivate(Data(), to: Bridge.quitMarker)
            try? FileManager.default.removeItem(at: Bridge.connectionFile)
        }
    }

    private func status() -> JSONObject {
        var s: JSONObject = ["id": "chatgpt", "name": "ChatGPT", "state": state,
                             "detail": detail, "available": state == "ready", "models": models]
        s["defaultModel"] = models.first?["id"]
        s["account"] = active?.label
        return ["accountId": active?.id ?? "", "providers": [s]]
    }

    private func broadcast() {
        var message = status()
        message["type"] = "providers"
        message["error"] = notice
        for client in clients.values where client.profileId != nil { client.send(message) }
    }

    func refresh() {
        guard authTask == nil, modelTask == nil else { return }
        modelTask = Task {
            await reloadAccount()
            if !Task.isCancelled { modelTask = nil }
        }
    }

    private func reloadAccount() async {
        do {
            let index = try await provider.accounts.index()
            if keychainNeedsRetry { try await provider.accounts.savePendingRotation() }
            keychainNeedsRetry = false
            try Task.checkCancellation()
            accounts = index.records
            active = index.get(index.activeID)
            models = []
            guard let active else {
                state = "signed_out"
                detail = "ChatGPT 계정에 연결해 주세요."
                broadcast()
                return
            }
            let list = try await provider.listModels(account: active.id)
            try Task.checkCancellation()
            models = list
            state = models.isEmpty ? "error" : "ready"
            detail = models.isEmpty ? "이 계정에 6.3 Astra 또는 6.2 Sol이 제공되지 않습니다." : "ChatGPT 플랜 사용 중"
        } catch {
            if Task.isCancelled { return }
            state = "error"
            keychainNeedsRetry = (error as? AgentError)?.code == "keychain_error"
            detail = (error as? AgentError)?.message ?? "ChatGPT 연결을 확인한 후 다시 시도해 주세요."
        }
        broadcast()
    }

    func signIn(_ registration: Registration? = nil) {
        guard authTask == nil else { return }
        beginAccountChange("브라우저에서 로그인을 완료해 주세요.")
        signingIn = true
        authTask = Task {
            do {
                try await provider.accounts.signIn(selected: registration?.id)
            } catch {
                notice = Task.isCancelled ? "로그인을 취소했습니다." : (error as? AgentError)?.message ?? "로그인하지 못했습니다. 다시 시도해 주세요."
            }
            endAccountChange()
        }
    }

    func cancelSignIn() { if signingIn { authTask?.cancel() } }

    func signOut() {
        guard authTask == nil else { return }
        beginAccountChange("로그아웃 중…")
        authTask = Task {
            do {
                if try await !provider.accounts.signOut() {
                    notice = "이 Mac에서 로그아웃했습니다. 원격 해제를 확인하지 못했습니다. ChatGPT 설정에서 연결을 확인해 주세요."
                }
                active = nil
            } catch {
                notice = "로그아웃하지 못했습니다. 키체인 접근을 확인해 주세요."
            }
            endAccountChange()
        }
    }

    private func beginAccountChange(_ text: String) {
        modelTask?.cancel()
        modelTask = nil
        cancelAll()
        state = "checking"
        models = []
        notice = nil
        detail = text
        broadcast()
    }

    private func endAccountChange() {
        signingIn = false
        authTask = nil
        refresh()
    }

    // MARK: Authenticated local protocol

    func receive(_ client: BrowserConnection, _ message: JSONObject) {
        guard let profile = client.profileId else {
            guard message["type"] as? String == "hello", message["role"] as? String == "extension",
                  let profile = message["profile"] as? String, Bridge.validProfile(profile),
                  let proof = message["token"] as? String,
                  constantTimeEqual(proof, Bridge.proof(secret: secret, profile: profile)) else {
                client.close()
                return
            }
            for old in Array(clients.values) where old.profileId == profile { old.close() }
            client.profileId = profile
            client.tools = (message["tools"] as? [JSONObject] ?? []).filter { Prompts.tools[$0["name"] as? String ?? ""] != nil }
            clients[client.id] = client
            client.send(["type": "welcome"])
            return
        }
        guard clients[client.id] === client else { return }
        if message["type"] as? String == "tool_result" {
            handleToolResult(client, message)
            return
        }
        guard message["type"] as? String == "req", let id = message["id"] as? String, id.utf8.count <= 128,
              let method = message["method"] as? String else { return }
        var response: JSONObject = ["type": "res", "id": id]
        do {
            let params = message["params"] as? JSONObject ?? [:]
            response["result"] = try handle(method, params, client, profile)
        } catch {
            let error = error as? AgentError ?? AgentError("local_data", "Mac의 대화 기록을 확인해 주세요.")
            response["error"] = ["code": error.code, "message": error.message]
        }
        client.send(response)
    }

    func disconnected(_ client: BrowserConnection) {
        clients[client.id] = nil
        for run in Array(runs.values) where run.client === client { cancel(run) }
    }

    private func handle(_ method: String, _ params: JSONObject, _ client: BrowserConnection, _ profile: String) throws -> Any {
        switch method {
        case "providers":
            // Don't reopen a dismissed macOS authentication dialog every time
            // a panel connects. Only the explicit retry should do that.
            if state == "error" && (!keychainNeedsRetry || params["retry"] as? Bool == true) { refresh() }
            return status()
        case "chatgpt_signin":
            if active == nil && accounts.count > 1 { showSettings?() }
            else { signIn(active ?? accounts.first) }
            return true
        case "chatgpt_signout": signOut(); return true
        case "cancel":
            if let id = params["runId"] as? String, let run = runs[id], run.client === client { cancel(run) }
            return true
        default: break
        }
        guard let active, params["accountId"] as? String == active.id, authTask == nil else { throw Accounts.unauthorized }
        let owner = Owner(profile: profile, account: active.id)
        let cid = params["conversationId"] as? String ?? ""
        switch method {
        case "conversations": return store.list(owner).map { $0.summaryJSON() }
        case "load": return try store.get(cid, owner: owner).json()
        case "delete":
            _ = try store.get(cid, owner: owner)
            for run in Array(runs.values) where run.conversation.id == cid { cancel(run) }
            try store.delete(cid, owner: owner)
            return true
        case "send":
            guard state == "ready" else { throw AgentError("unavailable", detail) }
            return try send(params, owner: owner, client: client)
        default: throw AgentError("unsupported", "지원하지 않는 요청입니다.")
        }
    }

    // MARK: Turns

    private func send(_ params: JSONObject, owner: Owner, client: BrowserConnection) throws -> JSONObject {
        guard let id = params["runId"] as? String, UUID(uuidString: id) != nil, runs[id] == nil else {
            throw AgentError("invalid_run", "중복되었거나 유효하지 않은 요청입니다.")
        }
        let input = try TurnInput(params: params)
        let selected = params["model"] as? String ?? models.first?["id"] as? String
        guard let model = selected, let entry = models.first(where: { $0["id"] as? String == model }) else {
            throw AgentError("no_model", "사용할 수 있는 모델을 선택하세요.")
        }
        guard let effort = (params["effort"] ?? entry["defaultEffort"]) as? String,
              let allowed = entry["efforts"] as? [String], allowed.contains(effort) else {
            throw AgentError("invalid_effort", "선택한 모델의 추론 강도를 다시 선택하세요.")
        }
        var conversation: Conversation
        if let cid = params["conversationId"] as? String {
            conversation = try store.get(cid, owner: owner)
            guard !runs.values.contains(where: { $0.conversation.id == cid }),
                  !conversation.messages.contains(where: { $0.id == id }) else {
                throw AgentError("busy", "이미 처리한 요청이거나 다른 탭에서 답변을 작성하고 있습니다.")
            }
            conversation.model = model
        } else {
            conversation = store.create(model: model, title: input.text, owner: owner)
        }
        conversation.effort = effort
        let history = conversation.messages
        let timestamp = Date().timeIntervalSince1970 * 1000
        conversation.messages.append(UIMessage(id: id, role: "user", blocks: [Block(type: "text", text: input.text)], createdAt: timestamp))
        conversation.updatedAt = timestamp
        try store.update(conversation)
        let run = Run(id: id, client: client, conversation: conversation)
        runs[id] = run
        run.task = Task {
            guard runs[id] === run else { return }
            emit(run, ["kind": "message_start"])
            emit(run, ["kind": "status", "text": "\(model) · 답변 준비 중…"])
            do {
                try await provider.agentLoop(account: owner.account, input: input, history: history,
                                             model: model, effort: effort, tools: client.tools) { event in
                    self.emit(run, event)
                } call: { name, args in
                    try await self.tool(run, name, args)
                }
                finish(run)
            } catch {
                guard runs[id] === run else { return }
                let failure = error as? AgentError ?? AgentError("network_error", "ChatGPT에 연결하지 못했습니다. 네트워크를 확인해 주세요.")
                emit(run, ["kind": "error", "text": failure.message, "code": failure.code])
                finish(run)
                if failure.code == "keychain_error" {
                    keychainNeedsRetry = true
                    state = "error"
                    detail = failure.message
                    broadcast()
                }
            }
        }
        return ["conversationId": conversation.id]
    }

    private func emit(_ run: Run, _ event: JSONObject) {
        guard runs[run.id] === run else { return }
        var event = event
        event["messageId"] = run.messageID
        run.conversation.apply(event)
        try? store.update(run.conversation, persist: false)
        run.client.send(["type": "chat", "runId": run.id, "conversationId": run.conversation.id, "event": event])
    }

    private func cancelAll() { for run in Array(runs.values) { cancel(run) } }

    private func cancel(_ run: Run) {
        run.task?.cancel()
        finish(run, cancelled: true)
    }

    private func finish(_ run: Run, cancelled: Bool = false) {
        guard runs[run.id] === run else { return }
        run.pending?.reply.resume(throwing: CancellationError())
        run.pending = nil
        emit(run, ["kind": "done", "cancelled": cancelled])
        runs[run.id] = nil
        do { try store.update(run.conversation) }
        catch {
            notice = "이 대화의 최신 내용을 디스크에 저장하지 못했습니다."
            broadcast()
        }
    }

    private func tool(_ run: Run, _ name: String, _ args: JSONObject) async throws -> String {
        guard runs[run.id] === run, run.pending == nil, let summary = Prompts.tools[name] else { throw CancellationError() }
        let id = UUID().uuidString
        emit(run, ["kind": "tool_start", "toolId": id, "name": name, "summary": summary])
        return try await withCheckedThrowingContinuation { reply in
            run.pending = (id, reply)
            run.client.send(["type": "tool_call", "id": id, "runId": run.id, "name": name, "args": args])
            DispatchQueue.main.asyncAfter(deadline: .now() + 120) { [weak self, weak run] in
                guard let self, let run, run.pending?.id == id else { return }
                self.cancel(run)
            }
        }
    }

    private func handleToolResult(_ client: BrowserConnection, _ message: JSONObject) {
        guard let id = message["runId"] as? String, let run = runs[id], run.client === client,
              let pending = run.pending, pending.id == message["id"] as? String,
              let result = message["result"] as? JSONObject, let parts = result["content"] as? [JSONObject] else { return }
        run.pending = nil
        let failed = result["isError"] as? Bool == true
        emit(run, ["kind": "tool_end", "toolId": pending.id, "status": failed ? "denied" : "done"])
        if failed {
            // A denial or stale target must not be retried by the model.
            pending.reply.resume(throwing: AgentError("tool_denied", "거절되거나 변경된 작업을 중지했습니다."))
        } else {
            let text = parts.compactMap { $0["text"] as? String }.joined(separator: "\n")
            pending.reply.resume(returning: String(text.prefix(16_000)))
        }
    }
}
