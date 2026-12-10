import React from "react";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { colors } from "../theme";
import { RecorderState } from "../services/recorder";
import { LiquidGlass } from "./LiquidGlass";

export type TabKey =
  | "record"
  | "timeline"
  | "bookkeeping"
  | "people"
  | "translate"
  | "sleep"
  | "insights"
  | "todos"
  | "chat"
  | "settings";

interface TabDef {
  key: TabKey;
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  activeIcon: keyof typeof Ionicons.glyphMap;
}

const TABS: TabDef[] = [
  { key: "record", label: "录音", icon: "mic-outline", activeIcon: "mic" },
  {
    key: "timeline",
    label: "记录",
    icon: "chatbubbles-outline",
    activeIcon: "chatbubbles",
  },
  {
    key: "bookkeeping",
    label: "记账",
    icon: "wallet-outline",
    activeIcon: "wallet",
  },
  {
    key: "people",
    label: "人物",
    icon: "people-outline",
    activeIcon: "people",
  },
  {
    key: "insights",
    label: "复盘",
    icon: "sparkles-outline",
    activeIcon: "sparkles",
  },
];

interface FloatingDockProps {
  activeTab: TabKey;
  onSelectTab: (tab: TabKey) => void;
  recorderState: RecorderState;
  pendingTodoCount: number;
  onToggleRecord: () => void;
  onTogglePrivacy: () => void;
}

/**
 * Two-tier Apple iOS 26 Liquid Glass floating dock:
 * 1) Floating Mini-Recorder capsule (mirrors Apple Music "未在播放" floating pill)
 * 2) Floating Liquid Glass Tab Bar with translucent active-tab lens bubble
 */
export const FloatingDock: React.FC<FloatingDockProps> = ({
  activeTab,
  onSelectTab,
  recorderState,
  pendingTodoCount,
  onToggleRecord,
  onTogglePrivacy,
}) => {
  const isLive = recorderState.isRecording && !recorderState.isPrivacyPaused;

  return (
    <View style={styles.dockWrap} pointerEvents="box-none">
      {/* Tier 1: Floating Mini-Recorder Glass Pill */}
      <LiquidGlass radius={26} intensity={75} style={styles.miniPill}>
        <TouchableOpacity
          activeOpacity={0.85}
          onPress={() => onSelectTab("record")}
          style={styles.miniInner}
        >
          <View
            style={[
              styles.miniIconBox,
              isLive
                ? { backgroundColor: colors.dangerSoft }
                : recorderState.isPrivacyPaused
                ? { backgroundColor: colors.warningSoft }
                : { backgroundColor: "#ECEEF2" },
            ]}
          >
            <Ionicons
              name={isLive ? "radio" : "mic"}
              size={18}
              color={
                isLive
                  ? colors.danger
                  : recorderState.isPrivacyPaused
                  ? colors.warning
                  : colors.textMuted
              }
            />
          </View>

          <View style={{ flex: 1 }}>
            <Text style={styles.miniTitle} numberOfLines={1}>
              {recorderState.isPrivacyPaused
                ? "隐私暂停中"
                : isLive
                ? `后台采集中 · ${recorderState.meteringDb} dB`
                : "未在录音"}
            </Text>
          </View>

          <TouchableOpacity
            onPress={onToggleRecord}
            hitSlop={10}
            style={styles.miniCtrlBtn}
          >
            <Ionicons
              name={recorderState.isRecording ? "stop" : "play"}
              size={20}
              color={recorderState.isRecording ? colors.danger : colors.text}
            />
          </TouchableOpacity>

          <TouchableOpacity
            onPress={onTogglePrivacy}
            disabled={!recorderState.isRecording}
            hitSlop={10}
            style={[
              styles.miniCtrlBtn,
              !recorderState.isRecording && { opacity: 0.3 },
            ]}
          >
            <Ionicons
              name={recorderState.isPrivacyPaused ? "eye-off" : "pause"}
              size={20}
              color={
                recorderState.isPrivacyPaused ? colors.warning : colors.textMuted
              }
            />
          </TouchableOpacity>
        </TouchableOpacity>
      </LiquidGlass>

      {/* Tier 2: Floating Liquid Glass Bottom Tab Bar */}
      <LiquidGlass radius={34} intensity={80} style={styles.tabBarPill}>
        <View style={styles.tabRow}>
          {TABS.map((t) => {
            const active =
              activeTab === t.key ||
              (t.key === "timeline" && activeTab === "todos");
            return (
              <TouchableOpacity
                key={t.key}
                activeOpacity={0.85}
                onPress={() => onSelectTab(t.key)}
                style={[styles.tabItem, active && styles.tabItemActiveBubble]}
              >
                <View>
                  <Ionicons
                    name={active ? t.activeIcon : t.icon}
                    size={22}
                    color={active ? colors.primary : colors.text}
                  />
                  {t.key === "timeline" && pendingTodoCount > 0 && (
                    <View style={styles.badgeDot}>
                      <Text style={styles.badgeDotText}>
                        {pendingTodoCount > 9 ? "9+" : pendingTodoCount}
                      </Text>
                    </View>
                  )}
                </View>
                <Text
                  style={[
                    styles.tabLabel,
                    active && { color: colors.primary, fontWeight: "700" },
                  ]}
                >
                  {t.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      </LiquidGlass>
    </View>
  );
};

const styles = StyleSheet.create({
  dockWrap: {
    position: "absolute",
    left: 14,
    right: 14,
    bottom: 14,
    gap: 10,
  },
  miniPill: {
    width: "100%",
  },
  miniInner: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 9,
    gap: 10,
  },
  miniIconBox: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  miniTitle: {
    fontSize: 14,
    fontWeight: "600",
    color: colors.text,
  },
  miniCtrlBtn: {
    paddingHorizontal: 6,
    paddingVertical: 4,
  },
  tabBarPill: {
    width: "100%",
  },
  tabRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: 5,
  },
  tabItem: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 7,
    borderRadius: 28,
  },
  tabItemActiveBubble: {
    backgroundColor: colors.glassActiveBubble,
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.98)",
    shadowColor: "#0F172A",
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.08,
    shadowRadius: 8,
    elevation: 3,
  },
  tabLabel: {
    fontSize: 10,
    fontWeight: "500",
    color: colors.text,
    marginTop: 2,
  },
  badgeDot: {
    position: "absolute",
    top: -4,
    right: -10,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: colors.danger,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 4,
  },
  badgeDotText: {
    color: "#FFF",
    fontSize: 9,
    fontWeight: "700",
  },
});
