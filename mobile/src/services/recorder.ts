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
import { notifyRecordingInterrupted } from "./notifications";

/**
 * 16kHz Mono AAC @ 24kbps (~10.8 MB/hour).
 * Identical hardware-accelerated low-power format to Apple Voice Memos.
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

export interface NativeAudioSlice {
  uri: string;
  offsetSec: number;
  durationSec: number;
  rmsDb: number;
}

/**
 * Calls our patched native iOS Swift AVAudioFile + AVAudioConverter 25s WAV slicer.
 * Returns null if running outside our custom iOS build (e.g. Expo Go).
 */
export async function sliceAudioNativeAsync(
  fileUri: string,
  chunkSeconds: number,
  vadThresholdDb: number,
  forceKeepOne: boolean
): Promise<NativeAudioSlice[] | null> {
  const mod = AudioModule as unknown as {
    sliceAudioToWavChunksAsync?: (
      uri: string,
      chunkSec: number,
      vadDb: number,
      forceKeep: boolean
    ) => Promise<string>;
  };
  if (typeof mod.sliceAudioToWavChunksAsync !== "function") {
    return null;
  }
  const rawJson = await mod.sliceAudioToWavChunksAsync(
    fileUri,
    chunkSeconds,
    vadThresholdDb,
    forceKeepOne
  );
  const parsed = JSON.parse(rawJson);
  return Array.isArray(parsed) ? (parsed as NativeAudioSlice[]) : [];
}

export interface RecorderState {
  isRecording: boolean;
  isPrivacyPaused: boolean;
  isProcessingQueue: boolean;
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

interface PendingAudioFile {
  uri: string;
  startedAtMs: number;
  endedAtMs: number;
  durationSec: number;
  forceKeepOne: boolean;
}

function formatSecBadge(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}小时${m}分`;
  if (m > 0) return `${m}分${rem}秒`;
  return `${rem}秒`;
}

/**
 * EchoDaily v3.0 AllDayRecorderEngine — Apple Voice Memos Architecture
 *
 * Why this survives hours on a locked desk without dropping:
 * 1) Runs ONE single native hardware-accelerated AVAudioRecorder (.m4a AAC 24kbps, <1% CPU).
 * 2) When screen locks / enters background: ZERO JS timers, ZERO React re-renders, ZERO 25s restarts,
 *    ZERO background HTTPS uploads — iOS mediaserverd handles 4096-frame lock-screen power state natively!
 * 3) Native Swift AudioModule handles AVAudioSession.interruptionNotification / routeChange auto-resume
 *    AND fires an instant lock-screen notification if iOS blocks auto-resume (e.g. long phone call/TikTok).
 * 4) When user taps Stop or "整理已录对话" (or returns after an interruption), native Swift AVAudioFile
 *    slices the continuous .m4a into 25-second speech-only WAV chunks in <1s, transcribes word-for-word,
 *    stitches them into complete conversations, and deletes all audio (burn-after-reading).
 */
export class AllDayRecorderEngine {
  private recorder: AudioRecorder | null = null;
  private uiPollTimer: ReturnType<typeof setInterval> | null = null;
  private autoReviewTimer: ReturnType<typeof setInterval> | null = null;
  private appStateSub: { remove: () => void } | null = null;

  private settings: AppSettings;
  private state: RecorderState = {
    isRecording: false,
    isPrivacyPaused: false,
    isProcessingQueue: false,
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

  private sessionStartedAtMs = 0;
  private isTransitioning = false;
  private fileQueue: PendingAudioFile[] = [];
  private isDrainingQueue = false;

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
    const nextLogs = [`[${ts}] ${msg}`, ...this.state.logs].slice(0, 45);
    this.emit({ logs: nextLogs });
  }

  private async configureAudioSession() {
    const perm = await requestRecordingPermissionsAsync();
    if (!perm.granted) {
      throw new Error(
        "未获得麦克风权限，请在 iPhone 设置中开启 EchoDaily 麦克风权限。"
      );
    }
    // Exclusive doNotMix + allowsBackgroundRecording + Bluetooth HFP (Apple Voice Memos standard)
    await setAudioModeAsync({
      allowsRecording: true,
      allowsBackgroundRecording: true,
      playsInSilentMode: true,
      shouldPlayInBackground: true,
      interruptionMode: "doNotMix",
    });
  }

  private startForegroundUiPoll() {
    this.stopForegroundUiPoll();
    if (AppState.currentState !== "active") return;
    this.uiPollTimer = setInterval(() => {
      if (
        AppState.currentState !== "active" ||
        !this.recorder ||
        !this.state.isRecording ||
        this.state.isPrivacyPaused
      ) {
        return;
      }
      try {
        const st = this.recorder.getStatus();
        if (!st.isRecording) return;
        const db =
          typeof st.metering === "number" ? Math.round(st.metering) : -100;
        const elapsedSec = Math.floor(
          (Date.now() - this.sessionStartedAtMs) / 1000
        );
        this.emit({
          meteringDb: db,
          isVoiceActive: db >= this.settings.vadThresholdDb,
          chunkElapsedSec: elapsedSec,
        });
      } catch {
        // ignore transient poll errors
      }
    }, 1000);
  }

  private stopForegroundUiPoll() {
    if (this.uiPollTimer) {
      clearInterval(this.uiPollTimer);
      this.uiPollTimer = null;
    }
  }

  private attachAppStateListener() {
    this.detachAppStateListener();
    this.appStateSub = AppState.addEventListener(
      "change",
      (nextState: AppStateStatus) => {
        if (!this.state.isRecording || this.state.isPrivacyPaused) return;

        if (nextState !== "active") {
          // ZERO JS timers & ZERO React re-renders in background/lock screen! (<1% CPU)
          this.stopForegroundUiPoll();
          return;
        }

        // Returned to foreground: inspect native AVAudioRecorder status
        if (this.isTransitioning) return;
        let stillRecording = false;
        let elapsedSec = Math.max(
          0,
          Math.floor((Date.now() - this.sessionStartedAtMs) / 1000)
        );
        try {
          const st = this.recorder?.getStatus();
          stillRecording = Boolean(st?.isRecording);
          if (st && st.durationMillis > 0) {
            elapsedSec = Math.floor(st.durationMillis / 1000);
          }
        } catch {
          stillRecording = false;
        }

        if (stillRecording) {
          this.addLog(
            `回到前台：锁屏后台持续录音正常（已连录 ${formatSecBadge(elapsedSec)}）`
          );
          this.emit({
            chunkElapsedSec: elapsedSec,
            lastStatusText: `后台持续录音正常（已连录 ${formatSecBadge(
              elapsedSec
            )}）· 点「整理已录对话」可随时查看文字`,
          });
          this.startForegroundUiPoll();
        } else {
          // Interrupted during phone call / TikTok / media reset while locked -> save & auto-resume!
          this.addLog("回到前台：检测到系统曾中断录音，自动保存已录音频并立即续录！");
          this.recoverAndResumeInForeground();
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

  private async startNativeRecorder(): Promise<void> {
    const opts = buildPlatformRecordingOptions(VOICE_RECORDING_OPTIONS);
    const rec = new AudioModule.AudioRecorder(opts);
    await rec.prepareToRecordAsync(opts);
    rec.record();
    this.recorder = rec;
    this.sessionStartedAtMs = Date.now();
    this.startForegroundUiPoll();
  }

  private async stopNativeRecorderAndGrabFile(
    forceKeepOne: boolean
  ): Promise<PendingAudioFile | null> {
    this.stopForegroundUiPoll();
    const rec = this.recorder;
    this.recorder = null;
    if (!rec) return null;

    const startedAtMs = this.sessionStartedAtMs || Date.now() - 1000;
    const endedAtMs = Date.now();
    const durationSec = Math.max(1, (endedAtMs - startedAtMs) / 1000);

    let uri: string | null = null;
    try {
      const pre = rec.getStatus();
      await rec.stop();
      uri = rec.uri || pre.url || null;
      try {
        (rec as unknown as { release?: () => void }).release?.();
      } catch {
        // ignore
      }
    } catch (err) {
      this.addLog(`停止录音器提示: ${(err as Error).message.slice(0, 50)}`);
      return null;
    }

    if (!uri) return null;
    // Wait briefly for iOS AVAudioRecorder to finalize the .m4a MOOV atom on disk
    await new Promise((r) => setTimeout(r, 380));

    try {
      const f = new File(uri);
      if (!f.exists || (f.size ?? 0) < 300) {
        safeDeleteLocalAudio(uri);
        return null;
      }
    } catch {
      // proceed if probe unavailable
    }

    return { uri, startedAtMs, endedAtMs, durationSec, forceKeepOne };
  }

  private async recoverAndResumeInForeground() {
    if (this.isTransitioning || !this.state.isRecording) return;
    this.isTransitioning = true;
    try {
      const prevFile = await this.stopNativeRecorderAndGrabFile(true);
      if (prevFile) {
        this.enqueueFile(prevFile);
      }
      await this.configureAudioSession();
      await this.startNativeRecorder();
      this.emit({
        lastStatusText: "已自动续录，并正在后台整理刚才中断前的对话...",
      });
    } catch (err) {
      const msg = (err as Error).message;
      this.addLog(`自动续录失败: ${msg.slice(0, 60)}`);
      notifyRecordingInterrupted(msg).catch(() => {});
      this.emit({
        isRecording: false,
        lastStatusText: `录音已中断且无法自动恢复: ${msg}`,
      });
    } finally {
      this.isTransitioning = false;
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
      if (this.settings.storageMode === "cloud") {
        checkHealth(this.settings).catch(() => {});
      }
      await this.configureAudioSession();
      this.emit({
        isRecording: true,
        isPrivacyPaused: false,
        chunkElapsedSec: 0,
        lastStatusText:
          "语音备忘录级后台录音已开启（锁屏低功耗持续录，中断自动发提醒）",
      });
      await this.startNativeRecorder();
      this.attachAppStateListener();
      this.scheduleAutoReview();
      this.addLog("启动单文件低功耗持续录音（锁屏零 JS 轮询，支持中断提醒）");
    } catch (err) {
      this.stopForegroundUiPoll();
      this.clearAutoReviewTimer();
      this.detachAppStateListener();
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

  /**
   * Flush & transcribe everything recorded so far WITHOUT stopping all-day recording!
   * Ideal after coming back from a locked meeting.
   */
  async checkpointAndAnalyze(): Promise<void> {
    if (
      !this.state.isRecording ||
      this.state.isPrivacyPaused ||
      this.isTransitioning
    ) {
      return;
    }
    this.isTransitioning = true;
    try {
      this.addLog("手动整理已录对话：保存当前音频并无缝开启下一段...");
      const prevFile = await this.stopNativeRecorderAndGrabFile(true);
      await this.startNativeRecorder();
      this.emit({
        chunkElapsedSec: 0,
        lastStatusText: "已开启新一段录制，正在切片转写刚才的完整对话...",
      });
      if (prevFile) {
        this.enqueueFile(prevFile);
      }
    } catch (err) {
      this.addLog(`整理切段失败: ${(err as Error).message.slice(0, 60)}`);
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
      this.detachAppStateListener();
      this.emit({
        isRecording: false,
        isPrivacyPaused: false,
        isVoiceActive: false,
        meteringDb: -100,
        chunkElapsedSec: 0,
        nextAutoReviewAt: null,
        lastStatusText: "正在本地 25 秒无损切片并转写分析全部对话...",
      });

      const finalFile = await this.stopNativeRecorderAndGrabFile(true);
      if (finalFile) {
        this.addLog(
          `停止录音（总时长 ${formatSecBadge(finalFile.durationSec)}），开始本地切片转写`
        );
        this.enqueueFile(finalFile);
      } else {
        this.addLog("停止录音（录音过短，已忽略）");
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
        await this.configureAudioSession();
        await this.startNativeRecorder();
        this.addLog("已解除隐私暂停，继续录制");
        this.emit({
          isPrivacyPaused: false,
          lastStatusText: "已恢复后台持续录音",
        });
      } else {
        const discarded = await this.stopNativeRecorderAndGrabFile(false);
        if (discarded) {
          // Still save what was recorded before privacy pause? No, user explicitly paused for privacy;
          // save pre-pause audio if > 5s, otherwise discard
          if (discarded.durationSec >= 5) {
            this.enqueueFile(discarded);
          } else {
            safeDeleteLocalAudio(discarded.uri);
          }
        }
        this.addLog("已进入隐私暂停（麦克风已完全释放）");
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
      if (!this.state.isRecording || AppState.currentState !== "active") {
        // Never disrupt lock-screen background recording for periodic review
        return;
      }
      try {
        const report = await generateDailyReport(this.settings);
        this.addLog("定时复盘生成完成");
        this.emit({
          nextAutoReviewAt: this.formatNextReviewTime(intervalMs),
          lastStatusText: `已自动更新每日复盘（${new Date().toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
          })}）`,
        });
        this.onAutoReviewCompleted?.(report);
      } catch {
        // ignore if no segments yet
      }
    }, intervalMs);
  }

  private enqueueFile(item: PendingAudioFile) {
    this.fileQueue.push(item);
    this.emit({ isProcessingQueue: true });
    if (!this.isDrainingQueue) {
      this.drainQueue();
    }
  }

  private async drainQueue() {
    if (this.isDrainingQueue) return;
    this.isDrainingQueue = true;
    try {
      while (this.fileQueue.length > 0) {
        const item = this.fileQueue.shift()!;
        await this.processLongAudioFile(item);
      }
    } finally {
      this.isDrainingQueue = false;
      this.emit({ isProcessingQueue: false });
    }
  }

  private async processLongAudioFile(item: PendingAudioFile) {
    const chunkSec = Math.max(
      15,
      Math.min(28, this.settings.chunkDurationSec || 25)
    );
    const vadDb = this.settings.vadThresholdDb || -58;

    let slices: NativeAudioSlice[] | null = null;
    try {
      slices = await sliceAudioNativeAsync(
        item.uri,
        chunkSec,
        vadDb,
        item.forceKeepOne
      );
    } catch (err) {
      this.addLog(
        `原生切片降级直传: ${(err as Error).message.slice(0, 50)}`
      );
      slices = null;
    }

    // Case 1: Native Swift slicer succeeded -> burn raw .m4a immediately and transcribe each 25s WAV slice!
    if (slices !== null) {
      safeDeleteLocalAudio(item.uri);

      if (slices.length === 0) {
        this.addLog(
          `原生静音过滤：整段 ${formatSecBadge(item.durationSec)} 无人声，已销毁`
        );
        this.emit({
          skippedSilentCount: this.state.skippedSilentCount + 1,
          lastStatusText: "本段录音全为静音，原始音频已自动销毁",
        });
        return;
      }

      this.addLog(
        `原生 25s 切片完成：提取 ${slices.length} 段有效人声（原长 ${formatSecBadge(
          item.durationSec
        )}）`
      );

      let analyzedAny = false;
      for (let i = 0; i < slices.length; i++) {
        const sl = slices[i];
        const sliceStartIso = new Date(
          item.startedAtMs + Math.round(sl.offsetSec * 1000)
        ).toISOString();
        const sliceEndIso = new Date(
          item.startedAtMs + Math.round((sl.offsetSec + sl.durationSec) * 1000)
        ).toISOString();

        this.emit({
          lastStatusText: `正在转写分析第 ${i + 1}/${slices.length} 段（25s 无损逐字）...`,
        });

        try {
          const seg = await this.uploadWithRetry(
            sl.uri,
            sliceStartIso,
            sliceEndIso,
            Math.max(1, Math.round(sl.durationSec))
          );
          if (seg) {
            analyzedAny = true;
            this.emit({
              uploadedCount: this.state.uploadedCount + 1,
            });
            this.onSegmentUploaded(seg);
          }
        } catch (err) {
          this.addLog(
            `第 ${i + 1}/${slices.length} 段转写失败: ${(err as Error).message.slice(
              0,
              55
            )}`
          );
        } finally {
          safeDeleteLocalAudio(sl.uri);
        }
      }

      if (analyzedAny) {
        this.addLog(`全部 ${slices.length} 段分析完成并已拼接存入时间线`);
        this.emit({
          lastStatusText: `全量分析完成！（${slices.length} 段已无缝拼接，音频已阅后即焚）`,
        });
      } else {
        this.emit({
          lastStatusText: "未识别到有效对话内容，原始音频已销毁",
        });
      }
      return;
    }

    // Case 2: Fallback when native slicer unavailable (e.g. Expo Go)
    try {
      this.emit({ lastStatusText: "正在转写分析录音..." });
      const seg = await this.uploadWithRetry(
        item.uri,
        new Date(item.startedAtMs).toISOString(),
        new Date(item.endedAtMs).toISOString(),
        Math.max(1, Math.round(item.durationSec))
      );
      if (seg) {
        this.emit({
          uploadedCount: this.state.uploadedCount + 1,
          lastStatusText: `分析完成！已存入时间线（${new Date().toLocaleTimeString()}）`,
        });
        this.onSegmentUploaded(seg);
      } else {
        this.emit({
          skippedSilentCount: this.state.skippedSilentCount + 1,
          lastStatusText: "未检测到有效人声，原始音频已销毁",
        });
      }
    } catch (err) {
      const msg = (err as Error).message;
      this.addLog(`转写失败: ${msg.slice(0, 60)}`);
      this.emit({ lastStatusText: `转写失败: ${msg}` });
    } finally {
      safeDeleteLocalAudio(item.uri);
    }
  }

  private async uploadWithRetry(
    uri: string,
    startedIso: string,
    endedIso: string,
    durationSec: number
  ): Promise<ConversationSegment | null> {
    let lastErr: Error | null = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        if (attempt > 1) {
          await new Promise((r) => setTimeout(r, 1500 * attempt));
        }
        return await uploadAudioChunk(
          this.settings,
          uri,
          startedIso,
          endedIso,
          durationSec
        );
      } catch (err) {
        lastErr = err as Error;
      }
    }
    throw lastErr || new Error("转写失败");
  }
}
