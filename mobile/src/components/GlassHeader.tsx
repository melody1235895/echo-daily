import React from "react";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { colors } from "../theme";
import { LiquidGlass } from "./LiquidGlass";

interface HeaderAction {
  icon: keyof typeof Ionicons.glyphMap;
  onPress: () => void;
  color?: string;
}

interface GlassHeaderProps {
  title: string;
  actions?: HeaderAction[];
  voiceprintEnrolled?: boolean;
  onAvatarPress?: () => void;
}

/**
 * Mirrors Apple iOS 26 top navigation bar:
 * Bold large title on left + floating Liquid Glass dual-icon pill + circular glass avatar on right.
 */
export const GlassHeader: React.FC<GlassHeaderProps> = ({
  title,
  actions = [],
  voiceprintEnrolled = false,
  onAvatarPress,
}) => {
  return (
    <View style={styles.row}>
      <Text style={styles.title}>{title}</Text>

      <View style={styles.rightCluster}>
        {actions.length > 0 && (
          <LiquidGlass radius={22} intensity={70} style={styles.actionPill}>
            <View style={styles.actionRow}>
              {actions.map((act, idx) => (
                <TouchableOpacity
                  key={idx}
                  activeOpacity={0.7}
                  onPress={act.onPress}
                  style={styles.actionBtn}
                >
                  <Ionicons
                    name={act.icon}
                    size={20}
                    color={act.color || colors.text}
                  />
                </TouchableOpacity>
              ))}
            </View>
          </LiquidGlass>
        )}

        {onAvatarPress && (
          <LiquidGlass radius={22} intensity={70} style={styles.avatarGlass}>
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={onAvatarPress}
              style={styles.avatarInner}
            >
              <Ionicons
                name="person"
                size={19}
                color={voiceprintEnrolled ? colors.primary : "#7C8DB5"}
              />
            </TouchableOpacity>
          </LiquidGlass>
        )}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 20,
    paddingTop: 10,
    paddingBottom: 14,
  },
  title: {
    fontSize: 32,
    fontWeight: "800",
    color: colors.text,
    letterSpacing: -0.5,
  },
  rightCluster: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  actionPill: {},
  actionRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 6,
    paddingVertical: 4,
    gap: 2,
  },
  actionBtn: {
    width: 36,
    height: 34,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 17,
  },
  avatarGlass: {},
  avatarInner: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(124, 141, 181, 0.14)",
  },
});
