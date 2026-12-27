import Foundation

struct WebCitation: Codable, Hashable {
    let url: String
    let title: String
    // Unicode scalar offset within the displayed text block, not a byte index.
    let end: Int?

    init?(_ source: JSONObject, end: Int?) {
        guard let url = source["url"] as? String, url.utf8.count <= 8192,
              !url.contains("\\"), url.rangeOfCharacter(from: .whitespacesAndNewlines) == nil,
              let parts = URLComponents(string: url), ["http", "https"].contains(parts.scheme?.lowercased()),
              let host = parts.host, !host.isEmpty, parts.user == nil, parts.password == nil else { return nil }
        self.url = url
        let title = (source["title"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        self.title = title.isEmpty ? host : String(title.prefix(300))
        self.end = end
    }

    func json() -> JSONObject {
        var o: JSONObject = ["url": url, "title": title]
        if let end { o["end"] = end }
        return o
    }
}

struct Block: Codable {
    var type: String          // text | tool | error | notice
    var text: String?
    var id: String?
    var name: String?
    var summary: String?
    var status: String?
    var detail: String?
    var webCitations: [WebCitation]?

    func json() -> JSONObject {
        var o: JSONObject = ["type": type]
        if let text { o["text"] = text }
        if let id { o["id"] = id }
        if let name { o["name"] = name }
        if let summary { o["summary"] = summary }
        if let status { o["status"] = status }
        if let detail { o["detail"] = detail }
        if let webCitations { o["webCitations"] = webCitations.map { $0.json() } }
        return o
    }
}

struct UIMessage: Codable {
    var id: String
    var role: String
    var blocks: [Block]
    var createdAt: Double

    func json() -> JSONObject { ["id": id, "role": role, "blocks": blocks.map { $0.json() }, "createdAt": createdAt] }
}

struct Conversation: Codable {
    var id: String
    var title: String
    var provider: String
    var model: String?
    var effort: String?
    var createdAt: Double
    var updatedAt: Double
    var messages: [UIMessage]
    var profileId: String
    var accountId: String

    func summaryJSON() -> JSONObject {
        var o: JSONObject = ["id": id, "title": title, "provider": provider, "updatedAt": updatedAt]
        if let model { o["model"] = model }
        if let effort { o["effort"] = effort }
        return o
    }
    func json() -> JSONObject {
        var o = summaryJSON()
        o["messages"] = messages.map { $0.json() }
        return o
    }

    /// Apply a streamed event to the UI transcript (mirrors the extension logic).
    mutating func apply(_ ev: JSONObject) {
        let kind = ev["kind"] as? String ?? ""
        func idx(_ mid: String?) -> Int? {
            guard let mid else { return nil }
            if let i = messages.firstIndex(where: { $0.id == mid }) { return i }
            messages.append(UIMessage(id: mid, role: "assistant", blocks: [], createdAt: Date().timeIntervalSince1970 * 1000))
            return messages.count - 1
        }
        switch kind {
        case "message_start": _ = idx(ev["messageId"] as? String)
        case "text_delta":
            guard let i = idx(ev["messageId"] as? String), let t = ev["text"] as? String else { return }
            if let last = messages[i].blocks.last, last.type == "text" {
                messages[i].blocks[messages[i].blocks.count - 1].text = (last.text ?? "") + t
            } else {
                messages[i].blocks.append(Block(type: "text", text: t))
            }
        case "web_citations":
            guard let i = idx(ev["messageId"] as? String), let j = messages[i].blocks.indices.last,
                  messages[i].blocks[j].type == "text", let sources = ev["citations"] as? [JSONObject] else { return }
            messages[i].blocks[j].webCitations = sources.compactMap { WebCitation($0, end: $0["end"] as? Int) }
        case "tool_start":
            guard let i = idx(ev["messageId"] as? String) else { return }
            messages[i].blocks.append(Block(type: "tool", id: ev["toolId"] as? String, name: ev["name"] as? String, summary: ev["summary"] as? String, status: "running"))
        case "tool_end":
            guard let i = idx(ev["messageId"] as? String) else { return }
            if let j = messages[i].blocks.firstIndex(where: { $0.type == "tool" && $0.id == (ev["toolId"] as? String) }) {
                messages[i].blocks[j].status = ev["status"] as? String
                if let d = ev["detail"] as? String { messages[i].blocks[j].detail = d }
            }
        case "error":
            let text = ev["text"] as? String ?? "Error"
            if let i = idx(ev["messageId"] as? String) { messages[i].blocks.append(Block(type: "error", text: text)) }
            else { messages.append(UIMessage(id: "err\(Int(Date().timeIntervalSince1970 * 1000))", role: "assistant", blocks: [Block(type: "error", text: text)], createdAt: Date().timeIntervalSince1970 * 1000)) }
        case "done":
            updatedAt = Date().timeIntervalSince1970 * 1000
            if ev["cancelled"] as? Bool == true, let i = idx(ev["messageId"] as? String) {
                // Mark tools that never finished.
                for j in messages[i].blocks.indices where messages[i].blocks[j].status == "running" { messages[i].blocks[j].status = "error" }
                messages[i].blocks.append(Block(type: "notice", text: "사용자가 중지했습니다."))
            }
        default: break
        }
    }
}

/// One transcript per file. Only chat messages, not original page data, tool
/// arguments/results or OAuth tokens. All queries use both identity boundaries.
struct Owner: Equatable {
    let profile: String
    let account: String
    func owns(_ c: Conversation) -> Bool { c.profileId == profile && c.accountId == account }
}

final class ConversationStore {
    private var cache: [String: Conversation] = [:]
    private var loaded = false
    private let dir: URL
    init(dir: URL = Paths.conversations) { self.dir = dir }

    private func url(_ id: String) -> URL { dir.appendingPathComponent("\(id).json") }

    private func loadAll() {
        guard !loaded else { return }
        loaded = true
        let files = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? []
        for f in files where f.pathExtension == "json" {
            if let d = try? Data(contentsOf: f), let c = try? JSONDecoder().decode(Conversation.self, from: d),
               UUID(uuidString: c.id) != nil, f.lastPathComponent == c.id + ".json" {
                cache[c.id] = c
            }
        }
    }

    func list(_ owner: Owner) -> [Conversation] {
        loadAll()
        return cache.values.filter { owner.owns($0) && !$0.messages.isEmpty }.sorted { $0.updatedAt > $1.updatedAt }
    }

    func get(_ id: String, owner: Owner) throws -> Conversation {
        loadAll()
        guard let c = cache[id], owner.owns(c) else {
            throw AgentError("invalid_conversation", "이 계정과 Safari 프로필에서 대화를 찾을 수 없습니다.")
        }
        return c
    }

    func create(model: String, title: String, owner: Owner) -> Conversation {
        let now = Date().timeIntervalSince1970 * 1000
        return Conversation(id: UUID().uuidString.lowercased(), title: String(title.prefix(70)), provider: "chatgpt",
                            model: model, createdAt: now, updatedAt: now, messages: [],
                            profileId: owner.profile, accountId: owner.account)
    }

    func update(_ c: Conversation, persist: Bool = true) throws {
        loadAll()
        guard UUID(uuidString: c.id) != nil else { throw CocoaError(.fileWriteInvalidFileName) }
        if persist { try Paths.writePrivate(JSONEncoder().encode(c), to: url(c.id)) }
        cache[c.id] = c
    }

    func delete(_ id: String, owner: Owner) throws {
        _ = try get(id, owner: owner)
        if FileManager.default.fileExists(atPath: url(id).path) {
            try FileManager.default.removeItem(at: url(id))
        }
        cache[id] = nil
    }
}
