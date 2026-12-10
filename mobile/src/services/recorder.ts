import { AppState, type AppStateStatus, Platform } from "react-native";
import {
  AudioModule,
  AudioQuality,
  IOSOutputFormat,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  type AudioStream,
  type AudioStreamBuffer,
  type RecordingOptions,
} from "expo-audio";
import { File } from "expo-file-system";
import { AppSettings, ConversationSegment, DailyReport } from "../types";
import { checkHealth, generateDailyReport, uploadAudioChunk } from "./api";

/**
 * Kept for short foreground recordings (voiceprint, quick expense, translate, sleep).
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
  logs: string[];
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

export function computeRmsDbFromInt16(buffer: ArrayBuffer): number {
  if (!buffer || buffer.byteLength < 2) return -100;
  const samples = new Int16Array(buffer);
  let sumSq = 0;
  let count = 0;
  // Stride by 4 for minimal CPU overhead on 10Hz audio callbacks
  for (let i = 0; i < samples.length; i += 4) {
    const norm = samples[i] / 32768;
    sumSq += norm * norm;
    count += 1;
  }
  if (count === 0) return -100;
  const rms = Math.sqrt(sumSq / count);
  if (rms <= 1e-5) return -100;
  return Math.max(-100, Math.min(0, Math.round(20 * Math.log10(rms))));
}

/**
 * v2.3 AllDayRecorderEngine — Built on native iOS AVAudioEngine (`AudioModule.AudioStream`)
 *
 * Why AVAudioEngine instead of AVAudioRecorder:
 * - AVAudioRecorder.prepare() re-calls AVAudioSession.setCategory() & setActive(true) on every slice,
 *   which iOS rejects or kills when the screen is locked.
 * - AudioStream runs ONE single continuous AVAudioEngine (.record category, measurement mode)
 *   for the entire day without EVER re-configuring AVAudioSession or stopping the microphone.
 * - Every 25s, we only roll the WAV file writer (stopFileRecordingAsync -> startFileRecordingAsync)
 *   driven directly by native CoreAudio buffer callbacks (never throttled in lock screen!).
 */
export class AllDayRecorderEngine {
  private stream: AudioStream | null = null;
  private bufferSub: { remove: () => void } | null = null;
  private statusSub: { remove: () => void } | null = null;
  private autoReviewTimer: ReturnType<typeof setInterval> | null = null;
  private keepAliveTimer: ReturnType<typeof setInterval> | null = null;
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;
  private appStateSub: { remove: () => void } | null = null;

  private settings: AppSettings;
  private state: RecorderState = {
    isRecording: false,
    isPrivacyPaused: false,
    meteringDb: -100,
    isVoiceActive: false,
    chunkElapsedSec: 0,
    uploadedCount: 0,
    skippedSilentCount: 0,
    lastStatusText: "待机中",
    nextAutoReviewAt: null,
    logs: [],
  };

  private onStateChange: StateListener;
  private onSegmentUploaded: SegmentListener;
  private onAutoReviewCompleted?: ReviewListener;

  private isFileWriting = false;
  private chunkStartedAt: Date = new Date();
  private lastBufferAtMs = 0;
  private lastUiEmitAtMs = 0;
  private speechFramesInChunk = 0;
  private consecutiveSilenceMs = 0;
  private isRotating = false;
  private isTransitioning = false;

  // Decoupled FIFO upload queue so network calls never affect native audio capture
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

  private addLog(msg: string) {
    const now = new Date();
    const ts = `${String(now.getHours()).padStart(2, "0")}:${String(
      now.getMinutes()
    ).padStart(2, "0")}:${String(now.getSeconds()).padStart(2, "0")}`;
    const nextLogs = [`[${ts}] ${msg}`, ...this.state.logs].slice(0, 40);
    this.emit({ logs: nextLogs });
  }

  private async ensurePermissionsAndMode() {
    const perm = await requestRecordingPermissionsAsync();
    if (!perm.granted) {
      throw new Error(
        "未获得麦克风权限，请在 iPhone 设置中开启 EchoDaily 麦克风权限。"
      );
    }
    // Use doNotMix so iOS grants full exclusive lock-screen background audio assertion
    await setAudioModeAsync({
      allowsRecording: true,
      allowsBackgroundRecording: true,
      playsInSilentMode: true,
      shouldPlayInBackground: true,
      interruptionMode: "doNotMix",
    });
  }

  private warmUpBackend() {
    if (this.settings.storageMode === "cloud") {
      checkHealth(this.settings).catch(() => {});
    }
  }

  private startKeepAlive() {
    this.clearKeepAlive();
    if (this.settings.storageMode !== "cloud") return;
    this.warmUpBackend();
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

  private startWatchdog() {
    this.clearWatchdog();
    // Detect silent AVAudioEngine stall after phone calls / Siri (where stream.isStreaming can stay stale-true)
    this.watchdogTimer = setInterval(() => {
      if (
        !this.state.isRecording ||
        this.state.isPrivacyPaused ||
        this.isRotating ||
        this.isTransitioning
      ) {
        return;
      }
      if (this.lastBufferAtMs > 0 && Date.now() - this.lastBufferAtMs > 6000) {
        this.addLog("看门狗检测到音频流停滞 >6s，正在自动重建引擎...");
        this.recoverStream();
      }
    }, 5000);
  }

  private clearWatchdog() {
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  private attachAppStateListener() {
    this.detachAppStateListener();
    this.appStateSub = AppState.addEventListener(
      "change",
      (nextState: AppStateStatus) => {
        if (!this.state.isRecording) return;
        if (nextState === "background") {
          this.addLog("已切入后台/锁屏（AVAudioEngine 持续采集中）");
        } else if (nextState === "active") {
          const recentlyActive =
            this.lastBufferAtMs > 0 && Date.now() - this.lastBufferAtMs < 3500;
          const alive = Boolean(this.stream?.isStreaming) && recentlyActive;
          this.addLog(
            alive
              ? "回到前台：原生录音引擎持续运行正常"
              : "回到前台：检测到系统曾中断音频流，自动重启..."
          );
          if (
            !alive &&
            !this.state.isPrivacyPaused &&
            !this.isRotating &&
            !this.isTransitioning
          ) {
            this.recoverStream();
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

  private detachStreamListeners() {
    if (this.bufferSub) {
      this.bufferSub.remove();
      this.bufferSub = null;
    }
    if (this.statusSub) {
      this.statusSub.remove();
      this.statusSub = null;
    }
  }

  private async startContinuousStream(): Promise<void> {
    this.detachStreamListeners();
    if (this.stream) {
      try {
        this.stream.stop();
      } catch {
        // ignore
      }
      this.stream = null;
    }

    const stream = new AudioModule.AudioStream({
      sampleRate: 16000,
      channels: 1,
      encoding: "int16",
    });

    this.statusSub = stream.addListener("audioStreamStatus", (st) => {
      if (
        !st.isStreaming &&
        this.state.isRecording &&
        !this.state.isPrivacyPaused &&
        !this.isTransitioning
      ) {
        this.addLog("原生音频流收到系统中断通知");
      }
    });

    this.bufferSub = stream.addListener("audioStreamBuffer", (buf) => {
      this.handleNativeAudioBuffer(buf);
    });

    await stream.start();
    this.stream = stream;
    this.addLog(
      `AVAudioEngine 启动成功 (${stream.sampleRate || 16000}Hz 持续流)`
    );

    await this.beginNewWavSlice();
  }

  private async beginNewWavSlice(): Promise<void> {
    if (!this.stream || !this.stream.isStreaming) return;
    this.chunkStartedAt = new Date();
    this.lastBufferAtMs = Date.now();
    this.speechFramesInChunk = 0;
    this.consecutiveSilenceMs = 0;
    await this.stream.startFileRecordingAsync({
      format: "wav",
      directory: "cache",
    });
    this.isFileWriting = true;
  }

  /**
   * Driven directly by native CoreAudio tap callbacks (~10 Hz) — keeps ticking reliably
   * even while the iPhone screen is locked!
   */
  private handleNativeAudioBuffer(buf: AudioStreamBuffer) {
    if (
      !this.state.isRecording ||
      this.state.isPrivacyPaused ||
      !this.isFileWriting ||
      this.isRotating
    ) {
      return;
    }

    const nowMs = Date.now();
    const deltaMs = this.lastBufferAtMs
      ? Math.min(1000, Math.max(20, nowMs - this.lastBufferAtMs))
      : 100;
    this.lastBufferAtMs = nowMs;

    const db = computeRmsDbFromInt16(buf.data);
    const voiceActive = db >= this.settings.vadThresholdDb;

    if (voiceActive) {
      this.speechFramesInChunk += 1;
      this.consecutiveSilenceMs = 0;
    } else {
      this.consecutiveSilenceMs += deltaMs;
    }

    const elapsedSec = Math.floor(
      (nowMs - this.chunkStartedAt.getTime()) / 1000
    );

    // Throttle React state updates to ~2.5 Hz so UI stays buttery smooth
    if (nowMs - this.lastUiEmitAtMs >= 400) {
      this.lastUiEmitAtMs = nowMs;
      this.emit({
        meteringDb: db,
        isVoiceActive: voiceActive,
        chunkElapsedSec: elapsedSec,
      });
    }

    const maxChunkSec = Math.max(
      15,
      Math.min(28, this.settings.chunkDurationSec || 25)
    );
    const hitMaxDuration = elapsedSec >= maxChunkSec;
    const hitNaturalPause =
      this.speechFramesInChunk >= 8 &&
      elapsedSec >= 10 &&
      this.consecutiveSilenceMs >= 8000;

    if ((hitMaxDuration || hitNaturalPause) && !this.isRotating) {
      this.rotateWavSlice();
    }
  }

  /**
   * Seamless WAV slice roll on the STILL-RUNNING AVAudioEngine:
   * - ZERO AVAudioSession calls
   * - ZERO microphone stops
   * - 100% lock-screen safe
   */
  private async rotateWavSlice(): Promise<void> {
    if (this.isRotating || !this.stream || !this.isFileWriting) return;
    this.isRotating = true;
    try {
      const startedIso = this.chunkStartedAt.toISOString();
      const hadSpeech = this.speechFramesInChunk >= 3;
      const endedAt = new Date();

      this.isFileWriting = false;
      const res = await this.stream.stopFileRecordingAsync();

      // Immediately open the next WAV file on the already-running AVAudioEngine
      if (
        this.state.isRecording &&
        !this.state.isPrivacyPaused &&
        this.stream.isStreaming
      ) {
        await this.beginNewWavSlice();
      }

      const kb = Math.round((res.size || 0) / 1024);
      const dur = Math.max(1, Math.round(res.duration || 0));

      if (!res.uri || (res.size || 0) < 2000) {
        safeDeleteLocalAudio(res.uri);
        this.addLog(`切段跳过（文件过小 ${kb}KB）`);
        return;
      }

      if (!hadSpeech) {
        safeDeleteLocalAudio(res.uri);
        this.emit({
          skippedSilentCount: this.state.skippedSilentCount + 1,
          lastStatusText: "端侧 VAD 已过滤静音片段（未上传）",
        });
        this.addLog(`切段 ${dur}s (${kb}KB) 为静音，已本地销毁`);
        return;
      }

      this.addLog(`无缝切段成功 ${dur}s (${kb}KB) → 后台转写`);
      this.enqueueUpload({
        uri: res.uri,
        startedIso,
        endedIso: endedAt.toISOString(),
        durationSec: dur,
      });
    } catch (err) {
      this.addLog(`切段异常: ${(err as Error).message.slice(0, 60)}`);
      this.emit({
        lastStatusText: `切段异常（自动恢复中）: ${(err as Error).message}`,
      });
      setTimeout(() => {
        if (this.state.isRecording && !this.state.isPrivacyPaused) {
          this.recoverStream();
        }
      }, 1500);
    } finally {
      this.isRotating = false;
    }
  }

  private async recoverStream(): Promise<void> {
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
      await this.ensurePermissionsAndMode();
      await this.startContinuousStream();
      this.emit({ lastStatusText: "已自动恢复持续录音引擎" });
    } catch (err) {
      this.addLog(`恢复失败: ${(err as Error).message.slice(0, 50)}`);
    } finally {
      this.isRotating = false;
    }
  }

  async start(): Promise<void> {
    if (this.state.isRecording || this.isTransitioning) return;
    if (this.settings.storageMode !== "cloud") {
      if (
        !this.settings.siliconflowApiKey.trim() ||
        !this.settings.deepseekApiKey.trim()
      ) {
        throw new Error(
          "请先点击右上角「设置」填写 SiliconFlow（语音转写）和 DeepSeek（大模型分析）两个 API Key，无需 VPN 即可开始全天候录音。"
        );
      }
    }
    this.isTransitioning = true;
    try {
      await this.ensurePermissionsAndMode();
      this.emit({
        isRecording: true,
        isPrivacyPaused: false,
        lastStatusText: `持续流录音已开启（支持锁屏后台）· 每 ${this.settings.autoReviewIntervalHours}h 自动复盘`,
      });
      this.startKeepAlive();
      this.startWatchdog();
      this.attachAppStateListener();
      this.scheduleAutoReview();
      await this.startContinuousStream();
    } catch (err) {
      this.clearAutoReviewTimer();
      this.clearKeepAlive();
      this.clearWatchdog();
      this.detachAppStateListener();
      this.detachStreamListeners();
      this.addLog(`启动失败: ${(err as Error).message}`);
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
      this.clearAutoReviewTimer();
      this.clearKeepAlive();
      this.clearWatchdog();
      this.detachAppStateListener();

      const startedIso = this.chunkStartedAt.toISOString();
      const endedAt = new Date();
      let finalUri: string | null = null;
      let finalDur = 1;
      let finalSize = 0;

      if (this.stream && this.isFileWriting) {
        this.isFileWriting = false;
        try {
          const res = await this.stream.stopFileRecordingAsync();
          finalUri = res.uri;
          finalDur = Math.max(1, Math.round(res.duration || 1));
          finalSize = res.size || 0;
        } catch (err) {
          this.addLog(`结束切段提示: ${(err as Error).message.slice(0, 40)}`);
        }
      }

      this.detachStreamListeners();
      if (this.stream) {
        try {
          this.stream.stop();
        } catch {
          // ignore
        }
        this.stream = null;
      }

      this.addLog(
        `手动停止录音（末段 ${finalDur}s / ${Math.round(finalSize / 1024)}KB）`
      );
      this.emit({
        isRecording: false,
        isPrivacyPaused: false,
        isVoiceActive: false,
        meteringDb: -100,
        chunkElapsedSec: 0,
        nextAutoReviewAt: null,
        lastStatusText: "正在转写并保存最后一段对话...",
      });

      if (finalUri && finalSize >= 2000) {
        // Manual stop -> force upload regardless of VAD
        this.enqueueUpload({
          uri: finalUri,
          startedIso,
          endedIso: endedAt.toISOString(),
          durationSec: finalDur,
        });
      } else if (finalUri) {
        safeDeleteLocalAudio(finalUri);
        this.emit({ lastStatusText: "录音已停止" });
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
        await this.ensurePermissionsAndMode();
        this.emit({
          isPrivacyPaused: false,
          lastStatusText: "已恢复持续流录音",
        });
        this.addLog("已解除隐私暂停，恢复录音");
        await this.startContinuousStream();
      } else {
        this.isFileWriting = false;
        if (this.stream) {
          try {
            const res = await this.stream.stopFileRecordingAsync();
            safeDeleteLocalAudio(res.uri);
          } catch {
            // ignore
          }
          this.detachStreamListeners();
          try {
            this.stream.stop();
          } catch {
            // ignore
          }
          this.stream = null;
        }
        this.addLog("已进入隐私暂停（麦克风已释放）");
        this.emit({
          isPrivacyPaused: true,
          isVoiceActive: false,
          meteringDb: -100,
          chunkElapsedSec: 0,
          lastStatusText: "隐私暂停中（不采集任何声音）",
        });
      }
    } finally {
      this.isTransitioning = false;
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
        lastStatusText: `到达 ${hours} 小时周期，自动生成复盘（持续录音不中断）...`,
        nextAutoReviewAt: this.formatNextReviewTime(intervalMs),
      });
      try {
        if (!this.state.isPrivacyPaused && !this.isRotating) {
          await this.rotateWavSlice();
        }
        const report = await generateDailyReport(this.settings);
        this.addLog("定时自动复盘生成完成");
        this.emit({
          lastStatusText: `已自动完成定时复盘（${new Date().toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
          })}）`,
        });
        this.onAutoReviewCompleted?.(report);
      } catch {
        // stay quiet if no segments yet
      }
    }, intervalMs);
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
      this.emit({ lastStatusText: "正在后台转写分析这段对话..." });
      let seg: ConversationSegment | null = null;
      let lastErr: Error | null = null;

      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          if (attempt > 1) {
            this.emit({
              lastStatusText: `网络波动，自动重试 (${attempt}/3)...`,
            });
            await new Promise((r) => setTimeout(r, 1500 * attempt));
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
        this.addLog(
          `分析完成：已入库（累计 ${seg.utterances.length} 句 / ${seg.duration_sec}s）`
        );
        this.emit({
          uploadedCount: this.state.uploadedCount + 1,
          lastStatusText: `分析完成！已存入时间线（${new Date().toLocaleTimeString()}）`,
        });
        this.onSegmentUploaded(seg);
      } else {
        this.addLog("转写判定无有效人声，音频已销毁");
        this.emit({
          skippedSilentCount: this.state.skippedSilentCount + 1,
          lastStatusText: "未听到有效人声，原始音频已销毁",
        });
      }
    } catch (err) {
      const msg = (err as Error).message;
      this.addLog(`转写失败: ${msg.slice(0, 70)}`);
      this.emit({
        lastStatusText: `转写失败: ${msg}`,
      });
    } finally {
      safeDeleteLocalAudio(job.uri);
    }
  }
}
