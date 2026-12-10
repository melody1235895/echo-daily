import React, { useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Modal,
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
} from "expo-audio";
import { Ionicons } from "@expo/vector-icons";
import { colors } from "../theme";
import { AppSettings, BookkeepingSummary, ExpenseRecord } from "../types";
import {
  createManualExpense,
  deleteExpense,
  quickExpenseAudio,
  quickExpenseText,
} from "../services/api";
import {
  buildPlatformRecordingOptions,
  safeDeleteLocalAudio,
  VOICE_RECORDING_OPTIONS,
} from "../services/recorder";
import { GlassHeader } from "../components/GlassHeader";
import { LiquidGlass } from "../components/LiquidGlass";

const CATEGORIES = [
  "餐饮",
  "交通",
  "购物",
  "日用",
  "娱乐",
  "人情",
  "医疗",
  "办公",
  "居住",
  "其他",
];

const CATEGORY_META: Record<
  string,
  { icon: keyof typeof Ionicons.glyphMap; color: string; bg: string }
> = {
  餐饮: { icon: "restaurant-outline", color: "#FF9500", bg: "rgba(255,149,0,0.12)" },
  交通: { icon: "car-outline", color: "#007AFF", bg: "rgba(0,122,255,0.12)" },
  购物: { icon: "bag-handle-outline", color: "#AF52DE", bg: "rgba(175,82,222,0.12)" },
  日用: { icon: "cart-outline", color: "#34C759", bg: "rgba(52,199,89,0.12)" },
  娱乐: { icon: "game-controller-outline", color: "#FF2D55", bg: "rgba(255,45,85,0.12)" },
  人情: { icon: "gift-outline", color: "#EC4899", bg: "rgba(236,72,153,0.12)" },
  医疗: { icon: "medkit-outline", color: "#FF3B30", bg: "rgba(255,59,48,0.12)" },
  办公: { icon: "briefcase-outline", color: "#0EA5E9", bg: "rgba(14,165,233,0.12)" },
  居住: { icon: "home-outline", color: "#5856D6", bg: "rgba(88,86,214,0.12)" },
  其他: { icon: "pricetag-outline", color: "#6B7280", bg: "rgba(107,114,128,0.12)" },
};

const SOURCE_LABELS: Record<string, string> = {
  auto_chunk: "对话自动记账",
  quick_voice: "语音速记",
  quick_text: "AI 文字速记",
  manual: "手动记账",
};

interface Props {
  settings: AppSettings;
  summary: BookkeepingSummary | null;
  refreshing: boolean;
  isDaytimeRecording: boolean;
  voiceprintEnrolled: boolean;
  onRefresh: () => void;
  onUpdateBudget: (budget: number) => void;
  onStopDaytimeRecording: () => Promise<void>;
  onOpenSettings: () => void;
}

export const BookkeepingScreen: React.FC<Props> = ({
  settings,
  summary,
  refreshing,
  isDaytimeRecording,
  voiceprintEnrolled,
  onRefresh,
  onUpdateBudget,
  onStopDaytimeRecording,
  onOpenSettings,
}) => {
  const [quickText, setQuickText] = useState("");
  const [submittingText, setSubmittingText] = useState(false);

  const [isVoiceRec, setIsVoiceRec] = useState(false);
  const [submittingVoice, setSubmittingVoice] = useState(false);
  const voiceRecRef = useRef<InstanceType<typeof AudioModule.AudioRecorder> | null>(
    null
  );

  // Budget edit modal
  const [budgetModalOpen, setBudgetModalOpen] = useState(false);
  const [budgetInput, setBudgetInput] = useState(
    String(settings.monthlyBudget || 3000)
  );

  // Manual add modal
  const [manualModalOpen, setManualModalOpen] = useState(false);
  const [manualItem, setManualItem] = useState("");
  const [manualAmount, setManualAmount] = useState("");
  const [manualCategory, setManualCategory] = useState("餐饮");
  const [manualType, setManualType] = useState<"expense" | "income">("expense");
  const [manualNote, setManualNote] = useState("");
  const [submittingManual, setSubmittingManual] = useState(false);

  const budget = Math.max(100, settings.monthlyBudget || 3000);
  const monthExpense = summary?.month_expense ?? 0;
  const monthIncome = summary?.month_income ?? 0;
  const todayExpense = summary?.today_expense ?? 0;
  const remaining = budget - monthExpense;
  const budgetRatio = Math.min(1, monthExpense / budget);
  const isOverBudget = monthExpense > budget;
  const isNearBudget = !isOverBudget && budgetRatio >= 0.8;

  const groupedRecords = useMemo(() => {
    const records = summary?.records ?? [];
    const dedup = Array.from(new Map(records.map((r) => [r.id, r])).values());
    const map = new Map<string, ExpenseRecord[]>();
    for (const r of dedup) {
      const list = map.get(r.date_str) || [];
      list.push(r);
      map.set(r.date_str, list);
    }
    return Array.from(map.entries()).sort((a, b) => (a[0] < b[0] ? 1 : -1));
  }, [summary]);

  const handleQuickTextSubmit = async () => {
    const text = quickText.trim();
    if (!text || submittingText) return;
    setSubmittingText(true);
    try {
      const created = await quickExpenseText(settings, text);
      setQuickText("");
      if (created.length === 0) {
        Alert.alert(
          "未识别到消费金额",
          "请包含具体金额，例如：「午饭吃拉面花了 35 块」。"
        );
      } else {
        const desc = created
          .map((e) => `${e.item} ¥${e.amount.toFixed(2)}（${e.category}）`)
          .join("\n");
        Alert.alert("已自动入账", desc);
        onRefresh();
      }
    } catch (err) {
      Alert.alert("记账失败", (err as Error).message);
    } finally {
      setSubmittingText(false);
    }
  };

  const handleToggleVoiceLog = async () => {
    if (submittingVoice) return;

    if (isVoiceRec) {
      // Stop and upload
      setIsVoiceRec(false);
      setSubmittingVoice(true);
      try {
        const rec = voiceRecRef.current;
        voiceRecRef.current = null;
        if (!rec) return;
        const pre = rec.getStatus();
        await rec.stop();
        const uri = rec.uri || pre.url || null;
        try {
          (rec as unknown as { release?: () => void }).release?.();
        } catch {
          // ignore
        }
        if (!uri) throw new Error("未采集到语音文件");
        await new Promise((r) => setTimeout(r, 320));
        try {
          const created = await quickExpenseAudio(settings, uri);
          if (created.length === 0) {
            Alert.alert(
              "未识别到明确消费",
              "可以试试说：「刚刚打车花了 28 块」或「星巴克买咖啡 35 元」。"
            );
          } else {
            const desc = created
              .map((e) => `${e.item} ¥${e.amount.toFixed(2)}（${e.category}）`)
              .join("\n");
            Alert.alert("语音记账成功", desc);
            onRefresh();
          }
        } finally {
          safeDeleteLocalAudio(uri);
        }
      } catch (err) {
        Alert.alert("语音记账失败", (err as Error).message);
      } finally {
        setSubmittingVoice(false);
      }
      return;
    }

    // Start recording
    if (isDaytimeRecording) {
      Alert.alert(
        "正在进行全天候录音",
        "其实你在全天候录音时直接说「刚买咖啡花了35块」就会自动记账。如需单独语音速记，请先停止后台录音。",
        [
          { text: "取消", style: "cancel" },
          {
            text: "停止后台录音并速记",
            onPress: async () => {
              await onStopDaytimeRecording();
              startVoiceRec();
            },
          },
        ]
      );
      return;
    }
    await startVoiceRec();
  };

  const startVoiceRec = async () => {
    try {
      const perm = await requestRecordingPermissionsAsync();
      if (!perm.granted) {
        Alert.alert("需要麦克风权限", "请在系统设置中允许 EchoDaily 使用麦克风。");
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
      voiceRecRef.current = rec;
      setIsVoiceRec(true);
    } catch (err) {
      Alert.alert("无法启动麦克风", (err as Error).message);
    }
  };

  const handleSaveBudget = () => {
    const val = parseFloat(budgetInput);
    if (isNaN(val) || val < 100) {
      Alert.alert("预算金额无效", "请输入大于等于 100 的月度预算数字。");
      return;
    }
    onUpdateBudget(Math.round(val));
    setBudgetModalOpen(false);
  };

  const handleSaveManual = async () => {
    const amt = parseFloat(manualAmount);
    if (!manualItem.trim() || isNaN(amt) || amt <= 0) {
      Alert.alert("请填写完整", "请输入消费项目和大于 0 的金额。");
      return;
    }
    setSubmittingManual(true);
    try {
      await createManualExpense(settings, {
        item: manualItem.trim(),
        amount: amt,
        category: manualCategory,
        record_type: manualType,
        note: manualNote.trim(),
      });
      setManualItem("");
      setManualAmount("");
      setManualNote("");
      setManualModalOpen(false);
      onRefresh();
    } catch (err) {
      Alert.alert("保存失败", (err as Error).message);
    } finally {
      setSubmittingManual(false);
    }
  };

  const handleDeleteRecord = (rec: ExpenseRecord) => {
    Alert.alert(
      "删除这笔记录？",
      `${rec.item}（¥${rec.amount.toFixed(2)} · ${rec.category}）`,
      [
        { text: "取消", style: "cancel" },
        {
          text: "删除",
          style: "destructive",
          onPress: async () => {
            try {
              await deleteExpense(settings, rec.id);
              onRefresh();
            } catch (err) {
              Alert.alert("删除失败", (err as Error).message);
            }
          },
        },
      ]
    );
  };

  return (
    <View style={styles.root}>
      <ScrollView
        style={styles.scroll}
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
          title="智能记账"
          voiceprintEnrolled={voiceprintEnrolled}
          onAvatarPress={onOpenSettings}
          actions={[
            {
              icon: "add",
              onPress: () => setManualModalOpen(true),
              color: colors.primary,
            },
          ]}
        />

        {/* Monthly Budget Overview Liquid Glass Card */}
        <LiquidGlass radius={26} intensity={74} style={styles.cardGlass}>
          <View style={styles.cardInner}>
            <View style={styles.budgetTopRow}>
              <View>
                <Text style={styles.budgetLabel}>
                  {summary?.month_str || "本月"}总支出
                </Text>
                <Text style={styles.budgetBigNum}>
                  ¥{monthExpense.toFixed(2)}
                </Text>
              </View>
              <TouchableOpacity
                onPress={() => {
                  setBudgetInput(String(budget));
                  setBudgetModalOpen(true);
                }}
                style={styles.budgetChip}
              >
                <Ionicons
                  name="create-outline"
                  size={14}
                  color={colors.primary}
                />
                <Text style={styles.budgetChipText}>预算 ¥{budget}</Text>
              </TouchableOpacity>
            </View>

            <View style={styles.progressTrack}>
              <View
                style={[
                  styles.progressFill,
                  {
                    width: `${Math.round(budgetRatio * 100)}%`,
                    backgroundColor: isOverBudget
                      ? colors.danger
                      : isNearBudget
                      ? colors.warning
                      : colors.primary,
                  },
                ]}
              />
            </View>

            <View style={styles.kpiRow}>
              <View style={styles.kpiBox}>
                <Text style={styles.kpiSub}>今日支出</Text>
                <Text style={styles.kpiVal}>¥{todayExpense.toFixed(2)}</Text>
              </View>
              <View style={styles.kpiDivider} />
              <View style={styles.kpiBox}>
                <Text style={styles.kpiSub}>
                  {isOverBudget ? "已超支" : "剩余预算"}
                </Text>
                <Text
                  style={[
                    styles.kpiVal,
                    { color: isOverBudget ? colors.danger : colors.success },
                  ]}
                >
                  ¥{Math.abs(remaining).toFixed(2)}
                </Text>
              </View>
              <View style={styles.kpiDivider} />
              <View style={styles.kpiBox}>
                <Text style={styles.kpiSub}>本月收入</Text>
                <Text style={styles.kpiVal}>¥{monthIncome.toFixed(2)}</Text>
              </View>
            </View>
          </View>
        </LiquidGlass>

        {/* One-Sentence Voice & Text Quick Log */}
        <LiquidGlass radius={24} intensity={68} style={styles.cardGlass}>
          <View style={styles.cardInner}>
            <View style={styles.sectionHeaderRow}>
              <Ionicons name="sparkles" size={16} color={colors.primary} />
              <Text style={styles.sectionTitle}>一句话速记（支持全天候对话自动入账）</Text>
            </View>

            <TouchableOpacity
              activeOpacity={0.85}
              onPress={handleToggleVoiceLog}
              disabled={submittingVoice}
              style={[
                styles.voiceBtn,
                isVoiceRec && styles.voiceBtnRecording,
              ]}
            >
              {submittingVoice ? (
                <ActivityIndicator size="small" color="#FFF" />
              ) : (
                <Ionicons
                  name={isVoiceRec ? "stop-circle" : "mic"}
                  size={20}
                  color="#FFF"
                />
              )}
              <Text style={styles.voiceBtnText}>
                {submittingVoice
                  ? "正在识别消费并入账..."
                  : isVoiceRec
                  ? "正在听你说... 点击完成记账"
                  : "点击说一笔消费（例：刚喝瑞幸 19 块）"}
              </Text>
            </TouchableOpacity>

            <View style={styles.quickInputRow}>
              <TextInput
                style={styles.quickInput}
                value={quickText}
                onChangeText={setQuickText}
                placeholder="或打字：午饭牛肉面 28，打车 16..."
                placeholderTextColor={colors.textLight}
                returnKeyType="send"
                onSubmitEditing={handleQuickTextSubmit}
              />
              <TouchableOpacity
                style={[
                  styles.quickSendBtn,
                  (!quickText.trim() || submittingText) && { opacity: 0.4 },
                ]}
                disabled={!quickText.trim() || submittingText}
                onPress={handleQuickTextSubmit}
              >
                {submittingText ? (
                  <ActivityIndicator size="small" color="#FFF" />
                ) : (
                  <Text style={styles.quickSendText}>记账</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </LiquidGlass>

        {/* Category Breakdown */}
        {summary && summary.categories.length > 0 && (
          <LiquidGlass radius={24} intensity={66} style={styles.cardGlass}>
            <View style={styles.cardInner}>
              <Text style={[styles.sectionTitle, { marginBottom: 12 }]}>
                分类支出占比
              </Text>
              {summary.categories.map((cat) => {
                const meta = CATEGORY_META[cat.category] || CATEGORY_META["其他"];
                const pct = Math.round(cat.ratio * 100);
                return (
                  <View key={cat.category} style={styles.catRow}>
                    <View
                      style={[styles.catIconBox, { backgroundColor: meta.bg }]}
                    >
                      <Ionicons name={meta.icon} size={16} color={meta.color} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <View style={styles.catLabelRow}>
                        <Text style={styles.catName}>{cat.category}</Text>
                        <Text style={styles.catAmount}>
                          ¥{cat.total.toFixed(2)} · {pct}%
                        </Text>
                      </View>
                      <View style={styles.catBarTrack}>
                        <View
                          style={[
                            styles.catBarFill,
                            {
                              width: `${Math.max(4, pct)}%`,
                              backgroundColor: meta.color,
                            },
                          ]}
                        />
                      </View>
                    </View>
                  </View>
                );
              })}
            </View>
          </LiquidGlass>
        )}

        {/* Daily Ledger */}
        <View style={styles.ledgerSection}>
          <Text style={styles.ledgerHeader}>本月明细</Text>
          {groupedRecords.length === 0 ? (
            <View style={styles.emptyBox}>
              <Ionicons
                name="wallet-outline"
                size={34}
                color={colors.textLight}
              />
              <Text style={styles.emptyTitle}>还没有记账记录</Text>
              <Text style={styles.emptySub}>
                开启全天候录音时顺口说一句消费，或使用上方语音/文字速记，账单就会自动出现在这里。
              </Text>
            </View>
          ) : (
            groupedRecords.map(([dateStr, items]) => {
              const daySum = items
                .filter((i) => i.record_type !== "income")
                .reduce((acc, i) => acc + i.amount, 0);
              return (
                <View key={dateStr} style={styles.dayGroup}>
                  <View style={styles.dayHeaderRow}>
                    <Text style={styles.dayDate}>{dateStr}</Text>
                    <Text style={styles.dayTotal}>
                      支出 ¥{daySum.toFixed(2)}
                    </Text>
                  </View>
                  <View style={styles.dayList}>
                    {items.map((rec, idx) => {
                      const meta =
                        CATEGORY_META[rec.category] || CATEGORY_META["其他"];
                      const isIncome = rec.record_type === "income";
                      return (
                        <TouchableOpacity
                          key={rec.id}
                          activeOpacity={0.75}
                          onLongPress={() => handleDeleteRecord(rec)}
                          onPress={() => handleDeleteRecord(rec)}
                          style={[
                            styles.recordRow,
                            idx === items.length - 1 && { borderBottomWidth: 0 },
                          ]}
                        >
                          <View
                            style={[
                              styles.catIconBox,
                              { backgroundColor: meta.bg },
                            ]}
                          >
                            <Ionicons
                              name={meta.icon}
                              size={17}
                              color={meta.color}
                            />
                          </View>
                          <View style={{ flex: 1 }}>
                            <Text style={styles.recordItem} numberOfLines={1}>
                              {rec.item}
                            </Text>
                            <Text style={styles.recordMeta} numberOfLines={1}>
                              {rec.category}
                              {rec.merchant ? ` · ${rec.merchant}` : ""} ·{" "}
                              {SOURCE_LABELS[rec.source] || rec.source}
                            </Text>
                          </View>
                          <Text
                            style={[
                              styles.recordAmount,
                              isIncome && { color: colors.success },
                            ]}
                          >
                            {isIncome ? "+" : "-"}¥{rec.amount.toFixed(2)}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </View>
              );
            })
          )}
        </View>
      </ScrollView>

      {/* Budget Edit Modal */}
      <Modal
        visible={budgetModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setBudgetModalOpen(false)}
      >
        <View style={styles.modalMask}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>修改月度消费预算</Text>
            <Text style={styles.modalSub}>
              可随时调整，超支 80% 和 100% 时面板进度条会自动变色提醒。
            </Text>
            <TextInput
              style={styles.modalInput}
              value={budgetInput}
              onChangeText={setBudgetInput}
              keyboardType="numeric"
              placeholder="例如 3000"
              placeholderTextColor={colors.textLight}
              autoFocus
            />
            <View style={styles.modalBtnRow}>
              <TouchableOpacity
                style={styles.modalCancelBtn}
                onPress={() => setBudgetModalOpen(false)}
              >
                <Text style={styles.modalCancelText}>取消</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.modalSaveBtn}
                onPress={handleSaveBudget}
              >
                <Text style={styles.modalSaveText}>保存预算</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Manual Add Modal */}
      <Modal
        visible={manualModalOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setManualModalOpen(false)}
      >
        <View style={styles.modalMask}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>手动记一笔</Text>
            <View style={styles.typeToggleRow}>
              <TouchableOpacity
                style={[
                  styles.typeChip,
                  manualType === "expense" && styles.typeChipActive,
                ]}
                onPress={() => setManualType("expense")}
              >
                <Text
                  style={[
                    styles.typeChipText,
                    manualType === "expense" && { color: "#FFF" },
                  ]}
                >
                  支出
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.typeChip,
                  manualType === "income" && styles.typeChipActive,
                ]}
                onPress={() => setManualType("income")}
              >
                <Text
                  style={[
                    styles.typeChipText,
                    manualType === "income" && { color: "#FFF" },
                  ]}
                >
                  收入 / 报销
                </Text>
              </TouchableOpacity>
            </View>

            <TextInput
              style={styles.modalInput}
              value={manualItem}
              onChangeText={setManualItem}
              placeholder="项目名称（如：星巴克美式）"
              placeholderTextColor={colors.textLight}
            />
            <TextInput
              style={styles.modalInput}
              value={manualAmount}
              onChangeText={setManualAmount}
              keyboardType="decimal-pad"
              placeholder="金额（元，如：35.5）"
              placeholderTextColor={colors.textLight}
            />
            <View style={styles.catGrid}>
              {CATEGORIES.map((c) => {
                const active = manualCategory === c;
                return (
                  <TouchableOpacity
                    key={c}
                    onPress={() => setManualCategory(c)}
                    style={[
                      styles.catPickChip,
                      active && styles.catPickChipActive,
                    ]}
                  >
                    <Text
                      style={[
                        styles.catPickText,
                        active && { color: "#FFF" },
                      ]}
                    >
                      {c}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
            <TextInput
              style={styles.modalInput}
              value={manualNote}
              onChangeText={setManualNote}
              placeholder="备注（可选）"
              placeholderTextColor={colors.textLight}
            />
            <View style={styles.modalBtnRow}>
              <TouchableOpacity
                style={styles.modalCancelBtn}
                onPress={() => setManualModalOpen(false)}
              >
                <Text style={styles.modalCancelText}>取消</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.modalSaveBtn}
                disabled={submittingManual}
                onPress={handleSaveManual}
              >
                {submittingManual ? (
                  <ActivityIndicator size="small" color="#FFF" />
                ) : (
                  <Text style={styles.modalSaveText}>确认入账</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  scroll: { flex: 1 },
  content: { paddingBottom: 175 },
  cardGlass: { marginHorizontal: 18, marginBottom: 14 },
  cardInner: { padding: 18 },
  budgetTopRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
  },
  budgetLabel: { fontSize: 13, color: colors.textMuted, fontWeight: "500" },
  budgetBigNum: {
    fontSize: 32,
    fontWeight: "800",
    color: colors.text,
    marginTop: 4,
    letterSpacing: -0.5,
  },
  budgetChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 14,
    backgroundColor: colors.primarySoft,
  },
  budgetChipText: { fontSize: 12, fontWeight: "600", color: colors.primary },
  progressTrack: {
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.bgSubtle,
    overflow: "hidden",
    marginTop: 14,
    marginBottom: 14,
  },
  progressFill: { height: 8, borderRadius: 4 },
  kpiRow: { flexDirection: "row", alignItems: "center" },
  kpiBox: { flex: 1, alignItems: "center" },
  kpiDivider: {
    width: StyleSheet.hairlineWidth,
    height: 26,
    backgroundColor: colors.hairline,
  },
  kpiSub: { fontSize: 11, color: colors.textMuted },
  kpiVal: { fontSize: 15, fontWeight: "700", color: colors.text, marginTop: 3 },
  sectionHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginBottom: 12,
  },
  sectionTitle: { fontSize: 14, fontWeight: "700", color: colors.text },
  voiceBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: colors.primary,
    borderRadius: 18,
    paddingVertical: 13,
    paddingHorizontal: 14,
  },
  voiceBtnRecording: { backgroundColor: colors.danger },
  voiceBtnText: { color: "#FFF", fontSize: 14, fontWeight: "600" },
  quickInputRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 10,
  },
  quickInput: {
    flex: 1,
    backgroundColor: colors.bgSubtle,
    borderRadius: 14,
    paddingHorizontal: 13,
    paddingVertical: 10,
    fontSize: 14,
    color: colors.text,
  },
  quickSendBtn: {
    backgroundColor: colors.text,
    borderRadius: 14,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  quickSendText: { color: "#FFF", fontSize: 13, fontWeight: "600" },
  catRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginBottom: 11,
  },
  catIconBox: {
    width: 34,
    height: 34,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  catLabelRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 5,
  },
  catName: { fontSize: 13, fontWeight: "600", color: colors.text },
  catAmount: { fontSize: 12, color: colors.textMuted, fontWeight: "500" },
  catBarTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.bgSubtle,
    overflow: "hidden",
  },
  catBarFill: { height: 6, borderRadius: 3 },
  ledgerSection: { marginHorizontal: 18, marginTop: 4 },
  ledgerHeader: {
    fontSize: 16,
    fontWeight: "700",
    color: colors.text,
    marginBottom: 10,
  },
  emptyBox: {
    alignItems: "center",
    paddingVertical: 32,
    paddingHorizontal: 20,
    backgroundColor: colors.bgSubtle,
    borderRadius: 20,
  },
  emptyTitle: {
    fontSize: 15,
    fontWeight: "600",
    color: colors.text,
    marginTop: 10,
  },
  emptySub: {
    fontSize: 12,
    color: colors.textMuted,
    textAlign: "center",
    lineHeight: 19,
    marginTop: 6,
  },
  dayGroup: { marginBottom: 14 },
  dayHeaderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingHorizontal: 4,
    marginBottom: 6,
  },
  dayDate: { fontSize: 12, fontWeight: "600", color: colors.textMuted },
  dayTotal: { fontSize: 12, color: colors.textMuted },
  dayList: {
    backgroundColor: colors.bg,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    paddingHorizontal: 14,
  },
  recordRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.hairline,
  },
  recordItem: { fontSize: 15, fontWeight: "600", color: colors.text },
  recordMeta: { fontSize: 12, color: colors.textMuted, marginTop: 2 },
  recordAmount: { fontSize: 15, fontWeight: "700", color: colors.text },
  modalMask: {
    flex: 1,
    backgroundColor: "rgba(15, 23, 42, 0.38)",
    justifyContent: "center",
    paddingHorizontal: 22,
  },
  modalCard: {
    backgroundColor: "#FFF",
    borderRadius: 24,
    padding: 20,
    gap: 12,
  },
  modalTitle: { fontSize: 18, fontWeight: "700", color: colors.text },
  modalSub: { fontSize: 13, color: colors.textMuted, lineHeight: 19 },
  modalInput: {
    backgroundColor: colors.bgSubtle,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
    color: colors.text,
  },
  modalBtnRow: { flexDirection: "row", gap: 10, marginTop: 4 },
  modalCancelBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 14,
    backgroundColor: colors.bgSubtle,
    alignItems: "center",
  },
  modalCancelText: { fontSize: 14, fontWeight: "600", color: colors.textMuted },
  modalSaveBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 14,
    backgroundColor: colors.primary,
    alignItems: "center",
  },
  modalSaveText: { fontSize: 14, fontWeight: "600", color: "#FFF" },
  typeToggleRow: { flexDirection: "row", gap: 8 },
  typeChip: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 12,
    backgroundColor: colors.bgSubtle,
    alignItems: "center",
  },
  typeChipActive: { backgroundColor: colors.primary },
  typeChipText: { fontSize: 13, fontWeight: "600", color: colors.textMuted },
  catGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  catPickChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 12,
    backgroundColor: colors.bgSubtle,
  },
  catPickChipActive: { backgroundColor: colors.primary },
  catPickText: { fontSize: 13, fontWeight: "500", color: colors.text },
});
