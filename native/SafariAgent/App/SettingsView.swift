import SwiftUI
import SafariServices

struct SettingsView: View {
    @ObservedObject var hub: Hub
    @State private var enabled: Bool?
    @State private var safariError: String?
    private let accent = Color(nsColor: .systemTeal)

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack(spacing: 14) {
                Image(nsImage: NSApplication.shared.applicationIconImage)
                    .resizable().frame(width: 58, height: 58)
                VStack(alignment: .leading, spacing: 4) {
                    Text(Bridge.appName).font(.system(size: 26, weight: .semibold))
                    Text("Safari에서 선택한 내용으로 ChatGPT에 질문하세요.")
                        .foregroundStyle(.secondary)
                }
            }
            VStack(alignment: .leading, spacing: 0) {
                row(icon: "safari", title: "Safari 확장",
                    detail: safariError ?? (enabled == true ? "확장이 켜져 있습니다." : "Safari 확장 설정에서 \(Bridge.appName)를 켜 주세요.")) {
                    Button("Safari 설정 열기") {
                        SFSafariApplication.showPreferencesForExtension(withIdentifier: Bridge.bundleID + ".Extension") { error in
                            if error != nil { DispatchQueue.main.async { safariError = "Safari 설정의 확장 프로그램에서 \(Bridge.appName)를 찾아주세요." } }
                        }
                    }
                }
                Divider().padding(.leading, 52)
                row(icon: "person.crop.circle", title: hub.active?.label ?? "ChatGPT 계정", detail: hub.detail) {
                    if hub.signingIn {
                        Button("로그인 취소") { hub.cancelSignIn() }
                    } else if hub.state == "checking" {
                        ProgressView().controlSize(.small)
                    } else if hub.accounts.isEmpty {
                        Button("Continue with ChatGPT") { hub.signIn() }
                            .buttonStyle(.borderedProminent)
                    } else {
                        Menu(hub.active == nil ? "계정 선택" : "계정 관리") {
                            ForEach(hub.accounts) { account in
                                Button(account.label) { hub.signIn(account) }
                            }
                            Button("다른 계정이나 워크스페이스 추가") { hub.signIn() }
                            if hub.active != nil {
                                Divider()
                                Button("로그아웃") { hub.signOut() }
                            }
                        }.fixedSize()
                    }
                }
            }
            .background(.background, in: RoundedRectangle(cornerRadius: 14))
            .overlay(RoundedRectangle(cornerRadius: 14).stroke(.quaternary))
            if let issue = hub.bridgeError ?? hub.notice {
                Label(issue, systemImage: "exclamationmark.circle").foregroundStyle(.orange)
                    .fixedSize(horizontal: false, vertical: true)
            }
            VStack(alignment: .leading, spacing: 9) {
                Text("시작하기").font(.headline)
                tip("sidebar.right", "웹페이지에서 ⌥G 또는 도구 막대 버튼으로 대화를 여닫으세요.")
                tip("text.cursor", "글을 선택한 뒤 우클릭하거나 @로 비교할 탭을 추가하세요.")
                tip("checkmark.shield", "전송할 자료를 확인하세요. 링크 열기와 초안 입력은 매번 승인이 필요합니다.")
            }
            Divider()
            Text("전송한 질문과 첨부 자료는 OpenAI에서 처리하며 ChatGPT 플랜 한도가 적용됩니다. 대화는 계정과 Safari 프로필별로 이 Mac에 저장됩니다. 기록은 확장에서 삭제할 수 있습니다.")
                .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            HStack {
                Link("ChatGPT 사용량 관리", destination: URL(string: "https://chatgpt.com/settings/usage")!)
                Spacer()
                Button("연결 새로고침") { hub.refresh(); checkSafari() }
                Button("완료") { NSApp.keyWindow?.close() }.keyboardShortcut(.defaultAction)
            }
        }
        .frame(width: 496, alignment: .leading)
        .padding(.horizontal, 26).padding(.vertical, 28)
        .background(Color(nsColor: .windowBackgroundColor))
        .onAppear { checkSafari() }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in checkSafari() }
    }

    private func tip(_ icon: String, _ text: String) -> some View {
        HStack(spacing: 10) {
            Image(systemName: icon).frame(width: 19).foregroundStyle(.secondary)
            Text(text).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func row<Content: View>(icon: String, title: String, detail: String, @ViewBuilder control: () -> Content) -> some View {
        HStack(spacing: 12) {
            Image(systemName: icon).font(.title2).foregroundStyle(accent).frame(width: 24)
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.headline).lineLimit(1).truncationMode(.middle)
                Text(detail).font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            Spacer()
            control().fixedSize()
        }
        .padding(.horizontal, 16).padding(.vertical, 15)
    }

    private func checkSafari() {
        SFSafariExtensionManager.getStateOfSafariExtension(withIdentifier: Bridge.bundleID + ".Extension") { state, error in
            DispatchQueue.main.async {
                enabled = state?.isEnabled
                safariError = error == nil ? nil : "Safari에서 \(Bridge.appName)의 설치 및 서명 상태를 확인해 주세요."
            }
        }
    }
}
