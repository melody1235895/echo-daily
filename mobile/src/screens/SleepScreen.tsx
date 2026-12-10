import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  RefreshControl,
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
  type AudioStream,
} from "expo-audio";
import { Ionicons } from "@expo/vector-icons";
import { colors } from "../theme";
import { AppSettings, SleepSession } from "../types";
import {
  endSleepSessionApi,
  logManualSleepApi,
  startSleepSessionApi,
  uploadSleepSoundClipApi,
} from "../services/api";
import {
  computeRmsDbFromInt16,
  safeDeleteLocalAudio,
} from "../services/recorder";
import { GlassHeader } from "../components/GlassHeader";
import { LiquidGlass } from "../components/LiquidGlass";

interface Props {
  settings: AppSettings;
  sessions: SleepSession[];
  refreshing: boolean;
  isDaytimeRecording: boolean;
  voiceprintEnrolled: boolean;
  onRefresh: () => void;
  onSessionUpdated: (session: SleepSession) => void;
  onStopDaytimeRecording: () => Promise<void>;
  onOpenSettings: () => void;
}

function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  if (h <= 0) return `${m} 分钟`;
  return `${h} 小时 ${m} 分钟`;
}

function formatTimer(sec: number): string {
  const h = String(Math.floor(sec / 3600)).padStart(2, "0");
  const m = String(Math.floor((sec % 3600) / 60)).padStart(2, "0");
  const s = String(sec % 60).padStart(2, "0");
  return `${h}:${m}:${s}`;
}

export const SleepScreen: React.FC<Props> = ({
  settings,
  sessions,
  refreshing,
  isDaytimeRecording,
  voiceprintEnrolled,
  onRefresh,
  onSessionUpdated,
  onStopDaytimeRecording,
  onOpenSettings,
}) => {
  const uniqueSessions = Array.from(
    new Map(sessions.map((s) => [s.id, s])).values()
  );
  const activeSession =
    uniqueSessions.find((s) => s.status === "sleeping") || null;

  const [isMonitoring, setIsMonitoring] = useState(Boolean(activeSession));
  const [elapsedSec, setElapsedSec] = useState(0);
  const [liveDb, setLiveDb] = useState(-60);
  const [loading, setLoading] = useState(false);

  const streamRef = useRef<AudioStream | null>(null);
  const bufferSubRef = useRef<{ remove: () => void } | null>(null);
  const isFileWritingRef = useRef(false);
  const sliceStartMsRef = useRef(0);
  const lastUiMsRef = useRef(0);
  const dbSamplesRef = useRef<number[]>([]);
  const loudStreakRef = useRef(0);
  const lastCaptureTsRef = useRef(0);
  const capturingEventRef = useRef(false);
  const activeIdRef = useRef<number | null>(activeSession?.id ?? null);

  useEffect(() => {
    activeIdRef.current = activeSession?.id ?? null;
    if (activeSession) {
      setIsMonitoring(true);
    }
  }, [activeSession?.id]);

  // Live elapsed timer while sleeping
  useEffect(() => {
    if (!activeSession) {
      setElapsedSec(0);
      return;
    }
    const tick = () => {
      const startMs = new Date(activeSession.started_at).getTime();
      setElapsedSec(Math.max(0, Math.floor((Date.now() - startMs) / 1000)));
    };
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [activeSession]);

  const stopAcousticMonitor = async () => {
    if (bufferSubRef.current) {
      bufferSubRef.current.remove();
      bufferSubRef.current = null;
    }
    const stream = streamRef.current;
    streamRef.current = null;
    if (stream) {
      if (isFileWritingRef.current) {
        isFileWritingRef.current = false;
        try {
          const res = await stream.stopFileRecordingAsync();
          safeDeleteLocalAudio(res.uri);
        } catch {
          // ignore
        }
      }
      try {
        stream.stop();
      } catch {
        // ignore
      }
    }
  };

  useEffect(() => {
    return () => {
      stopAcousticMonitor();
    };
  }, []);

  const startAcousticMonitor = async (sessionId: number) => {
    await stopAcousticMonitor();
    const perm = await requestRecordingPermissionsAsync();
    if (!perm.granted) {
      throw new Error("未获得麦克风权限，无法监测夜间鼾声/梦话。");
    }
    await setAudioModeAsync({
      allowsRecording: true,
      allowsBackgroundRecording: true,
      playsInSilentMode: true,
      shouldPlayInBackground: true,
      interruptionMode: "doNotMix",
    });

    const stream = new AudioModule.AudioStream({
      sampleRate: 16000,
      channels: 1,
      encoding: "int16",
    });

    bufferSubRef.current = stream.addListener("audioStreamBuffer", (buf) => {
      if (
        !isFileWritingRef.current ||
        capturingEventRef.current ||
        activeIdRef.current !== sessionId
      ) {
        return;
      }

      const db = computeRmsDbFromInt16(buf.data);
      const now = Date.now();

      if (now - lastUiMsRef.current >= 800) {
        lastUiMsRef.current = now;
        setLiveDb(db);
        dbSamplesRef.current.push(db);
        if (dbSamplesRef.current.length > 300) {
          dbSamplesRef.current.shift();
        }
      }

      // Detect nocturnal sound spikes (>=-38 dBFS sustained ~1.5s = 15 frames, 45s cooldown)
      if (db >= -38) {
        loudStreakRef.current += 1;
      } else {
        loudStreakRef.current = 0;
      }

      const hitEvent =
        loudStreakRef.current >= 12 && now - lastCaptureTsRef.current >= 45000;
      const hitRecycle = now - sliceStartMsRef.current >= 45000;

      if (hitEvent || hitRecycle) {
        capturingEventRef.current = true;
        loudStreakRef.current = 0;
        isFileWritingRef.current = false;

        (async () => {
          try {
            const res = await stream.stopFileRecordingAsync();
            if (activeIdRef.current === sessionId && stream.isStreaming) {
              sliceStartMsRef.current = Date.now();
              await stream.startFileRecordingAsync({
                format: "wav",
                directory: "cache",
              });
              isFileWritingRef.current = true;
            }

            if (
              hitEvent &&
              res.uri &&
              res.size >= 2000 &&
              activeIdRef.current === sessionId
            ) {
              lastCaptureTsRef.current = now;
              try {
                const updated = await uploadSleepSoundClipApi(
                  settings,
                  sessionId,
                  res.uri,
                  db >= -28 ? "梦话" : "鼾声",
                  db
                );
                onSessionUpdated(updated);
              } catch {
                // stay resilient overnight
              } finally {
                safeDeleteLocalAudio(res.uri);
              }
            } else {
              // Silent 45s rolling window: immediately delete without uploading (0 cost!)
              safeDeleteLocalAudio(res.uri);
            }
          } catch {
            // stay resilient
          } finally {
            capturingEventRef.current = false;
          }
        })();
      }
    });

    await stream.start();
    streamRef.current = stream;
    sliceStartMsRef.current = Date.now();
    await stream.startFileRecordingAsync({ format: "wav", directory: "cache" });
    isFileWritingRef.current = true;
  };

  const handleStartSleep = async () => {
    if (loading) return;
    setLoading(true);
    try {
      if (isDaytimeRecording) {
        await onStopDaytimeRecording();
      }
      dbSamplesRef.current = [];
      const session = await startSleepSessionApi(settings);
      activeIdRef.current = session.id;
      onSessionUpdated(session);
      setIsMonitoring(true);
      await startAcousticMonitor(session.id);
    } catch (err) {
      Alert.alert("开启睡眠记录失败", (err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const handleWakeUp = async () => {
    if (!activeSession || loading) return;
    setLoading(true);
    try {
      await stopAcousticMonitor();
      const samples = dbSamplesRef.current;
      const avgDb =
        samples.length > 0
          ? samples.reduce((a, b) => a + b, 0) / samples.length
          : -56;
      const finished = await endSleepSessionApi(
        settings,
        activeSession.id,
        avgDb
      );
      activeIdRef.current = null;
      setIsMonitoring(false);
      onSessionUpdated(finished);
      Alert.alert("早安！睡眠报告已生成", finished.ai_summary);
    } catch (err) {
      Alert.alert("结束睡眠失败", (err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const handleManualLog = async (hours: number) => {
    setLoading(true);
    try {
      const created = await logManualSleepApi(
        settings,
        hours * 60,
        "快捷补录睡眠"
      );
      onSessionUpdated(created);
      Alert.alert("已记录", `已补录 ${hours} 小时睡眠并生成评分。`);
    } catch (err) {
      Alert.alert("补录失败", (err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const completedSessions = uniqueSessions.filter(
    (s) => s.status === "completed"
  );

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={onRefresh}
          tintColor={colors.primary}
        />
      }
    >
      <GlassHeader
        title="睡眠"
        voiceprintEnrolled={voiceprintEnrolled}
        onAvatarPress={onOpenSettings}
        actions={[{ icon: "refresh-outline", onPress: onRefresh }]}
      />

      <Text style={styles.subtitle}>
        低功耗环境声监测 · 自动捕捉夜间鼾声与梦话（静音片段不上传）
      </Text>

      {/* Main Sleep Hero Liquid Glass Card */}
      <LiquidGlass radius={28} intensity={72} style={styles.heroGlass}>
        <View style={styles.heroInner}>
          <View
            style={[
              styles.moonCircle,
              isMonitoring ? styles.moonCircleActive : styles.moonCircleIdle,
            ]}
          >
            <Ionicons
              name={isMonitoring ? "moon" : "bed-outline"}
              size={36}
              color={isMonitoring ? "#5856D6" : colors.primary}
            />
          </View>

          {activeSession ? (
            <>
              <Text style={styles.timerText}>{formatTimer(elapsedSec)}</Text>
              <Text style={styles.heroSub}>
                卧室音量 {liveDb} dB · 鼾声 {activeSession.snore_count} 次 · 梦话{" "}
                {activeSession.sleep_talk_count} 次
              </Text>
              <TouchableOpacity
                style={[styles.mainBtn, styles.wakeBtn]}
                disabled={loading}
                onPress={handleWakeUp}
              >
                {loading ? (
                  <ActivityIndicator color="#FFF" />
                ) : (
                  <Text style={styles.mainBtnText}>起床 · 生成睡眠报告</Text>
                )}
              </TouchableOpacity>
            </>
          ) : (
            <>
              <Text style={styles.heroTitle}>准备入睡了吗？</Text>
              <Text style={styles.heroSub}>
                开启后手机放床头即可，安静时零流量消耗，仅捕捉明显鼾声/梦话并阅后即焚。
              </Text>
              <TouchableOpacity
                style={styles.mainBtn}
                disabled={loading}
                onPress={handleStartSleep}
              >
                {loading ? (
                  <ActivityIndicator color="#FFF" />
                ) : (
                  <Text style={styles.mainBtnText}>开始记录睡眠</Text>
                )}
              </TouchableOpacity>
            </>
          )}
        </View>
      </LiquidGlass>

      {/* Quick Manual Sleep Log */}
      {!activeSession && (
        <View style={styles.manualBox}>
          <Text style={styles.manualLabel}>昨晚忘开了？快捷补录时长：</Text>
          <View style={styles.manualRow}>
            {[6, 7, 7.5, 8].map((h) => (
              <TouchableOpacity
                key={h}
                style={styles.manualChip}
                disabled={loading}
                onPress={() => handleManualLog(h)}
              >
                <Text style={styles.manualChipText}>{h} 小时</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>
      )}

      {/* Sleep History */}
      <Text style={styles.sectionTitle}>
        睡眠记录 ({completedSessions.length})
      </Text>

      {completedSessions.length === 0 ? (
        <LiquidGlass radius={22} style={styles.cardGlass}>
          <View style={styles.cardInner}>
            <Text style={styles.emptyText}>
              暂无已完成的睡眠记录。今晚睡前点击「开始记录睡眠」，明天起床即可看到睡眠评分与梦话/鼾声报告。
            </Text>
          </View>
        </LiquidGlass>
      ) : (
        completedSessions.map((s) => (
          <LiquidGlass
            key={s.id}
            radius={22}
            intensity={65}
            style={styles.cardGlass}
          >
            <View style={styles.cardInner}>
              <View style={styles.cardTop}>
                <View>
                  <Text style={styles.dateLabel}>{s.date_str}</Text>
                  <Text style={styles.durationText}>
                    {formatDuration(s.duration_minutes)}
                  </Text>
                </View>
                <View style={styles.scoreBadge}>
                  <Text style={styles.scoreNum}>{s.sleep_score}</Text>
                  <Text style={styles.scoreUnit}>分</Text>
                </View>
              </View>

              <View style={styles.metricRow}>
                <Text style={styles.metricPill}>
                  安静深睡 {Math.round(s.deep_ratio * 100)}%
                </Text>
                <Text style={styles.metricPill}>鼾声 {s.snore_count} 次</Text>
                <Text style={styles.metricPill}>
                  梦话 {s.sleep_talk_count} 次
                </Text>
              </View>

              <Text style={styles.summaryText}>{s.ai_summary}</Text>
              {s.ai_advice ? (
                <Text style={styles.adviceText}>🌙 {s.ai_advice}</Text>
              ) : null}

              {s.events.length > 0 && (
                <View style={styles.eventsBox}>
                  <Text style={styles.eventsTitle}>夜间声响捕捉</Text>
                  {s.events.slice(0, 5).map((ev, idx) => (
                    <Text key={idx} style={styles.eventItem}>
                      • {ev.time} [{ev.event_type} {ev.peak_db}dB]{" "}
                      {ev.transcript || ""}
                    </Text>
                  ))}
                </View>
              )}
            </View>
          </LiquidGlass>
        ))
      )}
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  content: { paddingBottom: 175 },
  subtitle: {
    fontSize: 13,
    color: colors.textMuted,
    paddingHorizontal: 20,
    marginBottom: 14,
  },
  heroGlass: { marginHorizontal: 20, marginBottom: 16 },
  heroInner: { padding: 24, alignItems: "center" },
  moonCircle: {
    width: 82,
    height: 82,
    borderRadius: 41,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 14,
  },
  moonCircleIdle: { backgroundColor: colors.primarySoft },
  moonCircleActive: { backgroundColor: "rgba(88, 86, 214, 0.14)" },
  timerText: {
    fontSize: 34,
    fontWeight: "800",
    color: colors.text,
    fontVariant: ["tabular-nums"],
  },
  heroTitle: { fontSize: 19, fontWeight: "700", color: colors.text },
  heroSub: {
    fontSize: 13,
    color: colors.textMuted,
    marginTop: 6,
    textAlign: "center",
    lineHeight: 19,
  },
  mainBtn: {
    marginTop: 18,
    width: "100%",
    paddingVertical: 14,
    borderRadius: 20,
    backgroundColor: "#5856D6",
    alignItems: "center",
  },
  wakeBtn: { backgroundColor: colors.warning },
  mainBtnText: { color: "#FFF", fontSize: 15, fontWeight: "700" },
  manualBox: { paddingHorizontal: 20, marginBottom: 18 },
  manualLabel: {
    fontSize: 12,
    color: colors.textMuted,
    marginBottom: 8,
  },
  manualRow: { flexDirection: "row", gap: 8 },
  manualChip: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: 14,
    backgroundColor: colors.bgSubtle,
    alignItems: "center",
  },
  manualChipText: { fontSize: 13, fontWeight: "600", color: colors.text },
  sectionTitle: {
    fontSize: 14,
    fontWeight: "700",
    color: colors.textMuted,
    paddingHorizontal: 20,
    marginBottom: 10,
  },
  cardGlass: { marginHorizontal: 20, marginBottom: 14 },
  cardInner: { padding: 16 },
  emptyText: {
    fontSize: 13,
    color: colors.textMuted,
    lineHeight: 20,
    textAlign: "center",
  },
  cardTop: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 10,
  },
  dateLabel: { fontSize: 12, color: colors.textMuted },
  durationText: { fontSize: 18, fontWeight: "700", color: colors.text, marginTop: 2 },
  scoreBadge: {
    flexDirection: "row",
    alignItems: "baseline",
    backgroundColor: "rgba(88, 86, 214, 0.12)",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 14,
  },
  scoreNum: { fontSize: 22, fontWeight: "800", color: "#5856D6" },
  scoreUnit: { fontSize: 12, fontWeight: "600", color: "#5856D6", marginLeft: 2 },
  metricRow: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 10 },
  metricPill: {
    fontSize: 11,
    fontWeight: "600",
    color: colors.textMuted,
    backgroundColor: colors.bgSubtle,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 10,
    overflow: "hidden",
  },
  summaryText: { fontSize: 14, color: colors.text, lineHeight: 21 },
  adviceText: {
    marginTop: 8,
    fontSize: 12,
    color: "#4338CA",
    backgroundColor: "rgba(88, 86, 214, 0.08)",
    padding: 10,
    borderRadius: 12,
    lineHeight: 18,
  },
  eventsBox: {
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.hairline,
  },
  eventsTitle: {
    fontSize: 12,
    fontWeight: "600",
    color: colors.textMuted,
    marginBottom: 6,
  },
  eventItem: { fontSize: 12, color: colors.text, lineHeight: 18 },
});
