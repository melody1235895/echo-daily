import React, { useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import {
  AudioModule,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  type AudioRecorder,
} from "expo-audio";
import { Ionicons } from "@expo/vector-icons";
import { colors } from "../theme";
import { AppSettings, TranslationRecord } from "../types";
import {
  deleteTranslation,
  translateAudio,
  translateText,
} from "../services/api";
import {
  buildPlatformRecordingOptions,
  safeDeleteLocalAudio,
  VOICE_RECORDING_OPTIONS,
} from "../services/recorder";
import { GlassHeader } from "../components/GlassHeader";
import { LiquidGlass } from "../components/LiquidGlass";

const LANG_OPTIONS = [
  { key: "auto", label: "中英互译" },
  { key: "en", label: "译为英语" },
  { key: "zh", label: "译为中文" },
  { key: "ja", label: "译为日语" },
  { key: "ko", label: "译为韩语" },
];

interface Props {
  settings: AppSettings;
  records: TranslationRecord[];
  refreshing: boolean;
  isDaytimeRecording: boolean;
  voiceprintEnrolled: boolean;
  onRefresh: () => void;
  onRecordAdded: (rec: TranslationRecord) => void;
  onRecordDeleted: (id: number) => void;
  onStopDaytimeRecording: () => Promise<void>;
  onOpenSettings: () => void;
}

export const TranslateScreen: React.FC<Props> = ({
  settings,
  records,
  refreshing,
  isDaytimeRecording,
  voiceprintEnrolled,
  onRefresh,
  onRecordAdded,
  onRecordDeleted,
  onStopDaytimeRecording,
  onOpenSettings,
}) => {
  const [targetLang, setTargetLang] = useState("auto");
  const [inputText, setInputText] = useState("");
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [loading, setLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState("点击下方麦克风说话，或直接输入文本翻译");

  const recorderRef = useRef<AudioRecorder | null>(null);
  const busyRef = useRef(false);

  const uniqueRecords = Array.from(
    new Map(records.map((r) => [r.id, r])).values()
  );

  const handleTextTranslate = async () => {
    const trimmed = inputText.trim();
    if (!trimmed || loading) return;
    setLoading(true);
    setStatusMsg("正在翻译...");
    try {
      const rec = await translateText(settings, trimmed, targetLang);
      onRecordAdded(rec);
      setInputText("");
      setStatusMsg("翻译完成");
    } catch (err) {
      Alert.alert("翻译失败", (err as Error).message);
      setStatusMsg("翻译失败，请稍后重试");
    } finally {
      setLoading(false);
    }
  };

  const handleVoiceToggle = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    try {
      if (!isSpeaking) {
        if (isDaytimeRecording) {
          await onStopDaytimeRecording();
        }
        const perm = await requestRecordingPermissionsAsync();
        if (!perm.granted) {
          Alert.alert("需要麦克风权限", "请在设置中允许 EchoDaily 使用麦克风。");
          return;
        }
        await setAudioModeAsync({
          allowsRecording: true,
          playsInSilentMode: true,
        });
        const opts = buildPlatformRecordingOptions(VOICE_RECORDING_OPTIONS);
        const rec = new AudioModule.AudioRecorder(opts);
        await rec.prepareToRecordAsync(opts);
        rec.record();
        recorderRef.current = rec;
        setIsSpeaking(true);
        setStatusMsg("正在聆听，说完再点一次立即翻译...");
      } else {
        setIsSpeaking(false);
        setLoading(true);
        setStatusMsg("正在识别并翻译语音...");
        const rec = recorderRef.current;
        recorderRef.current = null;
        if (!rec) return;

        let uri: string | null = null;
        try {
          const pre = rec.getStatus();
          await rec.stop();
          uri = rec.uri || pre.url || null;
          (rec as unknown as { release?: () => void }).release?.();
        } catch (err) {
          Alert.alert("停止录音失败", (err as Error).message);
          return;
        }

        if (!uri) {
          setStatusMsg("未采集到音频，请重试");
          return;
        }

        await new Promise((r) => setTimeout(r, 320));
        try {
          const result = await translateAudio(settings, uri, targetLang);
          onRecordAdded(result);
          setStatusMsg("语音翻译完成（原始音频已阅后即焚）");
        } catch (err) {
          Alert.alert("语音翻译失败", (err as Error).message);
          setStatusMsg("语音翻译失败");
        } finally {
          safeDeleteLocalAudio(uri);
        }
      }
    } finally {
      setLoading(false);
      busyRef.current = false;
    }
  };

  const handleDelete = async (id: number) => {
    try {
      await deleteTranslation(settings, id);
      onRecordDeleted(id);
    } catch {
      // ignore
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
        title="翻译"
        voiceprintEnrolled={voiceprintEnrolled}
        onAvatarPress={onOpenSettings}
        actions={[{ icon: "refresh-outline", onPress: onRefresh }]}
      />

      {/* Target Language Pills */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.langRow}
      >
        {LANG_OPTIONS.map((opt) => {
          const active = targetLang === opt.key;
          return (
            <TouchableOpacity
              key={opt.key}
              onPress={() => setTargetLang(opt.key)}
              style={[styles.langChip, active && styles.langChipActive]}
            >
              <Text
                style={[styles.langText, active && { color: "#FFFFFF" }]}
              >
                {opt.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </ScrollView>

      {/* Voice + Text Liquid Glass Translator Card */}
      <LiquidGlass radius={26} intensity={72} style={styles.heroGlass}>
        <View style={styles.heroInner}>
          <TouchableOpacity
            activeOpacity={0.85}
            disabled={loading}
            onPress={handleVoiceToggle}
            style={[
              styles.micBtn,
              isSpeaking ? styles.micBtnActive : styles.micBtnIdle,
            ]}
          >
            {loading ? (
              <ActivityIndicator size="large" color={colors.primary} />
            ) : (
              <Ionicons
                name={isSpeaking ? "stop" : "mic"}
                size={32}
                color={isSpeaking ? colors.danger : colors.primary}
              />
            )}
          </TouchableOpacity>
          <Text style={styles.statusText}>{statusMsg}</Text>

          <View style={styles.inputRow}>
            <TextInput
              style={styles.textInput}
              value={inputText}
              onChangeText={setInputText}
              placeholder="或输入要翻译的句子..."
              placeholderTextColor={colors.textLight}
              multiline
            />
            <TouchableOpacity
              style={[
                styles.sendBtn,
                (!inputText.trim() || loading) && { opacity: 0.4 },
              ]}
              disabled={!inputText.trim() || loading}
              onPress={handleTextTranslate}
            >
              <Ionicons name="arrow-up" size={20} color="#FFF" />
            </TouchableOpacity>
          </View>
        </View>
      </LiquidGlass>

      {/* History */}
      <Text style={styles.sectionTitle}>最近翻译 ({uniqueRecords.length})</Text>

      {uniqueRecords.length === 0 ? (
        <LiquidGlass radius={22} style={styles.emptyGlass}>
          <View style={styles.emptyInner}>
            <Text style={styles.emptyText}>
              暂无翻译记录。点上面蓝色麦克风直接开口说中文或外语，松开即可得到地道翻译。
            </Text>
          </View>
        </LiquidGlass>
      ) : (
        uniqueRecords.map((item) => (
          <LiquidGlass
            key={item.id}
            radius={22}
            intensity={65}
            style={styles.cardGlass}
          >
            <View style={styles.cardInner}>
              <View style={styles.cardHeader}>
                <View style={styles.langTag}>
                  <Text style={styles.langTagText}>
                    {item.source_lang} → {item.target_lang}
                  </Text>
                </View>
                <TouchableOpacity
                  hitSlop={10}
                  onPress={() => handleDelete(item.id)}
                >
                  <Ionicons
                    name="trash-outline"
                    size={16}
                    color={colors.textLight}
                  />
                </TouchableOpacity>
              </View>
              <Text style={styles.sourceText}>{item.source_text}</Text>
              <View style={styles.divider} />
              <Text style={styles.translatedText}>{item.translated_text}</Text>
              {item.notes ? (
                <Text style={styles.noteText}>💡 {item.notes}</Text>
              ) : null}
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
  langRow: {
    paddingHorizontal: 20,
    gap: 8,
    marginBottom: 16,
  },
  langChip: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 18,
    backgroundColor: colors.bgSubtle,
  },
  langChipActive: {
    backgroundColor: colors.primary,
  },
  langText: {
    fontSize: 13,
    fontWeight: "600",
    color: colors.text,
  },
  heroGlass: { marginHorizontal: 20, marginBottom: 20 },
  heroInner: { padding: 20, alignItems: "center" },
  micBtn: {
    width: 78,
    height: 78,
    borderRadius: 39,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 12,
  },
  micBtnIdle: { backgroundColor: colors.primarySoft },
  micBtnActive: { backgroundColor: colors.dangerSoft },
  statusText: {
    fontSize: 13,
    color: colors.textMuted,
    textAlign: "center",
    marginBottom: 16,
  },
  inputRow: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 8,
    width: "100%",
  },
  textInput: {
    flex: 1,
    minHeight: 42,
    maxHeight: 96,
    backgroundColor: colors.bgSubtle,
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 14,
    color: colors.text,
  },
  sendBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.primary,
    alignItems: "center",
    justifyContent: "center",
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: "700",
    color: colors.textMuted,
    paddingHorizontal: 20,
    marginBottom: 10,
  },
  emptyGlass: { marginHorizontal: 20 },
  emptyInner: { padding: 22 },
  emptyText: {
    fontSize: 13,
    color: colors.textMuted,
    lineHeight: 20,
    textAlign: "center",
  },
  cardGlass: { marginHorizontal: 20, marginBottom: 12 },
  cardInner: { padding: 16 },
  cardHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 8,
  },
  langTag: {
    backgroundColor: colors.primarySoft,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 10,
  },
  langTagText: { fontSize: 11, fontWeight: "700", color: colors.primary },
  sourceText: { fontSize: 14, color: colors.textMuted, lineHeight: 20 },
  divider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.hairline,
    marginVertical: 10,
  },
  translatedText: {
    fontSize: 17,
    fontWeight: "600",
    color: colors.text,
    lineHeight: 24,
  },
  noteText: {
    marginTop: 8,
    fontSize: 12,
    color: "#B45309",
    backgroundColor: colors.warningSoft,
    padding: 8,
    borderRadius: 10,
    lineHeight: 18,
  },
});
