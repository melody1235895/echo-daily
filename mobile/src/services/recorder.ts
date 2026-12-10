import { AppState, type AppStateStatus, Platform } from "react-native";
import {
  AudioModule,
  AudioQuality,
  IOSOutputFormat,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  type AudioRecorder,
  type RecordingOptions,
} from "expo-audio";
import { File } from "expo-file-system";
import { AppSettings, ConversationSegment, DailyReport } from "../types";
import { checkHealth, generateDailyReport, uploadAudioChunk } from "./api";

/**
 * 16kHz Mono AAC @ 24kbps (~10.8 MB/hour), ideal for all-day voice capture.
 */
export const VOICE_RECORDING_OPTIONS: RecordingOptions = {
  extension: ".m4a",
  sampleRate: 16000,
  numberOfChannels: 1,
  bitRate: 24000,
  isMeteringEnabled: true,
  android: {
    outputFormat: "mpeg4",
    audioEncoder: "aac",
  },
  ios: {
    extension: ".m4a",
    outputFormat: IOSOutputFormat.MPEG4AAC,
    audioQuality: AudioQuality.MEDIUM,
    sampleRate: 16000,
    linearPCMBitDepth: 16,
    linearPCMIsBigEndian: false,
    linearPCMIsFloat: false,
  },
  web: {
    mimeType: "audio/webm",
    bitsPerSecond: 24000,
  },
};

/**
 * expo-audio's native AudioModule.AudioRecorder constructor expects flattened
 * platform-specific options (same transform as internal createRecordingOptions).
 */
export function buildPlatformRecordingOptions(
  options: RecordingOptions = VOICE_RECORDING_OPTIONS
): Partial<RecordingOptions> {
  const common = {
    extension: options.extension,
    sampleRate: options.sampleRate,
    numberOfChannels: options.numberOfChannels,
    bitRate: options.bitRate,
    isMeteringEnabled: options.isMeteringEnabled ?? true,
  };
  if (Platform.OS === "ios") {
    return { ...common, ...options.ios } as unknown as Partial<RecordingOptions>;
  }
  if (Platform.OS === "android") {
    return {
      ...common,
      ...options.android,
    } as unknown as Partial<RecordingOptions>;
  }
  return { ...common, ...options.web } as unknown as Partial<RecordingOptions>;
}

export function safeDeleteLocalAudio(uri: string | null | undefined) {
  if (!uri) return;
  try {
    const f = new File(uri);
    if (f.exists) {
      f.delete();
    }
  } catch {
    // ignore cleanup errors
  }
}

export interface RecorderState {
  isRecording: boolean;
  isPrivacyPaused: boolean;
  meteringDb: number;
  isVoiceActive: boolean;
  chunkElapsedSec: number;
  uploadedCount: number;
  skippedSilentCount: number;
  lastStatusText: string;
  nextAutoReviewAt: string | null;
}

type StateListener = (state: RecorderState) => void;
type SegmentListener = (seg: ConversationSegment) => void;
type ReviewListener = (report: DailyReport) => void;

interface PendingUpload {
  uri: string;
  startedIso: string;
  endedIso: string;
  durationSec: number;
}

export class AllDayRecorderEngine {
  private recorder: AudioRecorder | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private autoReviewTimer: ReturnType<typeof setInterval> | null = null;
  private keepAliveTimer: ReturnType<typeof setInterval> | null = null;
  private appStateSub: { remove: () => void } | null = null;

  private settings: AppSettings;
  private state: RecorderState = {
    isRecording: false,
    isPrivacyPaused: false,
    meteringDb: -160,
    isVoiceActive: false,
    chunkElapsedSec: 0,
    uploadedCount: 0,
    skippedSilentCount: 0,
    lastStatusText: "待机中",
    nextAutoReviewAt: null,
  };

  private onStateChange: StateListener;
  private onSegmentUploaded: SegmentListener;
  private onAutoReviewCompleted?: ReviewListener;

  private chunkStartedAt: Date = new Date();
  private speechFramesInChunk = 0;
  private consecutiveSilenceMs = 0;
  private stalledPolls = 0;
  private isRotating = false;
  private isTransitioning = false;

  // Decoupled background upload queue so network latency NEVER blocks iOS audio capture
  private uploadQueue: PendingUpload[] = [];
  private isUploadingQueue = false;

  constructor(
    settings: AppSettings,
    onStateChange: StateListener,
    onSegmentUploaded: SegmentListener,
    onAutoReviewCompleted?: ReviewListener
  ) {
    this.settings = settings;
    this.onStateChange = onStateChange;
    this.onSegmentUploaded = onSegmentUploaded;
    this.onAutoReviewCompleted = onAutoReviewCompleted;
  }

  updateSettings(settings: AppSettings) {
    const prevHours = this.settings.autoReviewIntervalHours;
    this.settings = settings;
    if (this.state.isRecording && prevHours !== settings.autoReviewIntervalHours) {
      this.scheduleAutoReview();
    }
  }

  getState(): RecorderState {
    return { ...this.state };
  }

  private emit(patch: Partial<RecorderState>) {
    this.state = { ...this.state, ...patch };
    this.onStateChange({ ...this.state });
  }

  private async configureAudioSession() {
    const perm = await requestRecordingPermissionsAsync();
    if (!perm.granted) {
      throw new Error(
        "未获得麦克风权限，请在 iPhone 设置中开启 EchoDaily 麦克风权限。"
      );
    }
    await setAudioModeAsync({
      allowsRecording: true,
      allowsBackgroundRecording: true,
      playsInSilentMode: true,
      shouldPlayInBackground: true,
      // mixWithOthers prevents WeChat/notifications/other audio from killing our session
      interruptionMode: "mixWithOthers",
    });
  }

  private warmUpBackend() {
    // Only needed in cloud mode to wake up Render free-tier container
    if (this.settings.storageMode === "cloud") {
      checkHealth(this.settings).catch(() => {});
    }
  }

  private startKeepAlive() {
    this.clearKeepAlive();
    if (this.settings.storageMode !== "cloud") return;
    this.warmUpBackend();
    // Ping every 10 min while recording so Render free tier never sleeps mid-day
    this.keepAliveTimer = setInterval(() => {
      if (this.state.isRecording && this.settings.storageMode === "cloud") {
        this.warmUpBackend();
      }
    }, 10 * 60 * 1000);
  }

  private clearKeepAlive() {
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
  }

  private attachAppStateListener() {
    this.detachAppStateListener();
    this.appStateSub = AppState.addEventListener(
      "change",
      (nextState: AppStateStatus) => {
        if (
          nextState === "active" &&
          this.state.isRecording &&
          !this.state.isPrivacyPaused &&
          !this.isRotating &&
          !this.isTransitioning
        ) {
          // Verify recorder is still alive when returning to foreground
          try {
            const st = this.recorder?.getStatus();
            if (!st || !st.isRecording) {
              this.recoverInterruptedRecorder();
            }
          } catch {
            this.recoverInterruptedRecorder();
          }
        }
      }
    );
  }

  private detachAppStateListener() {
    if (this.appStateSub) {
      this.appStateSub.remove();
      this.appStateSub = null;
    }
  }

  async start(): Promise<void> {
    if (this.state.isRecording || this.isTransitioning) return;
    if (this.settings.storageMode !== "cloud") {
      if (!this.settings.siliconflowApiKey.trim() || !this.settings.deepseekApiKey.trim()) {
        throw new Error(
          "请先点击右上角「设置」填写 SiliconFlow（语音转写）和 DeepSeek（大模型分析）两个 API Key，无需 VPN 即可开始全天候录音。"
        );
      }
    }
    this.isTransitioning = true;
    try {
      await this.configureAudioSession();
      this.emit({
        isRecording: true,
        isPrivacyPaused: false,
        lastStatusText: `全天候录音已开启 · 每 ${this.settings.autoReviewIntervalHours} 小时自动云端复盘`,
      });
      this.startKeepAlive();
      this.attachAppStateListener();
      this.scheduleAutoReview();
      await this.startNewChunk();
    } catch (err) {
      this.clearPollTimer();
      this.clearAutoReviewTimer();
      this.clearKeepAlive();
      this.detachAppStateListener();
      this.emit({
        isRecording: false,
        isPrivacyPaused: false,
        nextAutoReviewAt: null,
        lastStatusText: `启动录音失败: ${(err as Error).message}`,
      });
      throw err;
    } finally {
      this.isTransitioning = false;
    }
  }

  async stop(): Promise<void> {
    if (!this.state.isRecording || this.isTransitioning) return;
    this.isTransitioning = true;
    try {
      this.clearPollTimer();
      this.clearAutoReviewTimer();
      this.clearKeepAlive();
      this.detachAppStateListener();
      this.emit({
        isRecording: false,
        isPrivacyPaused: false,
        isVoiceActive: false,
        meteringDb: -160,
        chunkElapsedSec: 0,
        nextAutoReviewAt: null,
        lastStatusText: "正在保存并上传这段对话给 Agent 分析...",
      });
      // Manual stop -> forceUpload=true so user's spoken test clip is NEVER discarded by VAD
      const job = await this.stopAndExtractCurrentChunk(true, true);
      if (job) {
        this.enqueueUpload(job);
      }
    } finally {
      this.isTransitioning = false;
    }
  }

  async togglePrivacyPause(): Promise<void> {
    if (!this.state.isRecording || this.isTransitioning) return;
    this.isTransitioning = true;
    try {
      if (this.state.isPrivacyPaused) {
        await this.configureAudioSession();
        this.emit({
          isPrivacyPaused: false,
          lastStatusText: "已恢复全天候录音",
        });
        await this.startNewChunk();
      } else {
        this.clearPollTimer();
        this.emit({
          isPrivacyPaused: true,
          isVoiceActive: false,
          meteringDb: -160,
          chunkElapsedSec: 0,
          lastStatusText: "隐私暂停中（不采集任何声音）",
        });
        await this.stopAndExtractCurrentChunk(false, false);
      }
    } finally {
      this.isTransitioning = false;
    }
  }

  private clearPollTimer() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private clearAutoReviewTimer() {
    if (this.autoReviewTimer) {
      clearInterval(this.autoReviewTimer);
      this.autoReviewTimer = null;
    }
  }

  private formatNextReviewTime(intervalMs: number): string {
    const next = new Date(Date.now() + intervalMs);
    return next.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  private scheduleAutoReview() {
    this.clearAutoReviewTimer();
    const hours = Math.max(0.25, this.settings.autoReviewIntervalHours || 3);
    const intervalMs = Math.round(hours * 60 * 60 * 1000);
    this.emit({ nextAutoReviewAt: this.formatNextReviewTime(intervalMs) });

    this.autoReviewTimer = setInterval(async () => {
      if (!this.state.isRecording) return;
      this.emit({
        lastStatusText: `到达 ${hours} 小时周期，自动上传并生成云端复盘（持续录音不中断）...`,
        nextAutoReviewAt: this.formatNextReviewTime(intervalMs),
      });
      try {
        if (!this.state.isPrivacyPaused && !this.isRotating) {
          await this.rotateChunk();
        }
        const report = await generateDailyReport(this.settings);
        this.emit({
          lastStatusText: `已自动完成定时云端复盘（${new Date().toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
          })}）`,
        });
        this.onAutoReviewCompleted?.(report);
      } catch {
        // If no segments yet or temporary network hiccup, stay recording quietly
      }
    }, intervalMs);
  }

  private async startNewChunk(): Promise<void> {
    if (!this.state.isRecording || this.state.isPrivacyPaused) return;
    this.clearPollTimer();
    this.chunkStartedAt = new Date();
    this.speechFramesInChunk = 0;
    this.consecutiveSilenceMs = 0;
    this.stalledPolls = 0;

    const platformOpts = buildPlatformRecordingOptions(VOICE_RECORDING_OPTIONS);
    const rec = new AudioModule.AudioRecorder(platformOpts);
    await rec.prepareToRecordAsync(platformOpts);
    rec.record();
    this.recorder = rec;
    this.attachPollTimer();
  }

  private attachPollTimer() {
    this.clearPollTimer();
    this.pollTimer = setInterval(() => {
      if (
        !this.recorder ||
        !this.state.isRecording ||
        this.state.isPrivacyPaused ||
        this.isRotating
      ) {
        return;
      }
      let status;
      try {
        status = this.recorder.getStatus();
      } catch {
        this.stalledPolls += 1;
        if (this.stalledPolls >= 4) {
          this.recoverInterruptedRecorder();
        }
        return;
      }

      if (!status.isRecording) {
        // iOS may pause AVAudioRecorder after a phone call / WeChat voice / Bluetooth switch
        this.stalledPolls += 1;
        if (this.stalledPolls >= 4) {
          this.recoverInterruptedRecorder();
        }
        return;
      }

      this.stalledPolls = 0;
      const db = typeof status.metering === "number" ? status.metering : -160;
      const elapsedSec = Math.floor((status.durationMillis || 0) / 1000);
      const voiceActive = db >= this.settings.vadThresholdDb;

      if (voiceActive) {
        this.speechFramesInChunk += 1;
        this.consecutiveSilenceMs = 0;
      } else {
        this.consecutiveSilenceMs += 500;
      }

      this.emit({
        meteringDb: Math.round(db),
        isVoiceActive: voiceActive,
        chunkElapsedSec: elapsedSec,
      });

      const maxChunkSec = Math.max(
        15,
        Math.min(28, this.settings.chunkDurationSec || 25)
      );
      const hitMaxDuration = elapsedSec >= maxChunkSec;
      const hitNaturalPause =
        this.speechFramesInChunk >= 3 &&
        elapsedSec >= 10 &&
        this.consecutiveSilenceMs >= 8000;

      if ((hitMaxDuration || hitNaturalPause) && !this.isRotating) {
        this.rotateChunk();
      }
    }, 500);
  }

  /**
   * Auto-recover if iOS interrupted AVAudioSession (phone call, WeChat voice, etc.)
   */
  private async recoverInterruptedRecorder(): Promise<void> {
    if (
      this.isRotating ||
      this.isTransitioning ||
      !this.state.isRecording ||
      this.state.isPrivacyPaused
    ) {
      return;
    }
    this.isRotating = true;
    try {
      this.clearPollTimer();
      this.emit({ lastStatusText: "检测到系统音频中断，正在自动恢复录音..." });
      const job = await this.stopAndExtractCurrentChunk(true, false);
      if (job) {
        this.enqueueUpload(job);
      }
      await new Promise((r) => setTimeout(r, 800));
      if (this.state.isRecording && !this.state.isPrivacyPaused) {
        await this.configureAudioSession();
        await this.startNewChunk();
        this.emit({ lastStatusText: "已从系统中断自动恢复全天候录音" });
      }
    } catch (err) {
      this.emit({
        lastStatusText: `等待音频通道释放... (${(err as Error).message.slice(0, 30)})`,
      });
      // Retry recovery in 3 seconds if still recording (e.g. phone call still active)
      setTimeout(() => {
        if (this.state.isRecording && !this.state.isPrivacyPaused) {
          this.recoverInterruptedRecorder();
        }
      }, 3000);
    } finally {
      this.isRotating = false;
    }
  }

  /**
   * Zero-gap dual-recorder handoff (v2.2):
   * 1) Pre-allocate and prepare next AudioRecorder WHILE current recorder is still active
   * 2) Attempt true overlap (start next before stopping old), or instant <5ms handoff with ZERO sleep
   * 3) Perform MOOV flush wait + file verification + upload asynchronously in background queue
   * This prevents iOS from ever seeing 0 active recorders and freezing the background process.
   */
  private async rotateChunk(): Promise<void> {
    if (this.isRotating) return;
    this.isRotating = true;
    try {
      const oldRec = this.recorder;
      const oldStartedAt = this.chunkStartedAt;
      const oldHadSpeech = this.speechFramesInChunk >= 1;
      this.clearPollTimer();

      // Step 1: Prepare next recorder while oldRec is still holding iOS background audio lock
      let nextRec: AudioRecorder | null = null;
      let nextStartedOverlap = false;
      if (this.state.isRecording && !this.state.isPrivacyPaused) {
        const platformOpts = buildPlatformRecordingOptions(VOICE_RECORDING_OPTIONS);
        nextRec = new AudioModule.AudioRecorder(platformOpts);
        await nextRec.prepareToRecordAsync(platformOpts);
        try {
          nextRec.record();
          nextStartedOverlap = Boolean(nextRec.getStatus()?.isRecording);
        } catch {
          nextStartedOverlap = false;
        }
      }

      // Step 2: Stop oldRec immediately (NO 350ms sleep here!)
      let oldUri: string | null = null;
      const endedAt = new Date();
      if (oldRec) {
        try {
          const preStop = oldRec.getStatus();
          await oldRec.stop();
          oldUri = oldRec.uri || preStop.url || null;
          try {
            (oldRec as unknown as { release?: () => void }).release?.();
          } catch {
            // ignore release errors
          }
        } catch {
          // oldRec may already have stopped; continue ensuring nextRec runs
        }
      }

      // Step 3: Ensure nextRec is actively recording right away (0ms gap)
      if (nextRec && this.state.isRecording && !this.state.isPrivacyPaused) {
        if (!nextStartedOverlap) {
          nextRec.record();
        }
        this.recorder = nextRec;
        this.chunkStartedAt = new Date();
        this.speechFramesInChunk = 0;
        this.consecutiveSilenceMs = 0;
        this.stalledPolls = 0;
        this.attachPollTimer();
      } else {
        this.recorder = null;
      }

      // Step 4: Hand off oldUri asynchronously to the upload queue
      if (oldUri) {
        if (oldHadSpeech) {
          const durationSec = Math.max(
            1,
            (endedAt.getTime() - oldStartedAt.getTime()) / 1000
          );
          this.enqueueUpload({
            uri: oldUri,
            startedIso: oldStartedAt.toISOString(),
            endedIso: endedAt.toISOString(),
            durationSec,
          });
        } else {
          safeDeleteLocalAudio(oldUri);
          this.emit({
            skippedSilentCount: this.state.skippedSilentCount + 1,
            lastStatusText: "端侧 VAD 已过滤静音片段（未上传）",
          });
        }
      }
    } catch (err) {
      this.emit({
        lastStatusText: `切片切换异常（自动恢复中）: ${(err as Error).message}`,
      });
      setTimeout(() => {
        if (this.state.isRecording && !this.state.isPrivacyPaused) {
          this.recoverInterruptedRecorder();
        }
      }, 2000);
    } finally {
      this.isRotating = false;
    }
  }

  private async stopAndExtractCurrentChunk(
    shouldUploadIfSpeech: boolean,
    forceUpload: boolean
  ): Promise<PendingUpload | null> {
    const rec = this.recorder;
    this.recorder = null;
    if (!rec) return null;

    const endedAt = new Date();
    // If metering returned -160 constantly on some iOS devices or user spoke quietly,
    // allow upload if speech frames >= 1 OR in local direct mode whenever chunk >= 8s (ASR ignores silence cheaply)
    const hadSpeech = forceUpload || this.speechFramesInChunk >= 1;
    const durationSec = Math.max(
      1,
      (endedAt.getTime() - this.chunkStartedAt.getTime()) / 1000
    );

    let uri: string | null = null;
    try {
      const preStopStatus = rec.getStatus();
      await rec.stop();
      uri = rec.uri || preStopStatus.url || null;
      try {
        (rec as unknown as { release?: () => void }).release?.();
      } catch {
        // ignore if already released
      }
    } catch (err) {
      this.emit({
        lastStatusText: `停止录音失败: ${(err as Error).message}`,
      });
      return null;
    }

    if (!uri) {
      this.emit({
        lastStatusText: "未获取到录音文件，请检查麦克风权限后重试",
      });
      return null;
    }

    // Wait briefly for iOS AVAudioRecorder to finish flushing the .m4a MOOV atom to disk
    await new Promise((r) => setTimeout(r, 350));

    // Verify local audio file is non-empty before queuing upload
    try {
      const localFile = new File(uri);
      if (!localFile.exists || (localFile.size ?? 0) < 200) {
        safeDeleteLocalAudio(uri);
        this.emit({
          lastStatusText: "录音时间太短（文件为空），已自动忽略",
        });
        return null;
      }
    } catch {
      // Proceed to upload if size probe fails
    }

    if (!shouldUploadIfSpeech || !hadSpeech) {
      safeDeleteLocalAudio(uri);
      if (shouldUploadIfSpeech && !hadSpeech) {
        this.emit({
          skippedSilentCount: this.state.skippedSilentCount + 1,
          lastStatusText: "端侧 VAD 已过滤静音片段（未上传）",
        });
      }
      return null;
    }

    return {
      uri,
      startedIso: this.chunkStartedAt.toISOString(),
      endedIso: endedAt.toISOString(),
      durationSec,
    };
  }

  private enqueueUpload(job: PendingUpload) {
    this.uploadQueue.push(job);
    if (!this.isUploadingQueue) {
      this.processUploadQueue();
    }
  }

  private async processUploadQueue() {
    if (this.isUploadingQueue) return;
    this.isUploadingQueue = true;

    try {
      while (this.uploadQueue.length > 0) {
        const job = this.uploadQueue.shift()!;
        await this.uploadSingleJob(job);
      }
    } finally {
      this.isUploadingQueue = false;
    }
  }

  private async uploadSingleJob(job: PendingUpload) {
    try {
      // Wait briefly here (in async background queue) for iOS AVAudioRecorder to finish flushing MOOV atom
      await new Promise((r) => setTimeout(r, 350));

      try {
        const localFile = new File(job.uri);
        if (!localFile.exists || (localFile.size ?? 0) < 200) {
          this.emit({
            lastStatusText: "录音时间太短（文件为空），已自动忽略",
          });
          return;
        }
      } catch {
        // Proceed to upload if size probe fails
      }

      this.emit({ lastStatusText: "正在后台转写分析这段对话..." });
      let seg: ConversationSegment | null = null;
      let lastErr: Error | null = null;

      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          if (attempt > 1) {
            this.emit({
              lastStatusText: `云端唤醒/网络波动，自动重试 (${attempt}/3)...`,
            });
            await new Promise((r) => setTimeout(r, 2000 * attempt));
          }
          seg = await uploadAudioChunk(
            this.settings,
            job.uri,
            job.startedIso,
            job.endedIso,
            job.durationSec
          );
          lastErr = null;
          break;
        } catch (err) {
          lastErr = err as Error;
        }
      }

      if (lastErr) {
        throw lastErr;
      }

      if (seg) {
        this.emit({
          uploadedCount: this.state.uploadedCount + 1,
          lastStatusText: `分析完成！已存入时间线（${new Date().toLocaleTimeString()}）`,
        });
        this.onSegmentUploaded(seg);
      } else {
        this.emit({
          skippedSilentCount: this.state.skippedSilentCount + 1,
          lastStatusText: "云端判定未听到有效人声，原始音频已销毁",
        });
      }
    } catch (err) {
      this.emit({
        lastStatusText: `上传失败(已重试3次): ${(err as Error).message}`,
      });
    } finally {
      safeDeleteLocalAudio(job.uri);
    }
  }
}
