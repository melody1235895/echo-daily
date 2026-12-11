import React, { useState } from "react";
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import {
  AudioModule,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
} from "expo-audio";
import { Ionicons } from "@expo/vector-icons";
import { colors } from "../theme";
import { AppSettings, VoiceprintStatus } from "../types";
import {
  buildPlatformRecordingOptions,
  RecorderState,
  safeDeleteLocalAudio,
  VOICE_RECORDING_OPTIONS,
} from "../services/recorder";
import { undoRecentMinutes, uploadVoiceprint } from "../services/api";
import { GlassHeader } from "../components/GlassHeader";
import { LiquidGlass } from "../components/LiquidGlass";
import { TabKey } from "../components/FloatingDock";

interface Props {
  settings: AppSettings;
  recorderState: RecorderState;
  voiceprint: VoiceprintStatus | null;
  segmentCount: number;
  pendingTodoCount: number;
  onStart: () => Promise<void>;
  onStop: () => Promise<void>;
  onCheckpoint: () => Promise<void>;
  onTogglePrivacy: () => Promise<void>;
  onVoiceprintUpdated: (vp: VoiceprintStatus) => void;
  onUndoSuccess: () => void;
  onNavigate: (tab: TabKey) => void;
}

export const RecordScreen: React.FC<Props> = ({
  settings,
  recorderState,
  voiceprint,
  segmentCount,
  pendingTodoCount,
  onStart,
  onStop,
  onCheckpoint,
  onTogglePrivacy,
  onVoiceprintUpdated,
  onUndoSuccess,
  onNavigate,
}) => {
  const [enrolling, setEnrolling] = useState(false);
  const [enrollCountdown, setEnrollCountdown] = useState(0);
  const [undoLoading, setUndoLoading] = useState(false);
  const [checkpointLoading, setCheckpointLoading] = useState(false);
  const [showLogs, setShowLogs] = useState(false);

  const handleCheckpoint = async () => {
    if (checkpointLoading) return;
    setCheckpointLoading(true);
    try {
      await onCheckpoint();
    } catch (err) {
      Alert.alert("整理对话失败", (err as Error).message);
    } finally {
      setCheckpointLoading(false);
    }
  };

  const normalizedLevel = Math.max(
    0,
    Math.min(1, (recorderState.meteringDb + 75) / 65)
  );
  const isLive = recorderState.isRecording && !recorderState.isPrivacyPaused;

  const handleMainToggle = async () => {
    try {
      if (recorderState.isRecording) {
        await onStop();
      } else {
        await onStart();
      }
    } catch (err) {
      Alert.alert("录音控制失败", (err as Error).message);
    }
  };

  const handleUndoLast5Min = () => {
    Alert.alert(
      "撤回最近 5 分钟",
      "将立即从云端删除最近 5 分钟内的全部对话记录和提取的待办，是否确认？",
      [
        { text: "取消", style: "cancel" },
        {
          text: "确认彻底删除",
          style: "destructive",
          onPress: async () => {
            setUndoLoading(true);
            try {
              const res = await undoRecentMinutes(settings, 5);
              Alert.alert(
                "已撤回",
                `已删除 ${res.deleted_segments} 条对话片段及 ${res.deleted_todos} 条待办。`
              );
              onUndoSuccess();
            } catch (err) {
              Alert.alert("撤回失败", (err as Error).message);
            } finally {
              setUndoLoading(false);
            }
          },
        },
      ]
    );
  };

  const handleEnrollVoiceprint = async () => {
    if (recorderState.isRecording) {
      Alert.alert("请先停止全天候录音", "录入本人声纹前请先暂停或停止当前录音。");
      return;
    }
    try {
      const perm = await requestRecordingPermissionsAsync();
      if (!perm.granted) {
        Alert.alert("需要麦克风权限", "请在系统设置中允许 EchoDaily 使用麦克风。");
        return;
      }
      await setAudioModeAsync({
        allowsRecording: true,
        playsInSilentMode: true,
      });

      setEnrolling(true);
      setEnrollCountdown(15);

      const platformOpts = buildPlatformRecordingOptions(VOICE_RECORDING_OPTIONS);
      const rec = new AudioModule.AudioRecorder(platformOpts);
      await rec.prepareToRecordAsync(platformOpts);
      rec.record();

      for (let i = 14; i >= 0; i--) {
        await new Promise((r) => setTimeout(r, 1000));
        setEnrollCountdown(i);
      }

      const pre = rec.getStatus();
      await rec.stop();
      const uri = rec.uri || pre.url || null;
      try {
        (rec as unknown as { release?: () => void }).release?.();
      } catch {
        // ignore
      }
      if (!uri) throw new Error("录音文件为空");
      await new Promise((r) => setTimeout(r, 320));

      const status = await uploadVoiceprint(settings, uri, 15);
      safeDeleteLocalAudio(uri);
      onVoiceprintUpdated(status);
      Alert.alert("声纹录入成功", "Agent 后续将自动区分「我」与「对方」的发言。");
    } catch (err) {
      Alert.alert("声纹录入失败", (err as Error).message);
    } finally {
      setEnrolling(false);
      setEnrollCountdown(0);
    }
  };

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
    >
      <GlassHeader
        title="EchoDaily"
        voiceprintEnrolled={Boolean(voiceprint?.enrolled)}
        onAvatarPress={() => onNavigate("settings")}
        actions={[
          {
            icon: recorderState.isPrivacyPaused ? "eye-off" : "shield-checkmark-outline",
            onPress: onTogglePrivacy,
            color: recorderState.isPrivacyPaused ? colors.warning : colors.text,
          },
          {
            icon: "arrow-undo-outline",
            onPress: handleUndoLast5Min,
            color: colors.danger,
          },
        ]}
      />

      {/* Apple Music-style Crisp Navigation List */}
      <View style={styles.listGroup}>
        <TouchableOpacity
          style={styles.listRow}
          onPress={() => onNavigate("chat")}
        >
          <Ionicons name="chatbubble-ellipses-outline" size={22} color={colors.primary} />
          <Text style={[styles.listLabel, { color: colors.primary, fontWeight: "600" }]}>
            DeepSeek 记忆对话
          </Text>
          <Text style={styles.listCount}>基于我的录音</Text>
          <Ionicons name="chevron-forward" size={18} color={colors.primary} />
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.listRow}
          onPress={() => onNavigate("timeline")}
        >
          <Ionicons name="chatbubbles-outline" size={22} color={colors.text} />
          <Text style={styles.listLabel}>今日对话与待办</Text>
          <Text style={styles.listCount}>
            {segmentCount} 段 · {pendingTodoCount} 待办
          </Text>
          <Ionicons name="chevron-forward" size={18} color={colors.textLight} />
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.listRow}
          onPress={() => onNavigate("translate")}
        >
          <Ionicons name="language-outline" size={22} color={colors.text} />
          <Text style={styles.listLabel}>语音同传翻译</Text>
          <Text style={styles.listCount}>中英/多语</Text>
          <Ionicons name="chevron-forward" size={18} color={colors.textLight} />
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.listRow}
          onPress={() => onNavigate("sleep")}
        >
          <Ionicons name="moon-outline" size={22} color={colors.text} />
          <Text style={styles.listLabel}>夜间睡眠记录</Text>
          <Text style={styles.listCount}>鼾声/梦话</Text>
          <Ionicons name="chevron-forward" size={18} color={colors.textLight} />
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.listRow}
          onPress={() => onNavigate("insights")}
        >
          <Ionicons name="sparkles-outline" size={22} color={colors.text} />
          <Text style={styles.listLabel}>每日复盘与沟通洞察</Text>
          <Ionicons name="chevron-forward" size={18} color={colors.textLight} />
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.listRow, { borderBottomWidth: 0 }]}
          onPress={handleEnrollVoiceprint}
          disabled={enrolling}
        >
          <Ionicons name="finger-print-outline" size={22} color={colors.text} />
          <Text style={styles.listLabel}>
            {enrolling
              ? `正在录入本人声纹 (${enrollCountdown}s)...`
              : "本人声纹识别"}
          </Text>
          <Text
            style={[
              styles.listCount,
              { color: voiceprint?.enrolled ? colors.success : colors.textLight },
            ]}
          >
            {voiceprint?.enrolled ? "已录入" : "去录入"}
          </Text>
          <Ionicons name="chevron-forward" size={18} color={colors.textLight} />
        </TouchableOpacity>
      </View>

      {enrolling && (
        <View style={styles.enrollTipBox}>
          <Text style={styles.enrollTipText}>
            请用自然语速朗读：“今天天气不错，我正在测试我的全天候对话助手，希望能准确记录我的工作思路和待办事项。”
          </Text>
        </View>
      )}

      {/* Main Liquid Glass Recorder Hero Card */}
      <LiquidGlass radius={28} intensity={70} style={styles.heroGlass}>
        <View style={styles.heroInner}>
          <TouchableOpacity
            activeOpacity={0.85}
            onPress={handleMainToggle}
            style={[
              styles.recordCircle,
              isLive
                ? styles.recordCircleActive
                : recorderState.isPrivacyPaused
                ? styles.recordCirclePaused
                : styles.recordCircleIdle,
            ]}
          >
            <Ionicons
              name={recorderState.isRecording ? "stop" : "mic"}
              size={34}
              color={
                isLive
                  ? colors.danger
                  : recorderState.isPrivacyPaused
                  ? colors.warning
                  : colors.primary
              }
            />
          </TouchableOpacity>

          <Text style={styles.heroTitle}>
            {recorderState.isPrivacyPaused
              ? "隐私暂停中"
              : isLive
              ? "全天候后台采集中"
              : "开启全天候对话采集"}
          </Text>
          <Text style={styles.heroSub}>{recorderState.lastStatusText}</Text>

          {/* Live dB Meter */}
          <View style={styles.meterWrap}>
            <View style={styles.meterMeta}>
              <Text style={styles.meterText}>
                {recorderState.isVoiceActive ? "检测到人声" : "静音自动过滤"}
              </Text>
              <Text style={styles.meterText}>
                {recorderState.meteringDb} dB · {recorderState.chunkElapsedSec}s
              </Text>
            </View>
            <View style={styles.meterTrack}>
              <View
                style={[
                  styles.meterFill,
                  {
                    width: `${Math.round(normalizedLevel * 100)}%`,
                    backgroundColor: recorderState.isVoiceActive
                      ? colors.success
                      : colors.primary,
                  },
                ]}
              />
            </View>
          </View>

          {isLive && (
            <TouchableOpacity
              activeOpacity={0.85}
              style={styles.checkpointBtn}
              disabled={checkpointLoading || recorderState.isProcessingQueue}
              onPress={handleCheckpoint}
            >
              {checkpointLoading || recorderState.isProcessingQueue ? (
                <ActivityIndicator size="small" color={colors.primary} />
              ) : (
                <Ionicons name="sparkles-outline" size={16} color={colors.primary} />
              )}
              <Text style={styles.checkpointBtnText}>
                {recorderState.isProcessingQueue
                  ? "正在切片转写中..."
                  : "整理已录对话（保持继续录）"}
              </Text>
            </TouchableOpacity>
          )}

          <View style={styles.pillRow}>
            <TouchableOpacity
              style={styles.pillBtn}
              disabled={!recorderState.isRecording}
              onPress={onTogglePrivacy}
            >
              <Text style={styles.pillBtnText}>
                {recorderState.isPrivacyPaused ? "恢复采集" : "隐私暂停"}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.pillBtn, styles.pillBtnDanger]}
              disabled={undoLoading}
              onPress={handleUndoLast5Min}
            >
              {undoLoading ? (
                <ActivityIndicator size="small" color={colors.danger} />
              ) : (
                <Text style={[styles.pillBtnText, { color: colors.danger }]}>
                  撤回最近 5 分钟
                </Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </LiquidGlass>

      <Text style={styles.footerNote}>
        {recorderState.nextAutoReviewAt
          ? `自动复盘已开启（每 ${settings.autoReviewIntervalHours}h，下次 ${recorderState.nextAutoReviewAt}，支持锁屏后台持续采集）`
          : `每 ${settings.autoReviewIntervalHours} 小时自动复盘 · 已分析 ${recorderState.uploadedCount} 段 · 原始音频阅后即焚`}
      </Text>

      <TouchableOpacity
        activeOpacity={0.75}
        onPress={() => setShowLogs((v) => !v)}
        style={styles.logToggleBtn}
      >
        <Ionicons
          name="terminal-outline"
          size={14}
          color={colors.textMuted}
        />
        <Text style={styles.logToggleText}>
          {showLogs
            ? "收起录音引擎运行日志"
            : `查看录音引擎运行日志 (${recorderState.logs.length})`}
        </Text>
      </TouchableOpacity>

      {showLogs && (
        <View style={styles.logBox}>
          {recorderState.logs.length === 0 ? (
            <Text style={styles.logLine}>暂无运行日志，开启录音后实时记录。</Text>
          ) : (
            recorderState.logs.map((line, idx) => (
              <Text key={idx} style={styles.logLine}>
                {line}
              </Text>
            ))
          )}
        </View>
      )}
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  content: { paddingBottom: 175 },
  listGroup: {
    marginHorizontal: 20,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: colors.hairline,
    marginBottom: 20,
  },
  listRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 14,
    gap: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.hairline,
  },
  listLabel: {
    flex: 1,
    fontSize: 17,
    fontWeight: "500",
    color: colors.text,
  },
  listCount: {
    fontSize: 15,
    color: colors.textMuted,
    marginRight: 2,
  },
  enrollTipBox: {
    marginHorizontal: 20,
    marginBottom: 16,
    padding: 14,
    borderRadius: 16,
    backgroundColor: colors.primarySoft,
  },
  enrollTipText: {
    fontSize: 13,
    color: colors.primary,
    lineHeight: 20,
    fontWeight: "500",
  },
  heroGlass: {
    marginHorizontal: 20,
  },
  heroInner: {
    padding: 22,
    alignItems: "center",
  },
  recordCircle: {
    width: 84,
    height: 84,
    borderRadius: 42,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 14,
  },
  recordCircleIdle: { backgroundColor: colors.primarySoft },
  recordCircleActive: { backgroundColor: colors.dangerSoft },
  recordCirclePaused: { backgroundColor: colors.warningSoft },
  heroTitle: { fontSize: 18, fontWeight: "700", color: colors.text },
  heroSub: {
    fontSize: 13,
    color: colors.textMuted,
    marginTop: 4,
    textAlign: "center",
  },
  meterWrap: { width: "100%", marginTop: 18 },
  meterMeta: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 6,
  },
  meterText: { fontSize: 12, color: colors.textMuted },
  meterTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.bgSubtle,
    overflow: "hidden",
  },
  meterFill: { height: 6, borderRadius: 3 },
  pillRow: {
    flexDirection: "row",
    gap: 10,
    width: "100%",
    marginTop: 14,
  },
  checkpointBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    width: "100%",
    marginTop: 14,
    paddingVertical: 11,
    borderRadius: 18,
    backgroundColor: colors.primarySoft,
  },
  checkpointBtnText: {
    fontSize: 13,
    fontWeight: "700",
    color: colors.primary,
  },
  pillBtn: {
    flex: 1,
    paddingVertical: 11,
    borderRadius: 18,
    backgroundColor: colors.bgSubtle,
    alignItems: "center",
  },
  pillBtnDanger: {
    backgroundColor: colors.dangerSoft,
  },
  pillBtnText: { fontSize: 13, fontWeight: "600", color: colors.text },
  footerNote: {
    fontSize: 12,
    color: colors.textLight,
    textAlign: "center",
    marginTop: 16,
  },
  logToggleBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    marginTop: 12,
    paddingVertical: 6,
  },
  logToggleText: {
    fontSize: 12,
    color: colors.textMuted,
    fontWeight: "500",
  },
  logBox: {
    marginHorizontal: 20,
    marginTop: 8,
    padding: 12,
    borderRadius: 16,
    backgroundColor: colors.bgSubtle,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    gap: 4,
  },
  logLine: {
    fontSize: 11,
    color: colors.textMuted,
    lineHeight: 17,
  },
});
