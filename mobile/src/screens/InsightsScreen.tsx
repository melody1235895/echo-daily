import React, { useState } from "react";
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
import { colors } from "../theme";
import { AppSettings, DailyReport } from "../types";
import { generateDailyReport } from "../services/api";
import { GlassHeader } from "../components/GlassHeader";
import { LiquidGlass } from "../components/LiquidGlass";

interface Props {
  settings: AppSettings;
  report: DailyReport | null;
  refreshing: boolean;
  voiceprintEnrolled: boolean;
  onRefresh: () => void;
  onReportGenerated: (r: DailyReport) => void;
  onOpenChat: () => void;
  onOpenSettings: () => void;
}

export const InsightsScreen: React.FC<Props> = ({
  settings,
  report,
  refreshing,
  voiceprintEnrolled,
  onRefresh,
  onReportGenerated,
  onOpenChat,
  onOpenSettings,
}) => {
  const [generating, setGenerating] = useState(false);

  const handleGenerate = async () => {
    setGenerating(true);
    try {
      const next = await generateDailyReport(settings);
      onReportGenerated(next);
    } catch (err) {
      Alert.alert("生成复盘失败", (err as Error).message);
    } finally {
      setGenerating(false);
    }
  };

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
        title="复盘"
        voiceprintEnrolled={voiceprintEnrolled}
        onAvatarPress={onOpenSettings}
        actions={[
          {
            icon: "chatbubble-ellipses-outline",
            onPress: onOpenChat,
            color: colors.primary,
          },
          { icon: "refresh-outline", onPress: onRefresh },
        ]}
      />

      <View style={styles.segmentSwitch}>
        <View style={[styles.switchBtn, styles.switchBtnActive]}>
          <Text style={[styles.switchText, styles.switchTextActive]}>
            每日复盘报告
          </Text>
        </View>
        <TouchableOpacity style={styles.switchBtn} onPress={onOpenChat}>
          <Text style={styles.switchText}>DeepSeek 对话窗口</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.subRow}>
        <Text style={styles.subtitle}>
          每 {settings.autoReviewIntervalHours} 小时自动云端复盘 · 无需停止录音
        </Text>
        <TouchableOpacity
          style={styles.genPill}
          disabled={generating}
          onPress={handleGenerate}
        >
          {generating ? (
            <ActivityIndicator size="small" color="#FFF" />
          ) : (
            <Text style={styles.genPillText}>
              {report ? "刷新复盘" : "生成复盘"}
            </Text>
          )}
        </TouchableOpacity>
      </View>

      {!report ? (
        <LiquidGlass radius={22} style={styles.cardGlass}>
          <View style={styles.cardInner}>
            <Text style={styles.emptyText}>
              今日复盘尚未生成。点击右上角「生成复盘」，Agent 会汇总全天对话并生成沟通分析与改进建议。
            </Text>
          </View>
        </LiquidGlass>
      ) : (
        <>
          {/* KPI Row */}
          <View style={styles.kpiRow}>
            <LiquidGlass radius={20} style={{ flex: 1 }}>
              <View style={styles.kpiInner}>
                <Text style={styles.kpiNum}>
                  {Math.round(report.avg_my_speaking_ratio * 100)}%
                </Text>
                <Text style={styles.kpiLabel}>我的发言占比</Text>
              </View>
            </LiquidGlass>
            <LiquidGlass radius={20} style={{ flex: 1 }}>
              <View style={styles.kpiInner}>
                <Text style={styles.kpiNum}>
                  {report.avg_mood_score >= 0
                    ? `+${report.avg_mood_score.toFixed(2)}`
                    : report.avg_mood_score.toFixed(2)}
                </Text>
                <Text style={styles.kpiLabel}>平均情绪指数</Text>
              </View>
            </LiquidGlass>
            <LiquidGlass radius={20} style={{ flex: 1 }}>
              <View style={styles.kpiInner}>
                <Text style={styles.kpiNum}>{report.segment_count}</Text>
                <Text style={styles.kpiLabel}>有效对话段</Text>
              </View>
            </LiquidGlass>
          </View>

          {/* Summary */}
          <LiquidGlass radius={22} style={styles.cardGlass}>
            <View style={styles.cardInner}>
              <Text style={styles.cardTitle}>全天总结</Text>
              <Text style={styles.bodyText}>{report.executive_summary}</Text>
              {report.top_topics.length > 0 && (
                <View style={styles.tagWrap}>
                  {report.top_topics.map((t, i) => (
                    <View key={i} style={styles.tag}>
                      <Text style={styles.tagText}>#{t}</Text>
                    </View>
                  ))}
                </View>
              )}
            </View>
          </LiquidGlass>

          {/* Mood Timeline */}
          {report.mood_timeline.length > 0 && (
            <LiquidGlass radius={22} style={styles.cardGlass}>
              <View style={styles.cardInner}>
                <Text style={styles.cardTitle}>今日情绪轨迹</Text>
                {report.mood_timeline.map((pt) => {
                  const pct = Math.round(((pt.mood_score + 1) / 2) * 100);
                  return (
                    <View key={pt.segment_id} style={styles.moodRow}>
                      <Text style={styles.moodTime}>{pt.time}</Text>
                      <View style={styles.moodBarTrack}>
                        <View
                          style={[
                            styles.moodBarFill,
                            {
                              width: `${pct}%`,
                              backgroundColor:
                                pt.mood_score >= 0.2
                                  ? colors.success
                                  : pt.mood_score <= -0.2
                                  ? colors.danger
                                  : colors.primary,
                            },
                          ]}
                        />
                      </View>
                      <Text style={styles.moodLabel}>{pt.mood_label}</Text>
                    </View>
                  );
                })}
              </View>
            </LiquidGlass>
          )}

          {/* Decisions */}
          {report.key_decisions.length > 0 && (
            <LiquidGlass radius={22} style={styles.cardGlass}>
              <View style={styles.cardInner}>
                <Text style={styles.cardTitle}>关键决策与共识</Text>
                {report.key_decisions.map((d, i) => (
                  <Text key={i} style={styles.bullet}>
                    • {d}
                  </Text>
                ))}
              </View>
            </LiquidGlass>
          )}

          {/* Strengths & Suggestions */}
          <LiquidGlass radius={22} style={styles.cardGlass}>
            <View style={styles.cardInner}>
              <Text style={[styles.cardTitle, { color: colors.success }]}>
                沟通亮点
              </Text>
              {report.communication_strengths.map((s, i) => (
                <Text key={i} style={styles.bullet}>
                  ✓ {s}
                </Text>
              ))}

              <Text
                style={[
                  styles.cardTitle,
                  { color: colors.warning, marginTop: 14 },
                ]}
              >
                明日优化建议
              </Text>
              {report.improvement_suggestions.map((s, i) => (
                <Text key={i} style={styles.bullet}>
                  → {s}
                </Text>
              ))}
            </View>
          </LiquidGlass>
        </>
      )}
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  content: { paddingBottom: 175 },
  segmentSwitch: {
    flexDirection: "row",
    marginHorizontal: 20,
    marginBottom: 12,
    backgroundColor: colors.bgSubtle,
    borderRadius: 16,
    padding: 3,
  },
  switchBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 13,
    alignItems: "center",
  },
  switchBtnActive: {
    backgroundColor: "#FFFFFF",
    shadowColor: "#0F172A",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.06,
    shadowRadius: 6,
  },
  switchText: { fontSize: 13, fontWeight: "600", color: colors.textMuted },
  switchTextActive: { color: colors.primary },
  subRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 20,
    marginBottom: 14,
  },
  subtitle: { fontSize: 13, color: colors.textMuted },
  genPill: {
    backgroundColor: colors.primary,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 16,
  },
  genPillText: { color: "#FFF", fontSize: 12, fontWeight: "700" },
  kpiRow: {
    flexDirection: "row",
    gap: 10,
    marginHorizontal: 20,
    marginBottom: 14,
  },
  kpiInner: { padding: 14, alignItems: "center" },
  kpiNum: { fontSize: 20, fontWeight: "800", color: colors.text },
  kpiLabel: { fontSize: 11, color: colors.textMuted, marginTop: 4 },
  cardGlass: { marginHorizontal: 20, marginBottom: 14 },
  cardInner: { padding: 16 },
  cardTitle: {
    fontSize: 15,
    fontWeight: "700",
    color: colors.text,
    marginBottom: 8,
  },
  bodyText: { fontSize: 14, color: colors.text, lineHeight: 22 },
  emptyText: { fontSize: 14, color: colors.textMuted, lineHeight: 22 },
  tagWrap: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 12 },
  tag: {
    backgroundColor: colors.primarySoft,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
  },
  tagText: { color: colors.primary, fontSize: 12, fontWeight: "600" },
  moodRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginBottom: 8,
  },
  moodTime: { width: 44, fontSize: 12, color: colors.textMuted },
  moodBarTrack: {
    flex: 1,
    height: 8,
    backgroundColor: colors.bgSubtle,
    borderRadius: 4,
    overflow: "hidden",
  },
  moodBarFill: { height: 8, borderRadius: 4 },
  moodLabel: {
    width: 60,
    fontSize: 12,
    color: colors.text,
    textAlign: "right",
  },
  bullet: {
    fontSize: 13,
    color: colors.text,
    lineHeight: 21,
    marginBottom: 6,
  },
});
