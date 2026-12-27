import AppKit
import ApplicationServices

// Reads one label in the selected process. No global AX root, screen capture
// or permission prompt. An inaccessible label never blocks the audio thread.
final class TencentSpeaker {
    static func supports(_ bundle: String) -> Bool {
        ["com.tencent.meeting", "com.tencent.meeting.appstore", "com.tencent.wemeet"].contains(bundle)
    }
    static func isField(_ id: String) -> Bool {
        id.contains("wemeet://page/inmeeting_revision.") && id.hasSuffix(".SpeakingMembersStatic")
    }
    static func name(_ value: String) -> String? {
        guard let prefix = value.range(of: #"^正在讲话[ \t]*[:：]"#, options: .regularExpression) else { return nil }
        let text = String(value[prefix.upperBound...]).trimmingCharacters(in: .whitespaces)
        guard text.utf8.count <= 80, text.range(of: #"[^\p{L}\p{N} ._·-]"#, options: .regularExpression) == nil
            else { return "" }
        return text
    }

    private let target: Target
    private let clock: () -> Int
    private let timer = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "nexus.meeting.speaker"))
    private var cached: (window: AXUIElement, field: AXUIElement)?
    private var retryAfter = TimeInterval(0)

    init(_ target: Target, clock: @escaping () -> Int) {
        self.target = target
        self.clock = clock
        timer.schedule(deadline: .now(), repeating: .milliseconds(250), leeway: .milliseconds(15))
        timer.setEventHandler { [weak self] in self?.poll() }
        timer.resume()
    }
    func stop() { timer.cancel() }

    private func attribute(_ node: AXUIElement, _ key: String) -> CFTypeRef? {
        var value: CFTypeRef?
        guard !timer.isCancelled, AXUIElementCopyAttributeValue(node, key as CFString, &value) == .success else { return nil }
        return value
    }
    private func children(_ node: AXUIElement, _ key: String, _ limit: Int) -> [AXUIElement] {
        var values: CFArray?
        guard !timer.isCancelled,
              AXUIElementCopyAttributeValues(node, key as CFString, 0, limit, &values) == .success else { return [] }
        return values as? [AXUIElement] ?? []
    }
    private func isField(_ node: AXUIElement) -> Bool {
        var pid: pid_t = 0
        guard AXUIElementGetPid(node, &pid) == .success, pid == target.pid,
              let id = attribute(node, kAXIdentifierAttribute) as? String else { return false }
        return Self.isField(id)
    }
    private func findField() -> (window: AXUIElement, field: AXUIElement)? {
        let app = AXUIElementCreateApplication(target.pid)
        AXUIElementSetMessagingTimeout(app, 0.12)
        let windows = children(app, kAXWindowsAttribute, 16)
        var queue = windows.filter { attribute($0, kAXMinimizedAttribute) as? Bool != true }.map { ($0, $0) }
        var index = 0
        while index < queue.count && !timer.isCancelled {
            let (window, node) = queue[index]
            index += 1
            if isField(node) { return (window, node) }
            if queue.count < 256 {
                queue += children(node, kAXChildrenAttribute, min(32, 256 - queue.count)).map { (window, $0) }
            }
        }
        return nil
    }
    private func currentName() -> String? {
        let now = ProcessInfo.processInfo.systemUptime
        if cached == nil && now >= retryAfter {
            retryAfter = now + 2
            cached = findField()
        }
        guard let (window, field) = cached else { return nil }
        if attribute(window, kAXMinimizedAttribute) as? Bool != true && isField(field) {
            for key in [kAXValueAttribute, kAXTitleAttribute, kAXDescriptionAttribute] {
                if let value = attribute(field, key) as? String, let name = Self.name(value) { return name }
            }
        }
        cached = nil
        return nil
    }
    private func poll() {
        guard !timer.isCancelled, (try? target.app()) != nil else { return }
        guard AXIsProcessTrusted() else { cached = nil; report("speaker-unavailable"); return }
        guard let name = currentName() else { report("speaker-hidden"); return }
        if !timer.isCancelled {
            // ASCII framing prevents a display name from injecting control messages.
            report("speaker:\(clock()):" + Data(name.utf8).base64EncodedString())
        }
    }
}
