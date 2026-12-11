"""Patch expo-audio iOS native Swift files for EchoDaily v3.0:
1. Native AVAudioFile + AVAudioConverter 25-second WAV slicer with RMS VAD filtering
   (returns a Sendable JSON String for 100% Xcode 26.3 Swift 6 compatibility).
2. Native interruption / route-change / media-reset auto-resume + instant UNUserNotificationCenter
   lock-screen alert whenever iOS interrupts an active recording and cannot auto-resume.
"""
from pathlib import Path

UTILS_PATH = Path("node_modules/expo-audio/ios/AudioUtils.swift")
MODULE_PATH = Path("node_modules/expo-audio/ios/AudioModule.swift")


def patch_audio_utils() -> None:
    if not UTILS_PATH.exists():
        raise SystemExit(f"ERROR: {UTILS_PATH} not found")
    src = UTILS_PATH.read_text(encoding="utf-8").replace("\r\n", "\n")
    if "func sliceAudioToWavChunksJson(" in src:
        print("AudioUtils.swift already patched.")
        return

    anchor = "struct AudioUtils {"
    if anchor not in src:
        raise SystemExit("ERROR: Anchor not found in AudioUtils.swift")

    slicer_swift = """struct AudioUtils {
  #if os(iOS)
  static func sliceAudioToWavChunksJson(
    uriString: String,
    chunkSeconds: Double,
    vadThresholdDb: Double,
    forceKeepOne: Bool
  ) throws -> String {
    let inputUrl: URL
    if let parsed = URL(string: uriString), parsed.isFileURL {
      inputUrl = parsed
    } else {
      inputUrl = URL(fileURLWithPath: uriString)
    }

    let inputFile = try AVAudioFile(forReading: inputUrl)
    let inputFormat = inputFile.processingFormat
    let totalInputFrames = inputFile.length
    if totalInputFrames <= 0 {
      return "[]"
    }

    let targetSampleRate: Double = 16000.0
    guard let targetFormat = AVAudioFormat(
      commonFormat: .pcmFormatInt16,
      sampleRate: targetSampleRate,
      channels: 1,
      interleaved: true
    ) else {
      throw AudioRecordingException("Failed to create 16kHz PCM target format")
    }

    guard let converter = AVAudioConverter(from: inputFormat, to: targetFormat) else {
      throw AudioRecordingException("Failed to create AVAudioConverter for slicing")
    }

    let safeChunkSec = max(10.0, min(28.0, chunkSeconds))
    let framesPerChunk = AVAudioFramePosition(safeChunkSec * inputFormat.sampleRate)
    let cachesDir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
      ?? FileManager.default.temporaryDirectory
    let sliceDir = cachesDir.appendingPathComponent("EchoDailySlices", isDirectory: true)
    try FileManager.default.createDirectory(at: sliceDir, withIntermediateDirectories: true)

    var speechResults: [[String: Any]] = []
    var loudestResult: [String: Any]? = nil
    var loudestDb: Double = -200.0

    var currentFrame: AVAudioFramePosition = 0
    var chunkIndex = 0
    let batchId = UUID().uuidString.prefix(8)

    while currentFrame < totalInputFrames {
      let remaining = totalInputFrames - currentFrame
      let framesToRead = AVAudioFrameCount(min(remaining, framesPerChunk))
      if framesToRead < AVAudioFrameCount(inputFormat.sampleRate * 0.5) {
        break
      }

      inputFile.framePosition = currentFrame
      guard let inBuffer = AVAudioPCMBuffer(pcmFormat: inputFormat, frameCapacity: framesToRead) else {
        break
      }
      try inputFile.read(into: inBuffer, frameCount: framesToRead)
      if inBuffer.frameLength == 0 {
        break
      }

      let outCapacity = AVAudioFrameCount(
        Double(inBuffer.frameLength) * targetSampleRate / inputFormat.sampleRate
      ) + 1024
      guard let outBuffer = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: outCapacity) else {
        break
      }

      converter.reset()
      var inputProvided = false
      var convError: NSError?
      let status = converter.convert(to: outBuffer, error: &convError) { _, outStatus in
        if inputProvided {
          outStatus.pointee = .endOfStream
          return nil
        }
        inputProvided = true
        outStatus.pointee = .haveData
        return inBuffer
      }

      if status == .error || convError != nil || outBuffer.frameLength == 0 {
        currentFrame += AVAudioFramePosition(framesToRead)
        chunkIndex += 1
        continue
      }

      // Compute RMS dBFS on converted Int16 mono samples
      var rmsDb: Double = -100.0
      if let chData = outBuffer.int16ChannelData {
        let ptr = chData[0]
        let sampleCount = Int(outBuffer.frameLength)
        var sumSq: Double = 0.0
        var sampled = 0
        var i = 0
        while i < sampleCount {
          let norm = Double(ptr[i]) / 32768.0
          sumSq += norm * norm
          sampled += 1
          i += 4
        }
        if sampled > 0 {
          let rms = sqrt(sumSq / Double(sampled))
          if rms > 1e-5 {
            rmsDb = max(-100.0, min(0.0, 20.0 * log10(rms)))
          }
        }
      }

      let offsetSec = Double(currentFrame) / inputFormat.sampleRate
      let durationSec = Double(outBuffer.frameLength) / targetSampleRate
      let isSpeech = rmsDb >= vadThresholdDb

      if isSpeech || (forceKeepOne && loudestResult == nil) || (forceKeepOne && rmsDb > loudestDb) {
        let outUrl = sliceDir.appendingPathComponent("slice-\\(batchId)-\\(chunkIndex).wav")
        let wavSettings: [String: Any] = [
          AVFormatIDKey: kAudioFormatLinearPCM,
          AVSampleRateKey: targetSampleRate,
          AVNumberOfChannelsKey: 1,
          AVLinearPCMBitDepthKey: 16,
          AVLinearPCMIsFloatKey: false,
          AVLinearPCMIsBigEndianKey: false,
          AVLinearPCMIsNonInterleaved: false
        ]
        let outFile = try AVAudioFile(
          forWriting: outUrl,
          settings: wavSettings,
          commonFormat: .pcmFormatInt16,
          interleaved: true
        )
        try outFile.write(from: outBuffer)

        let entry: [String: Any] = [
          "uri": outUrl.absoluteString,
          "offsetSec": offsetSec,
          "durationSec": durationSec,
          "rmsDb": round(rmsDb)
        ]
        if isSpeech {
          speechResults.append(entry)
        }
        if rmsDb > loudestDb {
          if let prev = loudestResult,
             let prevUri = prev["uri"] as? String,
             !speechResults.contains(where: { ($0["uri"] as? String) == prevUri }),
             let prevUrl = URL(string: prevUri) {
            try? FileManager.default.removeItem(at: prevUrl)
          }
          loudestDb = rmsDb
          loudestResult = entry
        } else if !isSpeech {
          try? FileManager.default.removeItem(at: outUrl)
        }
      }

      currentFrame += AVAudioFramePosition(framesToRead)
      chunkIndex += 1
    }

    var finalList: [[String: Any]] = []
    if !speechResults.isEmpty {
      if let loud = loudestResult,
         let loudUri = loud["uri"] as? String,
         !speechResults.contains(where: { ($0["uri"] as? String) == loudUri }),
         let loudUrl = URL(string: loudUri) {
        try? FileManager.default.removeItem(at: loudUrl)
      }
      finalList = speechResults
    } else if forceKeepOne, let loud = loudestResult {
      finalList = [loud]
    }

    let jsonData = try JSONSerialization.data(withJSONObject: finalList, options: [])
    return String(data: jsonData, encoding: .utf8) ?? "[]"
  }
  #endif
"""

    patched = src.replace(anchor, slicer_swift, 1)
    UTILS_PATH.write_text(patched, encoding="utf-8")
    print("Patched AudioUtils.swift with native 25s WAV slicer (Sendable JSON).")


def patch_audio_module() -> None:
    if not MODULE_PATH.exists():
        raise SystemExit(f"ERROR: {MODULE_PATH} not found")
    src = MODULE_PATH.read_text(encoding="utf-8").replace("\r\n", "\n")
    if "sliceAudioToWavChunksAsync" in src:
        print("AudioModule.swift already patched.")
        return

    # 1) Add UserNotifications import
    old_imports = "import ExpoModulesCore\nimport os"
    new_imports = """import ExpoModulesCore
import os
#if os(iOS)
import UserNotifications
#endif"""
    if old_imports not in src:
        raise SystemExit("ERROR: Imports anchor not found in AudioModule.swift")
    src = src.replace(old_imports, new_imports, 1)

    # 2) Add hadRecorderInterrupted state tracker
    old_prop = "  private var allowsBackgroundRecording = false"
    new_prop = """  private var allowsBackgroundRecording = false
  private var hadRecorderInterrupted = false"""
    if old_prop not in src:
        raise SystemExit("ERROR: allowsBackgroundRecording anchor not found in AudioModule.swift")
    src = src.replace(old_prop, new_prop, 1)

    # 3) Expose sliceAudioToWavChunksAsync returning Sendable String (JSON)
    old_fn_anchor = """    AsyncFunction("setIsAudioActiveAsync") { (isActive: Bool) in
      try setIsAudioActive(isActive)
    }"""
    new_fn_anchor = """    AsyncFunction("setIsAudioActiveAsync") { (isActive: Bool) in
      try setIsAudioActive(isActive)
    }

    #if os(iOS)
    AsyncFunction("sliceAudioToWavChunksAsync") { (uriString: String, chunkSeconds: Double, vadThresholdDb: Double, forceKeepOne: Bool) -> String in
      return try AudioUtils.sliceAudioToWavChunksJson(
        uriString: uriString,
        chunkSeconds: chunkSeconds,
        vadThresholdDb: vadThresholdDb,
        forceKeepOne: forceKeepOne
      )
    }
    #endif"""
    if old_fn_anchor not in src:
        raise SystemExit("ERROR: setIsAudioActiveAsync anchor not found in AudioModule.swift")
    src = src.replace(old_fn_anchor, new_fn_anchor, 1)

    # 4) Upgrade interruption + route-change + media-reset handling with auto-resume & lock-screen alert
    old_interruption = """  private func handleInterruptionBegan() {
    interruptedPlayers.removeAll()
    playerVolumes.removeAll()

    registry.allPlayables.forEach { playable in
      if playable.isPlaying {
        interruptedPlayers.insert(playable.id)
        switch interruptionMode {
        case .duckOthers:
          playerVolumes[playable.id] = playable.volume
          playable.volume *= 0.5
        case .doNotMix, .doNotMixPersistent, .mixWithOthers:
          playable.pause()
        }
      }
    }

#if os(iOS)
    registry.allRecorders.values.forEach { recorder in
      recorder.pauseForSystem()
    }
#endif

    recordSessionActive(false)
  }

  private func handleInterruptionEnded(with options: AVAudioSession.InterruptionOptions) {
    sessionQueue.async { [weak self] in
      guard let self, self.audioEnabled.withLock({ $0 }), self.applySessionActive(true) else {
        return
      }
      if options.contains(.shouldResume) {
        self.resumeInterruptedPlayers()
      }
    }
  }

  @objc private func handleAudioSessionRouteChange(_ notification: Notification) {
    guard let userInfo = notification.userInfo,
      let reasonRaw = userInfo[AVAudioSessionRouteChangeReasonKey] as? UInt,
      let reason = AVAudioSession.RouteChangeReason(rawValue: reasonRaw) else {
      return
    }

    switch reason {
    case .oldDeviceUnavailable:
      pauseAllPlayers()
    default:
      break
    }
  }"""

    new_interruption = """#if os(iOS)
  private func scheduleRecordingInterruptedNotification(title: String, body: String, delaySeconds: Double) {
    let center = UNUserNotificationCenter.current()
    let notifId = "echodaily-recording-interrupted"
    center.removePendingNotificationRequests(withIdentifiers: [notifId])
    let content = UNMutableNotificationContent()
    content.title = title
    content.body = body
    content.sound = .default
    let trigger: UNNotificationTrigger? = delaySeconds > 0.1
      ? UNTimeIntervalNotificationTrigger(timeInterval: delaySeconds, repeats: false)
      : nil
    let req = UNNotificationRequest(identifier: notifId, content: content, trigger: trigger)
    center.add(req, withCompletionHandler: nil)
  }

  private func cancelRecordingInterruptedNotification() {
    let center = UNUserNotificationCenter.current()
    let notifId = "echodaily-recording-interrupted"
    center.removePendingNotificationRequests(withIdentifiers: [notifId])
    center.removeDeliveredNotifications(withIdentifiers: [notifId])
  }
#endif

  private func handleInterruptionBegan() {
    interruptedPlayers.removeAll()
    playerVolumes.removeAll()

    registry.allPlayables.forEach { playable in
      if playable.isPlaying {
        interruptedPlayers.insert(playable.id)
        switch interruptionMode {
        case .duckOthers:
          playerVolumes[playable.id] = playable.volume
          playable.volume *= 0.5
        case .doNotMix, .doNotMixPersistent, .mixWithOthers:
          playable.pause()
        }
      }
    }

#if os(iOS)
    var hadActiveRecorder = false
    registry.allRecorders.values.forEach { recorder in
      if recorder.isRecording {
        hadActiveRecorder = true
      }
      recorder.pauseForSystem()
    }
    hadRecorderInterrupted = hadActiveRecorder
    if hadActiveRecorder {
      // Schedule an interruption alert in 3s; if iOS auto-resumes quickly, handleInterruptionEnded cancels it.
      scheduleRecordingInterruptedNotification(
        title: "EchoDaily · 录音已被系统中断",
        body: "来电或其他 App 占用了麦克风。若未自动恢复，点此回到 App 自动保存并续录。",
        delaySeconds: 3.0
      )
    }
#endif

    recordSessionActive(false)
  }

  private func handleInterruptionEnded(with options: AVAudioSession.InterruptionOptions) {
    sessionQueue.async { [weak self] in
      guard let self, self.audioEnabled.withLock({ $0 }) else {
        return
      }
      let wasRecorderInterrupted = self.hadRecorderInterrupted
      self.hadRecorderInterrupted = false

      let reactivated = self.applySessionActive(true)
      if reactivated {
        // Attempt recorder resume even if iOS omitted .shouldResume after brief interruptions
        self.resumeInterruptedPlayers()
      }
#if os(iOS)
      if wasRecorderInterrupted {
        let anyRecorderRunning = self.registry.allRecorders.values.contains { $0.isRecording }
        if anyRecorderRunning {
          self.cancelRecordingInterruptedNotification()
        } else {
          self.scheduleRecordingInterruptedNotification(
            title: "EchoDaily · 录音中断未能自动恢复",
            body: "点此打开 EchoDaily，将自动保存刚才的录音并立即继续录制。",
            delaySeconds: 0.2
          )
        }
      }
#endif
    }
  }

  @objc private func handleAudioSessionRouteChange(_ notification: Notification) {
    guard let userInfo = notification.userInfo,
      let reasonRaw = userInfo[AVAudioSessionRouteChangeReasonKey] as? UInt,
      let reason = AVAudioSession.RouteChangeReason(rawValue: reasonRaw) else {
      return
    }

    switch reason {
    case .oldDeviceUnavailable, .newDeviceAvailable:
      if reason == .oldDeviceUnavailable {
        pauseAllPlayers()
      }
#if os(iOS)
      sessionQueue.async { [weak self] in
        guard let self, self.allowsBackgroundRecording else { return }
        _ = self.applySessionActive(true)
        self.registry.allRecorders.values.forEach { recorder in
          try? recorder.resumeAfterSystemPause()
        }
      }
#endif
    default:
      break
    }
  }"""

    if old_interruption not in src:
        raise SystemExit("ERROR: Interruption handler anchor not found in AudioModule.swift")
    src = src.replace(old_interruption, new_interruption, 1)

    # 5) Notify user if mediaServicesWereReset kills a running recording
    old_reset = """  @objc private func handleMediaServicesReset(_ notification: Notification) {
    reconfigureAudioSession()

    registry.allRecorders.values.forEach { recorder in
      recorder.handleMediaServicesReset()
    }"""
    new_reset = """  @objc private func handleMediaServicesReset(_ notification: Notification) {
    let hadActiveRecorder = registry.allRecorders.values.contains { $0.isRecording }
    reconfigureAudioSession()

    registry.allRecorders.values.forEach { recorder in
      recorder.handleMediaServicesReset()
    }
    if hadActiveRecorder {
      scheduleRecordingInterruptedNotification(
        title: "EchoDaily · 系统音频服务已重置",
        body: "录音因系统重置而停止，点此打开 EchoDaily 一键续录。",
        delaySeconds: 0.2
      )
    }"""
    if old_reset not in src:
        raise SystemExit("ERROR: handleMediaServicesReset anchor not found in AudioModule.swift")
    src = src.replace(old_reset, new_reset, 1)

    MODULE_PATH.write_text(src, encoding="utf-8")
    print("Patched AudioModule.swift with native interruption auto-resume, notification alert, and WAV slicer.")


if __name__ == "__main__":
    patch_audio_utils()
    patch_audio_module()
