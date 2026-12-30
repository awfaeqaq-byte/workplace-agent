import AppKit
import AVFoundation
import CoreAudio
import Darwin
import Foundation
import Security

// No global or process-exclusion capture mode exists in this helper.
let allowed = [
    "us.zoom.xos": "Zoom", "com.tencent.meeting": "腾讯会议",
    "com.tencent.meeting.appstore": "腾讯会议", "com.tencent.wemeet": "腾讯会议",
    "com.electron.lark": "飞书 / Lark", "com.bytedance.feishu": "飞书", "com.bytedance.Lark": "飞书 / Lark"
]
enum Problem: String, Error { case changed, silent, denied, failed, cancelled, paused, expired }
func report(_ value: String) { try? FileHandle.standardError.write(contentsOf: Data((value + "\n").utf8)) }
func checked(_ status: OSStatus, _ error: Problem = .failed) throws { if status != noErr { throw error } }
let systemID = AudioObjectID(kAudioObjectSystemObject)
func address(_ selector: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal,
                               mElement: kAudioObjectPropertyElementMain)
}
func property<T>(_ id: AudioObjectID, _ key: AudioObjectPropertySelector, _ seed: T) throws -> T {
    var value = seed, addr = address(key), bytes = UInt32(MemoryLayout<T>.size)
    try withUnsafeMutablePointer(to: &value) {
        try checked(AudioObjectGetPropertyData(id, &addr, 0, nil, &bytes, $0))
    }
    guard bytes == MemoryLayout<T>.size else { throw Problem.changed }
    return value
}
func validIDs(_ ids: [AudioObjectID]) -> Bool { !ids.isEmpty && ids.allSatisfy { $0 != kAudioObjectUnknown } }

func parentPID(_ pid: pid_t) -> pid_t? {
    var info = proc_bsdinfo()
    let size = Int32(MemoryLayout<proc_bsdinfo>.size)
    guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size,
          info.pbi_pid == UInt32(pid) else { return nil }
    return pid_t(exactly: info.pbi_ppid)
}
func belongsTo(_ owner: pid_t, _ selected: pid_t, parent: (pid_t) -> pid_t? = parentPID) -> Bool {
    guard owner > 1, selected > 1 else { return false }
    var pid = owner
    for _ in 0..<16 {
        if pid == selected { return true }
        guard let next = parent(pid), next > 1, next != pid else { return false }
        pid = next
    }
    return false
}

// Restrict helpers to signed binaries inside the selected bundle, from its own team.
func signingTeam(_ pid: pid_t, bundle: String? = nil) -> String? {
    var code: SecCode?, signature: SecStaticCode?, requirement: SecRequirement?, info: CFDictionary?
    let attrs = [kSecGuestAttributePid as String: pid] as CFDictionary
    guard pid > 1, SecCodeCopyGuestWithAttributes(nil, attrs, [], &code) == errSecSuccess, let code,
          SecRequirementCreateWithString("anchor apple generic" as CFString, [], &requirement) == errSecSuccess,
          SecCodeCheckValidity(code, [], requirement) == errSecSuccess,
          SecCodeCopyStaticCode(code, [], &signature) == errSecSuccess, let signature,
          SecCodeCopySigningInformation(signature, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess,
          let data = info as? [String: Any], let team = data[kSecCodeInfoTeamIdentifier as String] as? String,
          !team.isEmpty else { return nil }
    if let bundle, (data[kSecCodeInfoIdentifier as String] as? String) != bundle { return nil }
    return team
}

struct Target: Codable, Equatable {
    let bundle: String
    let pid: pid_t
    let launch: Int64
    init?(_ app: NSRunningApplication) {
        guard let bundle = app.bundleIdentifier, allowed[bundle] != nil, !app.isTerminated,
              let began = app.launchDate, app.processIdentifier > 1 else { return nil }
        self.bundle = bundle
        self.pid = app.processIdentifier
        self.launch = Int64(began.timeIntervalSince1970 * 1000)
    }
    func app() throws -> NSRunningApplication {
        guard let live = NSRunningApplication(processIdentifier: pid), Target(live) == self else { throw Problem.changed }
        return live
    }
    func audioIDs() throws -> [AudioObjectID] {
        let running = try app()
        guard let team = signingTeam(pid, bundle: bundle),
              let root = running.bundleURL?.resolvingSymlinksInPath().path else { throw Problem.changed }
        var key = address(kAudioHardwarePropertyProcessObjectList), bytes: UInt32 = 0
        try checked(AudioObjectGetPropertyDataSize(systemID, &key, 0, nil, &bytes))
        guard bytes > 0, bytes <= 65536 else { throw Problem.silent }
        var objects = [AudioObjectID](repeating: 0, count: Int(bytes) / 4)
        try checked(objects.withUnsafeMutableBytes {
            AudioObjectGetPropertyData(systemID, &key, 0, nil, &bytes, $0.baseAddress!)
        })
        let matches = objects.filter { obj in
            guard obj != kAudioObjectUnknown,
                  let owner = try? property(obj, kAudioProcessPropertyPID, pid_t(0)), owner > 1,
                  (try? property(obj, kAudioProcessPropertyIsRunningOutput, UInt32(0))) == 1 else { return false }
            if owner == pid { return true }
            var path = [CChar](repeating: 0, count: 4096)
            let size = path.withUnsafeMutableBytes { proc_pidpath(owner, $0.baseAddress!, UInt32($0.count)) }
            guard size > 0, URL(fileURLWithPath: String(cString: path)).resolvingSymlinksInPath()
                .path.hasPrefix(root + "/Contents/") else { return false }
            // A second instance of the same app may have the same signature and path.
            return belongsTo(owner, pid) && signingTeam(owner) == team
        }.sorted()
        guard validIDs(matches) else { throw Problem.silent }
        return matches
    }
}

final class PCMConverter {
    let format: AVAudioFormat
    private let target: AVAudioFormat
    private let engine: AVAudioConverter
    init(_ input: AVAudioFormat) throws {
        guard input.sampleRate >= 8000, input.sampleRate <= 192000,
              let output = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000,
                                         channels: 1, interleaved: true),
              let resampler = AVAudioConverter(from: input, to: output) else { throw Problem.failed }
        format = input
        target = output
        engine = resampler
        engine.primeMethod = .none
    }
    func convert(_ input: AVAudioPCMBuffer?) throws -> Data {
        let capacity = input.map { AVAudioFrameCount(Double($0.frameLength) * 16000 / format.sampleRate) + 128 } ?? 4096
        guard let buffer = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else { throw Problem.failed }
        var sent = false, error: NSError?
        let result = engine.convert(to: buffer, error: &error) { _, status in
            guard let input else { status.pointee = .endOfStream; return nil }
            if sent { status.pointee = .noDataNow; return nil }
            status.pointee = .haveData
            sent = true
            return input
        }
        guard result != .error, error == nil, let ptr = buffer.int16ChannelData?[0] else { throw Problem.failed }
        return Data(bytes: ptr, count: 2 * Int(buffer.frameLength))
    }
}

// A live conference can send silent PCM for minutes. Keep counting those samples
// for speaker alignment. Only missing data can trip the stream watchdog.
struct TapActivity {
    enum State { case listening, quiet, stalled }
    private var lastBuffer: TimeInterval
    private var lastSignal: TimeInterval
    private var outputBytes = 0
    var positionMS: Int { outputBytes / 32 } // 16 kHz mono PCM16

    init(start: TimeInterval) {
        lastBuffer = start
        lastSignal = start
    }
    mutating func receive(_ pcm: Data, at now: TimeInterval) {
        guard pcm.count >= 2 else { return }
        lastBuffer = now
        outputBytes += pcm.count
        // Use the same PCM16 RMS floor as MacFrames for the panel only.
        let audible = pcm.withUnsafeBytes { bytes in
            var energy: Int64 = 0
            for i in stride(from: 0, to: bytes.count - 1, by: 2) {
                let sample = Int64(bytes.loadUnaligned(fromByteOffset: i, as: Int16.self))
                energy += sample * sample
            }
            return energy >= Int64(bytes.count / 2) * 160 * 160
        }
        if audible { lastSignal = now }
    }
    func state(at now: TimeInterval) -> State {
        if now - lastBuffer > 10 { return .stalled }
        return now - lastSignal >= 15 ? .quiet : .listening
    }
}

// Send only the selected tap to the parent pipe. Never write recordings to disk.
final class ProcessTap {
    private var tap = AudioObjectID(kAudioObjectUnknown)
    private var aggregate = AudioObjectID(kAudioObjectUnknown)
    private var io: AudioDeviceIOProcID?
    private var resampler: PCMConverter?
    private let audio = DispatchQueue(label: "nexus.meeting.audio", qos: .userInitiated)
    private let writer = DispatchQueue(label: "nexus.meeting.pipe", qos: .userInitiated)
    private let slots = DispatchSemaphore(value: 16)
    private let lock = NSLock()
    private var activity = TapActivity(start: 0)
    var positionMS: Int {
        lock.lock(); defer { lock.unlock() }
        return activity.positionMS
    }
    var state: TapActivity.State {
        lock.lock(); defer { lock.unlock() }
        return activity.state(at: ProcessInfo.processInfo.systemUptime)
    }
    func start(_ objects: [AudioObjectID], failed: @escaping () -> Void) throws {
        guard validIDs(objects) else { throw Problem.silent }
        let description = CATapDescription(monoMixdownOfProcesses: objects)
        description.isPrivate = true
        description.muteBehavior = .unmuted
        description.name = "Nexus 会议应用音频"
        try checked(AudioHardwareCreateProcessTap(description, &tap), .denied)
        guard tap != kAudioObjectUnknown else { throw Problem.denied }
        var format = try property(tap, kAudioTapPropertyFormat, AudioStreamBasicDescription())
        guard let inputFormat = AVAudioFormat(streamDescription: &format) else { throw Problem.failed }
        let converter = try PCMConverter(inputFormat)
        resampler = converter
        // A private aggregate with one process tap and no microphones or hardware inputs.
        let settings: [String: Any] = [
            kAudioAggregateDeviceNameKey: "Nexus 会议听写",
            kAudioAggregateDeviceUIDKey: UUID().uuidString,
            kAudioAggregateDeviceIsPrivateKey: true,
            kAudioAggregateDeviceIsStackedKey: false,
            kAudioAggregateDeviceTapAutoStartKey: true,
            kAudioAggregateDeviceTapListKey: [[kAudioSubTapUIDKey: description.uuid.uuidString,
                                              kAudioSubTapDriftCompensationKey: true]]
        ]
        try checked(AudioHardwareCreateAggregateDevice(settings as CFDictionary, &aggregate))
        try checked(AudioDeviceCreateIOProcIDWithBlock(&io, aggregate, audio) { [weak self] _, input, _, _, _ in
            guard let self else { return }
            guard let buffer = AVAudioPCMBuffer(pcmFormat: converter.format, bufferListNoCopy: input, deallocator: nil),
                  let data = try? converter.convert(buffer) else {
                DispatchQueue.main.async(execute: failed); return
            }
            guard !data.isEmpty else { return }
            guard slots.wait(timeout: .now()) == .success else {
                DispatchQueue.main.async(execute: failed); return
            }
            lock.lock()
            activity.receive(data, at: ProcessInfo.processInfo.systemUptime)
            lock.unlock()
            writer.async { [slots] in
                defer { slots.signal() }
                do { try FileHandle.standardOutput.write(contentsOf: data) }
                catch { DispatchQueue.main.async(execute: failed) }
            }
        })
        guard let io else { throw Problem.failed }
        lock.lock(); activity = TapActivity(start: ProcessInfo.processInfo.systemUptime); lock.unlock()
        try checked(AudioDeviceStart(aggregate, io), .denied)
    }
    func close(flush: Bool) {
        if let io {
            AudioDeviceStop(aggregate, io)
            AudioDeviceDestroyIOProcID(aggregate, io)
            self.io = nil
        }
        if aggregate != kAudioObjectUnknown { AudioHardwareDestroyAggregateDevice(aggregate); aggregate = 0 }
        if tap != kAudioObjectUnknown { AudioHardwareDestroyProcessTap(tap); tap = 0 }
        if flush {
            audio.sync {}
            writer.sync {}
            do {
                if let tail = try resampler?.convert(nil), !tail.isEmpty {
                    try FileHandle.standardOutput.write(contentsOf: tail)
                }
            } catch { report(Problem.failed.rawValue); exit(1) }
        }
        resampler = nil
    }
}

final class Listener: NSObject {
    private let target: Target
    private let speakerHints: Bool
    private var speaker: TencentSpeaker?
    private var lastPing = Date()
    private var ids = [AudioObjectID]()
    private var output: AudioObjectID = 0
    private let tap = ProcessTap()
    private var active = false
    private var pending = ""
    private var approved = false
    private var panel: NSPanel?
    private var timer: Timer?
    init(target: Target, speakerHints: Bool) {
        self.target = target
        self.speakerHints = speakerHints
    }

    func close(_ reason: Problem? = nil) -> Never {
        timer?.invalidate()
        speaker?.stop()
        FileHandle.standardInput.readabilityHandler = nil
        if let reason { report(reason.rawValue) }
        tap.close(flush: reason == nil)
        panel?.orderOut(nil)
        exit(reason == nil ? 0 : 1)
    }
    @objc func pause() { close(.paused) }
    @objc func inactive(_ notification: Notification) { close(.expired) }
    @objc func terminated(_ notification: Notification) {
        if let app = notification.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication,
           app.processIdentifier == target.pid { close(.changed) }
    }

    private func showStatus(_ label: String) {
        let window = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 330, height: 62),
                             styleMask: [.titled, .nonactivatingPanel], backing: .buffered, defer: false)
        window.title = "Nexus 正在连接 · " + label
        window.level = .floating
        window.hidesOnDeactivate = false
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        let button = NSButton(title: "暂停并停止采集", target: self, action: #selector(pause))
        button.frame = NSRect(x: 16, y: 12, width: 298, height: 36)
        window.contentView?.addSubview(button)
        window.center()
        window.orderFrontRegardless()
        panel = window
    }

    private func input(_ chunk: Data) {
        if chunk.isEmpty { close(.expired) }
        pending += String(decoding: chunk, as: UTF8.self)
        if pending.utf8.count > 4096 { close(.expired) }
        while let first = pending.firstIndex(of: "\n") {
            let command = String(pending[..<first])
            pending.removeSubrange(...first)
            if command == "finish" { close(active ? nil : .cancelled) }
            if command == "begin", approved, !active {
                approved = false
                do { try start() }
                catch let reason as Problem { close(reason) }
                catch { close(.failed) }
                continue
            }
            guard command == "alive" else { close(.expired) }
            lastPing = Date()
        }
    }

    private func verify() {
        if Date().timeIntervalSince(lastPing) > 8 { close(.expired) }
        if !active { return }
        let state = tap.state
        if state == .stalled { close(.silent) }
        if (try? target.audioIDs()) != ids ||
            (try? property(systemID,kAudioHardwarePropertyDefaultOutputDevice,AudioObjectID(0))) != output {
            close(.changed)
        }
        updatePanel(state)
    }

    private var label: String { (allowed[target.bundle] ?? "") + " · PID " + String(target.pid) }
    private func updatePanel(_ state: TapActivity.State) {
        let title = (state == .quiet ? "● Nexus 听会中 · 暂无声音 · " : "● Nexus 正在听会 · ") + label
        if panel?.title != title { panel?.title = title }
    }
    private func start() throws {
        ids = try target.audioIDs()
        output = try property(systemID, kAudioHardwarePropertyDefaultOutputDevice, AudioObjectID(0))
        guard output != kAudioObjectUnknown else { throw Problem.changed }
        showStatus(label)
        try tap.start(ids) { [weak self] in self?.close(.failed) }
        lastPing = Date()
        active = true
        updatePanel(.listening)
        report("listening")
        if speakerHints {
            speaker = TencentSpeaker(target) { [tap] in tap.positionMS }
        }
    }
    func run() throws {
        _ = try target.app()
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let center = NSWorkspace.shared.notificationCenter
        center.addObserver(self, selector: #selector(inactive(_:)), name: NSWorkspace.willSleepNotification, object: nil)
        center.addObserver(self, selector: #selector(inactive(_:)), name: NSWorkspace.sessionDidResignActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(terminated(_:)), name: NSWorkspace.didTerminateApplicationNotification, object: nil)
        FileHandle.standardInput.readabilityHandler = { [weak self] handle in
            let chunk = handle.availableData
            // A lost parent invalidates this request even while an OS sheet is open.
            if chunk.isEmpty { _exit(1) }
            DispatchQueue.main.async { self?.input(chunk) }
        }
        app.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.messageText = "允许 Nexus 听取 " + label + " 的声音吗？"
        alert.informativeText = "本组件只听所选应用及其同签名音频进程的输出，包括提示音。若在 Nexus 页面勾选了麦克风，浏览器会另外收音，会议静音不会关闭它。请先取得参会人同意。"
        if speakerHints {
            alert.informativeText += "\n本场还将通过辅助功能读取腾讯会议「正在讲话」中的昵称，作为待核对的发言人。若无权限，只转写声音。"
        }
        alert.addButton(withTitle: "取消")
        alert.addButton(withTitle: "确认本次听会")
        guard alert.runModal() == .alertSecondButtonReturn else { throw Problem.cancelled }
        // The server revalidates the room and role after the user makes a choice.
        lastPing = Date()
        approved = true
        report("approved")
        timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in self?.verify() }
        app.run()
        close(.cancelled)
    }
}

func testTapActivity(signal: Data) throws {
    var activity = TapActivity(start: 0)
    activity.receive(Data(), at: 9)
    guard activity.state(at: 11) == .stalled, activity.positionMS == 0 else { throw Problem.failed }

    activity = TapActivity(start: 0)
    let silence = Data(count: 32000)
    for second in 1...90 {
        activity.receive(silence, at: Double(second))
        guard activity.state(at: Double(second)) == (second < 15 ? .listening : .quiet) else { throw Problem.failed }
    }
    activity.receive(signal, at: 90.1)
    guard activity.state(at: 90.1) == .listening else { throw Problem.failed }
    for second in 91...180 { activity.receive(silence, at: Double(second)) }
    guard activity.state(at: 180) == .quiet, activity.positionMS == 180000 + signal.count / 32 else { throw Problem.failed }
    activity.receive(signal, at: 180.1)
    guard activity.state(at: 180.1) == .listening, activity.state(at: 191) == .stalled else { throw Problem.failed }
}

func selfTest() throws {
    guard TencentSpeaker.supports("com.tencent.meeting"), !TencentSpeaker.supports("us.zoom.xos"),
          TencentSpeaker.isField("QApplication.wemeet://page/inmeeting_revision.DialogWidget.PureAudioWidget.SpeakingMembersStatic"),
          !TencentSpeaker.isField("QApplication.wemeet://page/chat.SpeakingMembersStatic"),
          TencentSpeaker.name("正在讲话: 林岚") == "林岚", TencentSpeaker.name("正在讲话： ") == "",
          TencentSpeaker.name("正在讲话：林岚、张明") == "", TencentSpeaker.name("聊天：林岚") == nil,
          TencentSpeaker.name("正在讲话: 林岚\n张明") == "" else { throw Problem.failed }
    let graph: [pid_t: pid_t] = [102: 101, 101: 100, 100: 1, 202: 201, 201: 1]
    guard belongsTo(102, 100, parent: { graph[$0] }), !belongsTo(202, 100, parent: { graph[$0] }),
          !belongsTo(102, 1, parent: { graph[$0] }), !validIDs([]), !validIDs([0]), validIDs([1, 2]),
          let input = AVAudioFormat(standardFormatWithSampleRate: 48000, channels: 1),
          let buffer = AVAudioPCMBuffer(pcmFormat: input, frameCapacity: 4800),
          let samples = buffer.floatChannelData?[0] else { throw Problem.failed }
    buffer.frameLength = 4800
    for i in 0..<4800 { samples[i] = Float(sin(Double(i) * 0.12) / 3) }
    let converter = try PCMConverter(input)
    var data = try converter.convert(buffer)
    data.append(try converter.convert(nil))
    guard (3000...3300).contains(data.count), data.count % 2 == 0, data.contains(where: { $0 != 0 }) else {
        throw Problem.failed
    }
    try testTapActivity(signal: data)
    print("ok 16000 mono pcm16")
}

let args = CommandLine.arguments
if args.count == 2, args[1] == "--self-test" {
    // Deliberately never query running applications or Core Audio devices here.
    do { try selfTest() } catch { exit(1) }
} else if args.count == 2, args[1] == "--list" {
    let targets = NSWorkspace.shared.runningApplications.compactMap(Target.init)
        .filter { signingTeam($0.pid, bundle: $0.bundle) != nil }
    do { try FileHandle.standardOutput.write(contentsOf: JSONEncoder().encode(targets)) } catch { exit(1) }
} else if (args.count == 5 || (args.count == 6 && args[5] == "--tencent-speakers" && TencentSpeaker.supports(args[2]))),
          args[1] == "--listen", allowed[args[2]] != nil,
          let pid = pid_t(args[3]), pid > 1, let stamp = Int64(args[4]), stamp > 0,
          let app = NSRunningApplication(processIdentifier: pid), let target = Target(app),
          target.bundle == args[2], stamp == target.launch, signingTeam(pid, bundle: target.bundle) != nil {
    let listener = Listener(target: target, speakerHints: args.count == 6)
    do { try listener.run() }
    catch let reason as Problem { listener.close(reason) }
    catch { listener.close(.failed) }
} else { report("changed"); exit(1) }
