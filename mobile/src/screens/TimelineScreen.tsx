import React, { useState } from "react";
import {
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { colors } from "../theme";
import { ConversationSegment } from "../types";
import { GlassHeader } from "../components/GlassHeader";
import { LiquidGlass } from "../components/LiquidGlass";

interface Props {
  segments: ConversationSegment[];
  pendingTodoCount: number;
  refreshing: boolean;
  voiceprintEnrolled: boolean;
  onRefresh: () => void;
  onSwitchToTodos: () => void;
  onOpenSettings: () => void;
}

export const TimelineScreen: React.FC<Props> = ({
  segments,
  pendingTodoCount,
  refreshing,
  voiceprintEnrolled,
  onRefresh,
  onSwitchToTodos,
  onOpenSettings,
}) => {
  const [expandedId, setExpandedId] = useState<number | null>(null);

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
        title="记录"
        voiceprintEnrolled={voiceprintEnrolled}
        onAvatarPress={onOpenSettings}
        actions={[{ icon: "refresh-outline", onPress: onRefresh }]}
      />

      <View style={styles.segmentSwitch}>
        <View style={[styles.switchBtn, styles.switchBtnActive]}>
          <Text style={[styles.switchText, styles.switchTextActive]}>
            对话时间线 ({segments.length})
          </Text>
        </View>
        <TouchableOpacity
          style={styles.switchBtn}
          onPress={onSwitchToTodos}
        >
          <Text style={styles.switchText}>
            待办清单 ({pendingTodoCount})
          </Text>
        </TouchableOpacity>
      </View>

      <Text style={styles.subtitle}>
        共 {segments.length} 段有效对话（按时间倒序保存）· 原始音频均已阅后即焚
      </Text>

      {segments.length === 0 ? (
        <LiquidGlass radius={22} style={styles.emptyGlass}>
          <View style={styles.emptyInner}>
            <Ionicons name="mic-outline" size={28} color={colors.textLight} />
            <Text style={styles.emptyText}>
              今天还没有录到有效对话。点击底部悬浮栏的播放按钮即可开始后台采集。
            </Text>
          </View>
        </LiquidGlass>
      ) : (
        segments.map((seg) => {
          const isOpen = expandedId === seg.id;
          const startedDt = new Date(seg.started_at);
          const nowDt = new Date();
          const isToday =
            startedDt.getFullYear() === nowDt.getFullYear() &&
            startedDt.getMonth() === nowDt.getMonth() &&
            startedDt.getDate() === nowDt.getDate();
          const hhmm = startedDt.toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
          });
          const timeLabel = isToday
            ? hhmm
            : `${String(startedDt.getMonth() + 1).padStart(2, "0")}-${String(
                startedDt.getDate()
              ).padStart(2, "0")} ${hhmm}`;
          const durSec = Math.max(1, Math.round(seg.duration_sec || 0));
          const durLabel =
            durSec >= 60
              ? `${Math.floor(durSec / 60)}分${durSec % 60}秒`
              : `${durSec}秒`;
          const myPct = Math.round(seg.my_speaking_ratio * 100);

          return (
            <LiquidGlass
              key={seg.id}
              radius={22}
              intensity={65}
              style={styles.cardGlass}
            >
              <TouchableOpacity
                activeOpacity={0.85}
                onPress={() => setExpandedId(isOpen ? null : seg.id)}
                style={styles.cardInner}
              >
                <View style={styles.cardTop}>
                  <Text style={styles.time}>
                    {timeLabel} · {durLabel}
                  </Text>
                  <View style={styles.pillRow}>
                    <View style={styles.pill}>
                      <Text style={styles.pillText}>{seg.mood_label}</Text>
                    </View>
                    <View style={styles.pill}>
                      <Text style={styles.pillText}>我发言 {myPct}%</Text>
                    </View>
                  </View>
                </View>

                <Text style={styles.summary}>{seg.summary}</Text>

                {seg.topics.length > 0 && (
                  <View style={styles.topicRow}>
                    {seg.topics.map((t, idx) => (
                      <Text key={idx} style={styles.topicTag}>
                        #{t}
                      </Text>
                    ))}
                  </View>
                )}

                {seg.communication_note ? (
                  <View style={styles.coachBox}>
                    <Ionicons
                      name="bulb-outline"
                      size={15}
                      color={colors.warning}
                      style={{ marginTop: 2 }}
                    />
                    <Text style={styles.coachNote}>{seg.communication_note}</Text>
                  </View>
                ) : null}

                {isOpen && seg.utterances.length > 0 && (
                  <View style={styles.transcriptBox}>
                    <Text style={styles.transcriptTitle}>
                      逐字对话记录（已区分说话人）
                    </Text>
                    {seg.utterances.map((u, idx) => {
                      const isMe = u.speaker === "我";
                      return (
                        <View key={idx} style={styles.utteranceRow}>
                          <Text
                            style={[
                              styles.speakerBadge,
                              isMe ? styles.speakerMe : styles.speakerOther,
                            ]}
                          >
                            {u.speaker}
                          </Text>
                          <Text style={styles.utteranceText}>
                            {u.text}{" "}
                            <Text style={styles.emotionInline}>
                              ({u.emotion})
                            </Text>
                          </Text>
                        </View>
                      );
                    })}
                  </View>
                )}

                <View style={styles.expandRow}>
                  <Text style={styles.expandHint}>
                    {isOpen
                      ? `收起完整逐字记录（共 ${seg.utterances.length} 句）`
                      : `展开完整逐字记录（共 ${seg.utterances.length} 句）`}
                  </Text>
                  <Ionicons
                    name={isOpen ? "chevron-up" : "chevron-down"}
                    size={14}
                    color={colors.textLight}
                  />
                </View>
              </TouchableOpacity>
            </LiquidGlass>
          );
        })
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
  subtitle: {
    fontSize: 13,
    color: colors.textMuted,
    paddingHorizontal: 20,
    marginBottom: 14,
  },
  emptyGlass: { marginHorizontal: 20 },
  emptyInner: { padding: 28, alignItems: "center", gap: 10 },
  emptyText: {
    color: colors.textMuted,
    fontSize: 14,
    lineHeight: 21,
    textAlign: "center",
  },
  cardGlass: { marginHorizontal: 20, marginBottom: 14 },
  cardInner: { padding: 16 },
  cardTop: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 8,
  },
  time: { fontSize: 14, fontWeight: "700", color: colors.primary },
  pillRow: { flexDirection: "row", gap: 6 },
  pill: {
    backgroundColor: colors.bgSubtle,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
  },
  pillText: { color: colors.textMuted, fontSize: 11, fontWeight: "600" },
  summary: { color: colors.text, fontSize: 15, lineHeight: 22 },
  topicRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10 },
  topicTag: { color: colors.primary, fontSize: 12, fontWeight: "600" },
  coachBox: {
    flexDirection: "row",
    gap: 6,
    marginTop: 10,
    padding: 10,
    borderRadius: 12,
    backgroundColor: colors.warningSoft,
  },
  coachNote: { flex: 1, fontSize: 13, color: "#B45309", lineHeight: 19 },
  transcriptBox: {
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.hairline,
  },
  transcriptTitle: {
    fontSize: 12,
    fontWeight: "600",
    color: colors.textMuted,
    marginBottom: 8,
  },
  utteranceRow: { flexDirection: "row", marginBottom: 8, gap: 8 },
  speakerBadge: {
    fontSize: 11,
    fontWeight: "700",
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 8,
    overflow: "hidden",
    alignSelf: "flex-start",
  },
  speakerMe: { backgroundColor: colors.primarySoft, color: colors.primary },
  speakerOther: { backgroundColor: colors.bgSubtle, color: colors.textMuted },
  utteranceText: { flex: 1, color: colors.text, fontSize: 13, lineHeight: 19 },
  emotionInline: { color: colors.textLight, fontSize: 11 },
  expandRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 4,
    marginTop: 8,
  },
  expandHint: { fontSize: 11, color: colors.textLight },
});
