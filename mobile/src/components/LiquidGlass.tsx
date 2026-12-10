import React from "react";
import { Platform, StyleProp, StyleSheet, View, ViewStyle } from "react-native";
import { BlurView } from "expo-blur";
import { GlassView, isLiquidGlassAvailable } from "expo-glass-effect";
import { colors, glassShadow } from "../theme";

const nativeGlassAvailable =
  Platform.OS === "ios" &&
  typeof isLiquidGlassAvailable === "function" &&
  isLiquidGlassAvailable();

interface LiquidGlassProps {
  children?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
  radius?: number;
  intensity?: number;
  interactive?: boolean;
  elevated?: boolean;
}

/**
 * Apple iOS 26 Liquid Glass surface primitive.
 * - On iOS 26 (Expo SDK 58+ / Expo Go / standalone IPA): uses Apple's native UIGlassEffect via expo-glass-effect!
 * - On iOS < 26 / Android: seamlessly falls back to BlurView + specular rim highlight + soft ambient shadow.
 */
export const LiquidGlass: React.FC<LiquidGlassProps> = ({
  children,
  style,
  contentStyle,
  radius = 28,
  intensity = 65,
  interactive = true,
  elevated = true,
}) => {
  if (nativeGlassAvailable) {
    return (
      <View style={[elevated && glassShadow, { borderRadius: radius }, style]}>
        <GlassView
          glassEffectStyle="regular"
          isInteractive={interactive}
          style={[{ borderRadius: radius, overflow: "hidden" }, contentStyle]}
        >
          {children}
        </GlassView>
      </View>
    );
  }

  return (
    <View
      style={[
        styles.outer,
        elevated && glassShadow,
        { borderRadius: radius },
        style,
      ]}
    >
      <BlurView
        intensity={intensity}
        tint={Platform.OS === "ios" ? "systemChromeMaterialLight" : "light"}
        style={[styles.blur, { borderRadius: radius }]}
      >
        <View style={[styles.sheen, { borderRadius: radius }, contentStyle]}>
          {children}
        </View>
      </BlurView>
    </View>
  );
};

const styles = StyleSheet.create({
  outer: {
    backgroundColor: "rgba(255, 255, 255, 0.55)",
    borderWidth: 1,
    borderColor: colors.glassBorder,
  },
  blur: {
    overflow: "hidden",
  },
  sheen: {
    backgroundColor: colors.glassFill,
    borderTopWidth: 1,
    borderTopColor: "rgba(255, 255, 255, 0.95)",
  },
});
