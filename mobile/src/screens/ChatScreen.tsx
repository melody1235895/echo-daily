import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { colors } from "../theme";
import { AppSettings, ChatMessage } from "../types";
import { clearChatMessages, sendChatMessage } from "../services/api";
import { LiquidGlass } from "../components/LiquidGlass";

const STARTER_PROMPTS = [
  "我今天都聊了哪些重点？帮我梳理一下",
  "我这个月花了多少钱？钱主要花在哪了？",
  "我最近答应了谁哪些事？有哪些待跟进承诺？",
  "客观评价一下我今天的沟通风格和情绪",
];

const DAY_WINDOWS = [
  { days: 1, label: "仅今天" },
  { days: 7, label: "近 7 天" },
  { days: 30, label: "近 30 天" },
];

interface Props {
  settings: AppSettings;
  messages: ChatMessage[];
  segmentCount: number;
  initialPrompt?: string | null;
  onConsumeInitialPrompt?: () => void;
  onMessagesChanged: (next: ChatMessage[]) => void;
  onBack: () => void;
}

export const ChatScreen: React.FC<Props> = ({
  settings,
  messages,
  segmentCount,
  initialPrompt,
  onConsumeInitialPrompt,
  onMessagesChanged,
  onBack,
}) => {
  const [input, setInput] = useState("");
  const [days, setDays] = useState(7);
  const [sending, setSending] = useState(false);
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView> | null>(null);
  const consumedPromptRef = useRef<string | null>(null);

  const uniqueMsgs = Array.from(
    new Map(messages.map((m) => [m.id, m])).values()
  ).sort((a, b) => a.id - b.id);

  useEffect(() => {
    setTimeout(() => {
      scrollRef.current?.scrollToEnd({ animated: true });
    }, 80);
  }, [uniqueMsgs.length, sending]);

  useEffect(() => {
    if (
      initialPrompt &&
      initialPrompt.trim() &&
      consumedPromptRef.current !== initialPrompt
    ) {
      consumedPromptRef.current = initialPrompt;
      setDays(30);
      onConsumeInitialPrompt?.();
      handleSend(initialPrompt, 30);
    }
  }, [initialPrompt]);

  const handleSend = async (overrideText?: string, overrideDays?: number) => {
    const text = (overrideText ?? input).trim();
    if (!text || sending) return;
    setInput("");
    setSending(true);

    // Optimistic temporary user bubble
    const tempId = -Date.now();
    const optimistic: ChatMessage = {
      id: tempId,
      role: "user",
      content: text,
      cited_count: 0,
      created_at: new Date().toISOString(),
    };
    const withOptimistic = [...uniqueMsgs, optimistic];
    onMessagesChanged(withOptimistic);

    try {
      const turn = await sendChatMessage(settings, text, overrideDays ?? days);
      const cleaned = withOptimistic.filter((m) => m.id !== tempId);
      onMessagesChanged([...cleaned, turn.user_message, turn.assistant_message]);
    } catch (err) {
      onMessagesChanged(uniqueMsgs);
      setInput(text);
      Alert.alert("发送失败", (err as Error).message);
    } finally {
      setSending(false);
    }
  };

  const handleClear = () => {
    Alert.alert("开启新对话", "清空当前聊天记录？（不会删除你的录音记忆与待办）", [
      { text: "取消", style: "cancel" },
      {
        text: "清空对话",
        style: "destructive",
        onPress: async () => {
          try {
            await clearChatMessages(settings);
            onMessagesChanged([]);
          } catch (err) {
            Alert.alert("清空失败", (err as Error).message);
          }
        },
      },
    ]);
  };

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      keyboardVerticalOffset={Platform.OS === "ios" ? 10 : 0}
    >
      {/* Floating Liquid Glass Chat Header */}
      <View style={styles.header}>
        <LiquidGlass radius={20} intensity={72}>
          <TouchableOpacity onPress={onBack} style={styles.headerBtn}>
            <Ionicons name="chevron-back" size={22} color={colors.text} />
          </TouchableOpacity>
        </LiquidGlass>

        <View style={styles.headerCenter}>
          <Text style={styles.headerTitle}>DeepSeek 记忆对话</Text>
          <Text style={styles.headerSub}>
            已接入 {segmentCount} 段对话记忆与待办
          </Text>
        </View>

        <LiquidGlass radius={20} intensity={72}>
          <TouchableOpacity onPress={handleClear} style={styles.headerBtn}>
            <Ionicons name="trash-outline" size={18} color={colors.textMuted} />
          </TouchableOpacity>
        </LiquidGlass>
      </View>

      {/* Memory Range Chips */}
      <View style={styles.rangeRow}>
        <Text style={styles.rangeLabel}>记忆范围：</Text>
        {DAY_WINDOWS.map((w) => {
          const active = days === w.days;
          return (
            <TouchableOpacity
              key={w.days}
              onPress={() => setDays(w.days)}
              style={[styles.rangeChip, active && styles.rangeChipActive]}
            >
              <Text
                style={[styles.rangeChipText, active && { color: "#FFFFFF" }]}
              >
                {w.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {/* Messages Area */}
      <ScrollView
        ref={scrollRef}
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {uniqueMsgs.length === 0 ? (
          <View style={styles.emptyWrap}>
            <View style={styles.emptyIcon}>
              <Ionicons name="sparkles" size={28} color={colors.primary} />
            </View>
            <Text style={styles.emptyTitle}>问我关于你每天对话的任何事</Text>
            <Text style={styles.emptySub}>
              我能直接检索你录下的对话原话、待办承诺、复盘和睡眠记录，为你查漏补缺、梳理思路。
            </Text>

            <View style={styles.starterList}>
              {STARTER_PROMPTS.map((q, idx) => (
                <TouchableOpacity
                  key={idx}
                  activeOpacity={0.8}
                  onPress={() => handleSend(q)}
                >
                  <LiquidGlass radius={18} intensity={65} style={styles.starterGlass}>
                    <View style={styles.starterInner}>
                      <Text style={styles.starterText}>{q}</Text>
                      <Ionicons
                        name="arrow-forward"
                        size={15}
                        color={colors.primary}
                      />
                    </View>
                  </LiquidGlass>
                </TouchableOpacity>
              ))}
            </View>
          </View>
        ) : (
          uniqueMsgs.map((msg) => {
            const isUser = msg.role === "user";
            return (
              <View
                key={msg.id}
                style={[
                  styles.msgRow,
                  isUser ? styles.msgRowUser : styles.msgRowAssistant,
                ]}
              >
                {isUser ? (
                  <View style={styles.userBubble}>
                    <Text style={styles.userText}>{msg.content}</Text>
                  </View>
                ) : (
                  <LiquidGlass
                    radius={20}
                    intensity={68}
                    style={styles.aiGlass}
                  >
                    <View style={styles.aiInner}>
                      <View style={styles.aiBadgeRow}>
                        <Ionicons
                          name="sparkles"
                          size={12}
                          color={colors.primary}
                        />
                        <Text style={styles.aiBadgeText}>
                          DeepSeek · 参考 {msg.cited_count} 段记忆
                        </Text>
                      </View>
                      <Text style={styles.aiText} selectable>
                        {msg.content}
                      </Text>
                    </View>
                  </LiquidGlass>
                )}
              </View>
            );
          })
        )}

        {sending && (
          <View style={[styles.msgRow, styles.msgRowAssistant]}>
            <LiquidGlass radius={20} intensity={65} style={styles.aiGlass}>
              <View style={styles.typingInner}>
                <ActivityIndicator size="small" color={colors.primary} />
                <Text style={styles.typingText}>
                  DeepSeek 正在检索你的对话记忆并思考...
                </Text>
              </View>
            </LiquidGlass>
          </View>
        )}
      </ScrollView>

      {/* Bottom Floating Liquid Glass Input Bar */}
      <View style={styles.inputBarWrap}>
        <LiquidGlass radius={28} intensity={78} style={styles.inputGlass}>
          <View style={styles.inputInner}>
            <TextInput
              style={styles.input}
              value={input}
              onChangeText={setInput}
              placeholder="问问 DeepSeek：我今天和谁聊了什么..."
              placeholderTextColor={colors.textLight}
              multiline
              maxLength={2000}
            />
            <TouchableOpacity
              style={[
                styles.sendBtn,
                (!input.trim() || sending) && { opacity: 0.35 },
              ]}
              disabled={!input.trim() || sending}
              onPress={() => handleSend()}
            >
              <Ionicons name="arrow-up" size={20} color="#FFF" />
            </TouchableOpacity>
          </View>
        </LiquidGlass>
      </View>
    </KeyboardAvoidingView>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 10,
  },
  headerBtn: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  headerCenter: { alignItems: "center" },
  headerTitle: { fontSize: 17, fontWeight: "700", color: colors.text },
  headerSub: { fontSize: 11, color: colors.textMuted, marginTop: 2 },
  rangeRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 18,
    paddingBottom: 10,
    gap: 8,
  },
  rangeLabel: { fontSize: 12, color: colors.textMuted },
  rangeChip: {
    paddingHorizontal: 11,
    paddingVertical: 4,
    borderRadius: 12,
    backgroundColor: colors.bgSubtle,
  },
  rangeChipActive: { backgroundColor: colors.primary },
  rangeChipText: { fontSize: 12, fontWeight: "600", color: colors.textMuted },
  scroll: { flex: 1 },
  scrollContent: { paddingHorizontal: 16, paddingTop: 6, paddingBottom: 24 },
  emptyWrap: { alignItems: "center", paddingTop: 24 },
  emptyIcon: {
    width: 58,
    height: 58,
    borderRadius: 29,
    backgroundColor: colors.primarySoft,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 12,
  },
  emptyTitle: { fontSize: 18, fontWeight: "700", color: colors.text },
  emptySub: {
    fontSize: 13,
    color: colors.textMuted,
    textAlign: "center",
    lineHeight: 20,
    marginTop: 6,
    paddingHorizontal: 18,
    marginBottom: 20,
  },
  starterList: { width: "100%", gap: 10 },
  starterGlass: { width: "100%" },
  starterInner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 13,
  },
  starterText: { flex: 1, fontSize: 14, color: colors.text, fontWeight: "500" },
  msgRow: { marginBottom: 12, flexDirection: "row" },
  msgRowUser: { justifyContent: "flex-end" },
  msgRowAssistant: { justifyContent: "flex-start" },
  userBubble: {
    maxWidth: "82%",
    backgroundColor: colors.primary,
    borderRadius: 20,
    borderBottomRightRadius: 6,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  userText: { color: "#FFF", fontSize: 15, lineHeight: 22 },
  aiGlass: { maxWidth: "88%" },
  aiInner: { padding: 14 },
  aiBadgeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    marginBottom: 6,
  },
  aiBadgeText: { fontSize: 11, fontWeight: "600", color: colors.primary },
  aiText: { fontSize: 15, color: colors.text, lineHeight: 23 },
  typingInner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  typingText: { fontSize: 13, color: colors.textMuted },
  inputBarWrap: {
    paddingHorizontal: 14,
    paddingTop: 6,
    paddingBottom: 14,
  },
  inputGlass: { width: "100%" },
  inputInner: {
    flexDirection: "row",
    alignItems: "flex-end",
    paddingLeft: 16,
    paddingRight: 8,
    paddingVertical: 7,
    gap: 8,
  },
  input: {
    flex: 1,
    fontSize: 15,
    color: colors.text,
    maxHeight: 110,
    paddingVertical: 6,
  },
  sendBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.primary,
    alignItems: "center",
    justifyContent: "center",
  },
});
