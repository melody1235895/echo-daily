import React, { useEffect, useState } from "react";
import {
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { colors } from "../theme";
import { AppSettings } from "../types";
import { checkHealth, saveSettings } from "../services/api";
import { GlassHeader } from "../components/GlassHeader";
import { LiquidGlass } from "../components/LiquidGlass";

interface Props {
  settings: AppSettings;
  voiceprintEnrolled: boolean;
  onChange: (next: AppSettings) => void;
}

export const SettingsScreen: React.FC<Props> = ({
  settings,
  voiceprintEnrolled,
  onChange,
}) => {
  const [apiBaseUrl, setApiBaseUrl] = useState(settings.apiBaseUrl);
  const [apiToken, setApiToken] = useState(settings.apiToken);
  const [chunkDuration, setChunkDuration] = useState(
    String(settings.chunkDurationSec)
  );
  const [vadThreshold, setVadThreshold] = useState(
    String(settings.vadThresholdDb)
  );
  const [autoReviewHours, setAutoReviewHours] = useState(
    String(settings.autoReviewIntervalHours)
  );
  const [healthInfo, setHealthInfo] = useState<string>("");

  useEffect(() => {
    setApiBaseUrl(settings.apiBaseUrl);
    setApiToken(settings.apiToken);
    setChunkDuration(String(settings.chunkDurationSec));
    setVadThreshold(String(settings.vadThresholdDb));
    setAutoReviewHours(String(settings.autoReviewIntervalHours));
  }, [settings]);

  const buildNext = (): AppSettings => ({
    apiBaseUrl: apiBaseUrl.trim(),
    apiToken: apiToken.trim(),
    chunkDurationSec: Math.max(30, Math.min(300, Number(chunkDuration) || 150)),
    vadThresholdDb: Math.max(-60, Math.min(-10, Number(vadThreshold) || -48)),
    autoReviewIntervalHours: Math.max(
      0.5,
      Math.min(24, Number(autoReviewHours) || 3)
    ),
    monthlyBudget: settings.monthlyBudget || 3000,
  });

  const handleSave = async () => {
    const next = buildNext();
    await saveSettings(next);
    onChange(next);
    Alert.alert("已保存", "配置已更新并生效。");
  };

  const handleTest = async () => {
    const next = buildNext();
    try {
      const res = await checkHealth(next);
      setHealthInfo(
        `连接成功 · 后端 Provider: ${res.provider} · 阅后即焚: ${
          res.burn_after_reading ? "已开启" : "未开启"
        }`
      );
    } catch (err) {
      setHealthInfo(`连接失败: ${(err as Error).message}`);
    }
  };

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
    >
      <GlassHeader
        title="设置"
        voiceprintEnrolled={voiceprintEnrolled}
      />
      <Text style={styles.subtitle}>连接你的云端或局域网 EchoDaily 后端</Text>

      <LiquidGlass radius={22} style={styles.cardGlass}>
        <View style={styles.cardInner}>
          <Text style={styles.label}>后端 API 地址</Text>
          <TextInput
            style={styles.input}
            value={apiBaseUrl}
            onChangeText={setApiBaseUrl}
            placeholder="http://192.168.1.191:8000"
            placeholderTextColor={colors.textLight}
            autoCapitalize="none"
            autoCorrect={false}
          />

          <Text style={styles.label}>访问令牌 X-API-Token（可选）</Text>
          <TextInput
            style={styles.input}
            value={apiToken}
            onChangeText={setApiToken}
            placeholder="后端 .env 留空时这里也留空"
            placeholderTextColor={colors.textLight}
            autoCapitalize="none"
            secureTextEntry
          />

          <Text style={styles.label}>最大切片时长（秒，建议 120~180）</Text>
          <TextInput
            style={styles.input}
            value={chunkDuration}
            onChangeText={setChunkDuration}
            keyboardType="numeric"
          />

          <Text style={styles.label}>
            端侧人声检测阈值（dBFS，默认 -48，越接近 0 越严格）
          </Text>
          <TextInput
            style={styles.input}
            value={vadThreshold}
            onChangeText={setVadThreshold}
            keyboardType="numbers-and-punctuation"
          />

          <Text style={styles.label}>
            自动上传并生成云端复盘周期（小时，默认 3 小时，无需手动停止）
          </Text>
          <TextInput
            style={styles.input}
            value={autoReviewHours}
            onChangeText={setAutoReviewHours}
            keyboardType="decimal-pad"
          />
          <View style={styles.presetRow}>
            {["1", "3", "6"].map((h) => (
              <TouchableOpacity
                key={h}
                style={[
                  styles.presetChip,
                  autoReviewHours === h && styles.presetChipActive,
                ]}
                onPress={() => setAutoReviewHours(h)}
              >
                <Text
                  style={[
                    styles.presetChipText,
                    autoReviewHours === h && { color: colors.primary },
                  ]}
                >
                  每 {h} 小时
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          <View style={styles.btnRow}>
            <TouchableOpacity style={styles.testBtn} onPress={handleTest}>
              <Text style={styles.testBtnText}>测试连通性</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.saveBtn} onPress={handleSave}>
              <Text style={styles.saveBtnText}>保存配置</Text>
            </TouchableOpacity>
          </View>

          {healthInfo ? (
            <Text style={styles.healthText}>{healthInfo}</Text>
          ) : null}
        </View>
      </LiquidGlass>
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
  cardGlass: { marginHorizontal: 20 },
  cardInner: { padding: 18 },
  label: {
    fontSize: 13,
    fontWeight: "600",
    color: colors.text,
    marginTop: 12,
    marginBottom: 6,
  },
  input: {
    backgroundColor: colors.bgSubtle,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 12,
    paddingVertical: 11,
    color: colors.text,
    fontSize: 14,
  },
  btnRow: { flexDirection: "row", gap: 10, marginTop: 20 },
  testBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 16,
    backgroundColor: colors.bgSubtle,
    alignItems: "center",
  },
  testBtnText: { color: colors.text, fontSize: 14, fontWeight: "600" },
  saveBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 16,
    backgroundColor: colors.primary,
    alignItems: "center",
  },
  saveBtnText: { color: "#FFF", fontSize: 14, fontWeight: "600" },
  healthText: {
    marginTop: 14,
    fontSize: 12,
    color: colors.success,
    lineHeight: 18,
  },
  presetRow: {
    flexDirection: "row",
    gap: 8,
    marginTop: 8,
  },
  presetChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 14,
    backgroundColor: colors.bgSubtle,
  },
  presetChipActive: {
    backgroundColor: colors.primarySoft,
  },
  presetChipText: {
    fontSize: 12,
    fontWeight: "600",
    color: colors.textMuted,
  },
});
