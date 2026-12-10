import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Modal,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { colors } from "../theme";
import { AppSettings } from "../types";
import { checkHealth, saveSettings } from "../services/api";
import {
  exportLocalBackupJson,
  getLocalDbStats,
  importLocalBackupJson,
} from "../services/localDb";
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
  const [storageMode, setStorageMode] = useState<"local" | "cloud">(
    settings.storageMode || "local"
  );
  const [siliconflowApiKey, setSiliconflowApiKey] = useState(
    settings.siliconflowApiKey || ""
  );
  const [deepseekApiKey, setDeepseekApiKey] = useState(
    settings.deepseekApiKey || ""
  );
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
  const [healthOk, setHealthOk] = useState<boolean>(true);
  const [testing, setTesting] = useState(false);

  const [dbStats, setDbStats] = useState<{
    segments: number;
    todos: number;
    expenses: number;
    people: number;
  } | null>(null);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importText, setImportText] = useState("");

  useEffect(() => {
    setStorageMode(settings.storageMode || "local");
    setSiliconflowApiKey(settings.siliconflowApiKey || "");
    setDeepseekApiKey(settings.deepseekApiKey || "");
    setApiBaseUrl(settings.apiBaseUrl);
    setApiToken(settings.apiToken);
    setChunkDuration(String(settings.chunkDurationSec));
    setVadThreshold(String(settings.vadThresholdDb));
    setAutoReviewHours(String(settings.autoReviewIntervalHours));
    getLocalDbStats()
      .then((s) => setDbStats(s))
      .catch(() => {});
  }, [settings]);

  const buildNext = (): AppSettings => ({
    storageMode,
    siliconflowApiKey: siliconflowApiKey.trim(),
    deepseekApiKey: deepseekApiKey.trim(),
    asrBaseUrl: settings.asrBaseUrl || "https://api.siliconflow.cn/v1",
    asrModel: settings.asrModel || "FunAudioLLM/SenseVoiceSmall",
    llmBaseUrl: settings.llmBaseUrl || "https://api.deepseek.com",
    llmModel: settings.llmModel || "deepseek-chat",
    apiBaseUrl: apiBaseUrl.trim(),
    apiToken: apiToken.trim(),
    chunkDurationSec: Math.max(15, Math.min(28, Number(chunkDuration) || 25)),
    vadThresholdDb: Math.max(-70, Math.min(-20, Number(vadThreshold) || -58)),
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
    Alert.alert(
      "已保存",
      next.storageMode === "local"
        ? "已启用「手机本地存储 + 国内直连」，无需 VPN 即可稳定录音与分析。"
        : "云端后端配置已更新并生效。"
    );
  };

  const handleTest = async () => {
    const next = buildNext();
    setTesting(true);
    setHealthInfo("");
    try {
      const res = await checkHealth(next);
      setHealthOk(true);
      setHealthInfo(
        `直连成功 · ${res.provider} · 阅后即焚: ${
          res.burn_after_reading ? "已开启" : "未开启"
        }`
      );
    } catch (err) {
      setHealthOk(false);
      setHealthInfo(`连接失败: ${(err as Error).message}`);
    } finally {
      setTesting(false);
    }
  };

  const handleExportBackup = async () => {
    try {
      const jsonStr = await exportLocalBackupJson();
      await Share.share({
        title: "EchoDaily 本地数据备份",
        message: jsonStr,
      });
    } catch (err) {
      Alert.alert("导出失败", (err as Error).message);
    }
  };

  const handleImportBackup = async () => {
    if (!importText.trim()) return;
    try {
      const res = await importLocalBackupJson(importText);
      setImportText("");
      setImportModalOpen(false);
      onChange(buildNext());
      Alert.alert(
        "恢复成功",
        `已恢复 ${res.segments} 段对话、${res.expenses} 笔账单、${res.people} 位人物档案。`
      );
    } catch (err) {
      Alert.alert("导入失败", (err as Error).message);
    }
  };

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
    >
      <GlassHeader title="设置" voiceprintEnrolled={voiceprintEnrolled} />
      <Text style={styles.subtitle}>
        v2.0 支持纯手机本地存储 + 国内直连大模型（4G/5G 免 VPN、永不休眠）
      </Text>

      {/* Mode Switcher Card */}
      <LiquidGlass radius={22} style={styles.cardGlass}>
        <View style={styles.cardInner}>
          <Text style={[styles.label, { marginTop: 0 }]}>运行模式</Text>
          <View style={styles.modeRow}>
            <TouchableOpacity
              style={[
                styles.modeBtn,
                storageMode === "local" && styles.modeBtnActive,
              ]}
              onPress={() => setStorageMode("local")}
            >
              <Ionicons
                name="phone-portrait-outline"
                size={16}
                color={storageMode === "local" ? "#FFF" : colors.textMuted}
              />
              <Text
                style={[
                  styles.modeBtnText,
                  storageMode === "local" && { color: "#FFF" },
                ]}
              >
                手机本地 · 免 VPN
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[
                styles.modeBtn,
                storageMode === "cloud" && styles.modeBtnActive,
              ]}
              onPress={() => setStorageMode("cloud")}
            >
              <Ionicons
                name="cloud-outline"
                size={16}
                color={storageMode === "cloud" ? "#FFF" : colors.textMuted}
              />
              <Text
                style={[
                  styles.modeBtnText,
                  storageMode === "cloud" && { color: "#FFF" },
                ]}
              >
                自建云端后端
              </Text>
            </TouchableOpacity>
          </View>

          {storageMode === "local" ? (
            <>
              <View style={styles.tipBanner}>
                <Ionicons
                  name="shield-checkmark"
                  size={16}
                  color={colors.success}
                />
                <Text style={styles.tipBannerText}>
                  所有对话、待办、记账、人物图谱均只保存在本机；仅语音转写和 AI 分析直连国内 SiliconFlow 与 DeepSeek 官方接口，4G/5G 裸连极速响应。
                </Text>
              </View>

              <Text style={styles.label}>
                SiliconFlow API Key（SenseVoice 语音转写）
              </Text>
              <TextInput
                style={styles.input}
                value={siliconflowApiKey}
                onChangeText={setSiliconflowApiKey}
                placeholder="sk-..."
                placeholderTextColor={colors.textLight}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
              />

              <Text style={styles.label}>
                DeepSeek API Key（对话分析 / 记账 / 人物图谱 / 记忆聊天）
              </Text>
              <TextInput
                style={styles.input}
                value={deepseekApiKey}
                onChangeText={setDeepseekApiKey}
                placeholder="sk-..."
                placeholderTextColor={colors.textLight}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
              />
            </>
          ) : (
            <>
              <Text style={styles.label}>后端 API 地址</Text>
              <TextInput
                style={styles.input}
                value={apiBaseUrl}
                onChangeText={setApiBaseUrl}
                placeholder="https://echodaily-backend.onrender.com"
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
            </>
          )}

          <Text style={styles.label}>
            单段无损转写切片时长（秒，建议 25，连续对话自动拼接）
          </Text>
          <TextInput
            style={styles.input}
            value={chunkDuration}
            onChangeText={setChunkDuration}
            keyboardType="numeric"
          />

          <Text style={styles.label}>
            端侧人声检测阈值（dBFS，默认 -58，越接近 0 越严格）
          </Text>
          <TextInput
            style={styles.input}
            value={vadThreshold}
            onChangeText={setVadThreshold}
            keyboardType="numbers-and-punctuation"
          />

          <Text style={styles.label}>
            自动复盘周期（小时，默认 3 小时，持续录音不中断）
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
            <TouchableOpacity
              style={styles.testBtn}
              disabled={testing}
              onPress={handleTest}
            >
              {testing ? (
                <ActivityIndicator size="small" color={colors.primary} />
              ) : (
                <Text style={styles.testBtnText}>
                  {storageMode === "local" ? "测试国内直连" : "测试连通性"}
                </Text>
              )}
            </TouchableOpacity>
            <TouchableOpacity style={styles.saveBtn} onPress={handleSave}>
              <Text style={styles.saveBtnText}>保存配置</Text>
            </TouchableOpacity>
          </View>

          {healthInfo ? (
            <Text
              style={[
                styles.healthText,
                !healthOk && { color: colors.danger },
              ]}
            >
              {healthInfo}
            </Text>
          ) : null}
        </View>
      </LiquidGlass>

      {/* Local Data Backup Card */}
      {storageMode === "local" && (
        <LiquidGlass
          radius={22}
          style={[styles.cardGlass, { marginTop: 14 }]}
        >
          <View style={styles.cardInner}>
            <Text style={[styles.label, { marginTop: 0 }]}>
              手机本地数据库与换机备份
            </Text>
            <Text style={styles.statsText}>
              {dbStats
                ? `已本地保存：${dbStats.segments} 段对话 · ${dbStats.todos} 条待办 · ${dbStats.expenses} 笔账单 · ${dbStats.people} 位人物`
                : "正在读取本地存储统计..."}
            </Text>
            <View style={styles.btnRow}>
              <TouchableOpacity
                style={styles.testBtn}
                onPress={handleExportBackup}
              >
                <Text style={styles.testBtnText}>导出备份 JSON</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.testBtn}
                onPress={() => setImportModalOpen(true)}
              >
                <Text style={[styles.testBtnText, { color: colors.primary }]}>
                  导入恢复
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </LiquidGlass>
      )}

      {/* Import Backup Modal */}
      <Modal
        visible={importModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setImportModalOpen(false)}
      >
        <View style={styles.modalMask}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>恢复 EchoDaily 本地备份</Text>
            <Text style={styles.modalSub}>
              粘贴之前导出的 JSON 备份文本，将完整恢复你的对话、账单与人物档案。
            </Text>
            <TextInput
              style={styles.modalTextarea}
              value={importText}
              onChangeText={setImportText}
              multiline
              placeholder='{"version": 2, "segments": [...]}'
              placeholderTextColor={colors.textLight}
            />
            <View style={styles.btnRow}>
              <TouchableOpacity
                style={styles.testBtn}
                onPress={() => setImportModalOpen(false)}
              >
                <Text style={styles.testBtnText}>取消</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.saveBtn}
                onPress={handleImportBackup}
              >
                <Text style={styles.saveBtnText}>确认恢复</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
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
  modeRow: { flexDirection: "row", gap: 8, marginBottom: 10 },
  modeBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 10,
    borderRadius: 14,
    backgroundColor: colors.bgSubtle,
  },
  modeBtnActive: { backgroundColor: colors.primary },
  modeBtnText: { fontSize: 13, fontWeight: "600", color: colors.textMuted },
  tipBanner: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    backgroundColor: colors.successSoft,
    borderRadius: 12,
    padding: 10,
    marginTop: 4,
  },
  tipBannerText: {
    flex: 1,
    fontSize: 12,
    color: "#166534",
    lineHeight: 18,
  },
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
  btnRow: { flexDirection: "row", gap: 10, marginTop: 16 },
  testBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 16,
    backgroundColor: colors.bgSubtle,
    alignItems: "center",
    justifyContent: "center",
  },
  testBtnText: { color: colors.text, fontSize: 14, fontWeight: "600" },
  saveBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 16,
    backgroundColor: colors.primary,
    alignItems: "center",
    justifyContent: "center",
  },
  saveBtnText: { color: "#FFF", fontSize: 14, fontWeight: "600" },
  healthText: {
    marginTop: 14,
    fontSize: 12,
    color: colors.success,
    lineHeight: 18,
  },
  statsText: {
    fontSize: 13,
    color: colors.textMuted,
    lineHeight: 20,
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
  modalMask: {
    flex: 1,
    backgroundColor: "rgba(15, 23, 42, 0.42)",
    justifyContent: "center",
    paddingHorizontal: 22,
  },
  modalCard: {
    backgroundColor: "#FFF",
    borderRadius: 24,
    padding: 20,
  },
  modalTitle: { fontSize: 17, fontWeight: "700", color: colors.text },
  modalSub: {
    fontSize: 12,
    color: colors.textMuted,
    marginTop: 6,
    marginBottom: 12,
    lineHeight: 18,
  },
  modalTextarea: {
    backgroundColor: colors.bgSubtle,
    borderRadius: 14,
    padding: 12,
    height: 140,
    fontSize: 12,
    color: colors.text,
    textAlignVertical: "top",
  },
});
