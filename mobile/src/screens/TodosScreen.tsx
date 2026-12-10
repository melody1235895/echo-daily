import React from "react";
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
import { TodoItem } from "../types";
import { GlassHeader } from "../components/GlassHeader";
import { LiquidGlass } from "../components/LiquidGlass";

interface Props {
  todos: TodoItem[];
  segmentCount: number;
  refreshing: boolean;
  voiceprintEnrolled: boolean;
  onRefresh: () => void;
  onToggle: (todo: TodoItem) => void;
  onSwitchToTimeline: () => void;
  onOpenSettings: () => void;
}

export const TodosScreen: React.FC<Props> = ({
  todos,
  segmentCount,
  refreshing,
  voiceprintEnrolled,
  onRefresh,
  onToggle,
  onSwitchToTimeline,
  onOpenSettings,
}) => {
  const uniqueTodos = Array.from(
    new Map(todos.map((t) => [t.id, t])).values()
  );
  const pending = uniqueTodos.filter((t) => !t.completed);
  const done = uniqueTodos.filter((t) => t.completed);

  const renderItem = (item: TodoItem, isLast: boolean) => (
    <TouchableOpacity
      key={item.id}
      activeOpacity={0.75}
      onPress={() => onToggle(item)}
      style={[
        styles.row,
        item.completed && { opacity: 0.55 },
        isLast && { borderBottomWidth: 0 },
      ]}
    >
      <Ionicons
        name={item.completed ? "checkmark-circle" : "ellipse-outline"}
        size={24}
        color={item.completed ? colors.primary : colors.textLight}
        style={{ marginTop: 1 }}
      />
      <View style={{ flex: 1 }}>
        <Text
          style={[styles.todoTitle, item.completed && styles.todoTitleDone]}
        >
          {item.title}
        </Text>
        <View style={styles.metaRow}>
          <Text style={styles.metaText}>{item.owner}</Text>
          {item.due_hint ? (
            <Text style={styles.metaText}>· {item.due_hint}</Text>
          ) : null}
          <Text
            style={[
              styles.priorityBadge,
              item.priority === "high"
                ? styles.prioHigh
                : item.priority === "low"
                ? styles.prioLow
                : styles.prioMed,
            ]}
          >
            {item.priority === "high"
              ? "高优"
              : item.priority === "low"
              ? "低优"
              : "中优"}
          </Text>
        </View>
      </View>
    </TouchableOpacity>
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
        title="记录"
        voiceprintEnrolled={voiceprintEnrolled}
        onAvatarPress={onOpenSettings}
        actions={[{ icon: "refresh-outline", onPress: onRefresh }]}
      />

      <View style={styles.segmentSwitch}>
        <TouchableOpacity
          style={styles.switchBtn}
          onPress={onSwitchToTimeline}
        >
          <Text style={styles.switchText}>对话时间线 ({segmentCount})</Text>
        </TouchableOpacity>
        <View style={[styles.switchBtn, styles.switchBtnActive]}>
          <Text style={[styles.switchText, styles.switchTextActive]}>
            待办清单 ({pending.length})
          </Text>
        </View>
      </View>

      <Text style={styles.subtitle}>
        待完成 {pending.length} 项 · 已完成 {done.length} 项
      </Text>

      {todos.length === 0 ? (
        <LiquidGlass radius={22} style={styles.emptyGlass}>
          <View style={styles.emptyInner}>
            <Ionicons
              name="checkmark-done-outline"
              size={28}
              color={colors.textLight}
            />
            <Text style={styles.emptyText}>
              当你在对话中做出承诺或约定行动项时，Agent 会自动提取到这里并弹窗提醒。
            </Text>
          </View>
        </LiquidGlass>
      ) : (
        <>
          {pending.length > 0 && (
            <View style={styles.listGroup}>
              {pending.map((t, i) => renderItem(t, i === pending.length - 1))}
            </View>
          )}
          {done.length > 0 && (
            <>
              <Text style={styles.sectionLabel}>已完成</Text>
              <View style={styles.listGroup}>
                {done.map((t, i) => renderItem(t, i === done.length - 1))}
              </View>
            </>
          )}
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
  subtitle: {
    fontSize: 13,
    color: colors.textMuted,
    paddingHorizontal: 20,
    marginBottom: 14,
  },
  sectionLabel: {
    fontSize: 13,
    fontWeight: "600",
    color: colors.textMuted,
    paddingHorizontal: 20,
    marginTop: 18,
    marginBottom: 6,
  },
  emptyGlass: { marginHorizontal: 20 },
  emptyInner: { padding: 28, alignItems: "center", gap: 10 },
  emptyText: {
    color: colors.textMuted,
    fontSize: 14,
    lineHeight: 21,
    textAlign: "center",
  },
  listGroup: {
    marginHorizontal: 20,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: colors.hairline,
  },
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.hairline,
  },
  todoTitle: {
    fontSize: 16,
    fontWeight: "500",
    color: colors.text,
    lineHeight: 22,
  },
  todoTitleDone: {
    textDecorationLine: "line-through",
    color: colors.textLight,
  },
  metaRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
    marginTop: 5,
  },
  metaText: { fontSize: 12, color: colors.textMuted },
  priorityBadge: {
    fontSize: 11,
    fontWeight: "700",
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 8,
    overflow: "hidden",
  },
  prioHigh: { backgroundColor: colors.dangerSoft, color: colors.danger },
  prioMed: { backgroundColor: colors.warningSoft, color: "#B45309" },
  prioLow: { backgroundColor: colors.bgSubtle, color: colors.textMuted },
});
