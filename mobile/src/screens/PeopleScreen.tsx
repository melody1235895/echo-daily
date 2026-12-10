import React, { useMemo, useState } from "react";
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
import { Ionicons } from "@expo/vector-icons";
import { colors } from "../theme";
import { AppSettings, PersonProfile } from "../types";
import {
  createOrUpdatePerson,
  deletePersonApi,
  mergePeopleApi,
} from "../services/api";
import { GlassHeader } from "../components/GlassHeader";
import { LiquidGlass } from "../components/LiquidGlass";

const DEFAULT_ROLES = ["客户", "同事", "朋友", "家人", "合作方", "熟人"];

function moodColor(score: number): string {
  if (score >= 0.35) return colors.success;
  if (score <= -0.15) return colors.danger;
  return colors.primary;
}

function moodLabel(score: number): string {
  if (score >= 0.4) return "融洽积极";
  if (score >= 0.1) return "平稳友好";
  if (score <= -0.15) return "略显紧张";
  return "中性日常";
}

interface Props {
  settings: AppSettings;
  people: PersonProfile[];
  refreshing: boolean;
  voiceprintEnrolled: boolean;
  onRefresh: () => void;
  onAskDeepSeekAboutPerson: (person: PersonProfile) => void;
  onOpenSettings: () => void;
}

export const PeopleScreen: React.FC<Props> = ({
  settings,
  people,
  refreshing,
  voiceprintEnrolled,
  onRefresh,
  onAskDeepSeekAboutPerson,
  onOpenSettings,
}) => {
  const [roleFilter, setRoleFilter] = useState<string>("全部");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedPerson, setSelectedPerson] = useState<PersonProfile | null>(
    null
  );
  const [mergingMode, setMergingMode] = useState(false);
  const [mergingBusy, setMergingBusy] = useState(false);

  // Add person modal
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newRole, setNewRole] = useState("朋友");
  const [newFact, setNewFact] = useState("");
  const [savingNew, setSavingNew] = useState(false);

  const uniquePeople = useMemo(() => {
    return Array.from(new Map(people.map((p) => [p.id, p])).values());
  }, [people]);

  const roleTabs = useMemo(() => {
    const set = new Set<string>(["全部"]);
    for (const p of uniquePeople) {
      if (p.relation_role) set.add(p.relation_role);
    }
    return Array.from(set);
  }, [uniquePeople]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return uniquePeople.filter((p) => {
      if (roleFilter !== "全部" && p.relation_role !== roleFilter) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.relation_role.toLowerCase().includes(q) ||
        p.facts.some((f) => f.toLowerCase().includes(q)) ||
        p.commitments.some((c) => c.toLowerCase().includes(q))
      );
    });
  }, [uniquePeople, roleFilter, searchQuery]);

  const totalCommitments = useMemo(
    () => uniquePeople.reduce((acc, p) => acc + p.commitments.length, 0),
    [uniquePeople]
  );

  const handleAddPerson = async () => {
    if (!newName.trim()) {
      Alert.alert("请输入姓名或称呼");
      return;
    }
    setSavingNew(true);
    try {
      await createOrUpdatePerson(settings, {
        name: newName.trim(),
        relation_role: newRole,
        facts: newFact.trim() ? [newFact.trim()] : [],
      });
      setNewName("");
      setNewFact("");
      setAddModalOpen(false);
      onRefresh();
    } catch (err) {
      Alert.alert("保存失败", (err as Error).message);
    } finally {
      setSavingNew(false);
    }
  };

  const handleMergeInto = async (target: PersonProfile) => {
    if (!selectedPerson) return;
    Alert.alert(
      "确认合并重复人物？",
      `将「${selectedPerson.name}」的全部记忆、承诺和互动记录合并到「${target.name}」名下？`,
      [
        { text: "取消", style: "cancel" },
        {
          text: "确认合并",
          onPress: async () => {
            setMergingBusy(true);
            try {
              const merged = await mergePeopleApi(
                settings,
                selectedPerson.id,
                target.id
              );
              setMergingMode(false);
              setSelectedPerson(merged);
              onRefresh();
            } catch (err) {
              Alert.alert("合并失败", (err as Error).message);
            } finally {
              setMergingBusy(false);
            }
          },
        },
      ]
    );
  };

  const handleDeletePerson = (person: PersonProfile) => {
    Alert.alert(
      `删除「${person.name}」？`,
      "删除后将清空该人物的档案与互动记录（不影响原始对话时间线）。",
      [
        { text: "取消", style: "cancel" },
        {
          text: "删除",
          style: "destructive",
          onPress: async () => {
            try {
              await deletePersonApi(settings, person.id);
              setSelectedPerson(null);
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
          title="人物图谱"
          voiceprintEnrolled={voiceprintEnrolled}
          onAvatarPress={onOpenSettings}
          actions={[
            {
              icon: "person-add-outline",
              onPress: () => setAddModalOpen(true),
              color: colors.primary,
            },
          ]}
        />

        {/* Summary Banner */}
        <LiquidGlass radius={24} intensity={70} style={styles.summaryGlass}>
          <View style={styles.summaryInner}>
            <View style={styles.summaryStat}>
              <Text style={styles.summaryNum}>{uniquePeople.length}</Text>
              <Text style={styles.summaryLabel}>已沉淀人物</Text>
            </View>
            <View style={styles.summaryDivider} />
            <View style={styles.summaryStat}>
              <Text
                style={[
                  styles.summaryNum,
                  totalCommitments > 0 && { color: colors.warning },
                ]}
              >
                {totalCommitments}
              </Text>
              <Text style={styles.summaryLabel}>待跟进承诺</Text>
            </View>
            <View style={styles.summaryDivider} />
            <View style={styles.summaryStat}>
              <Text style={styles.summaryNum}>
                {Math.max(0, roleTabs.length - 1)}
              </Text>
              <Text style={styles.summaryLabel}>关系圈层</Text>
            </View>
          </View>
        </LiquidGlass>

        {/* Search Input */}
        <View style={styles.searchWrap}>
          <Ionicons name="search" size={16} color={colors.textLight} />
          <TextInput
            style={styles.searchInput}
            value={searchQuery}
            onChangeText={setSearchQuery}
            placeholder="搜索姓名、关系、喜好或承诺..."
            placeholderTextColor={colors.textLight}
          />
          {searchQuery.length > 0 && (
            <TouchableOpacity onPress={() => setSearchQuery("")}>
              <Ionicons name="close-circle" size={17} color={colors.textLight} />
            </TouchableOpacity>
          )}
        </View>

        {/* Role Filter Chips */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.roleScroll}
        >
          {roleTabs.map((r) => {
            const active = roleFilter === r;
            return (
              <TouchableOpacity
                key={r}
                onPress={() => setRoleFilter(r)}
                style={[styles.roleChip, active && styles.roleChipActive]}
              >
                <Text
                  style={[styles.roleChipText, active && { color: "#FFF" }]}
                >
                  {r}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>

        {/* People Cards */}
        <View style={styles.listWrap}>
          {filtered.length === 0 ? (
            <View style={styles.emptyBox}>
              <Ionicons
                name="people-outline"
                size={36}
                color={colors.textLight}
              />
              <Text style={styles.emptyTitle}>
                {uniquePeople.length === 0
                  ? "还没有自动识别到人物"
                  : "没有匹配的人物"}
              </Text>
              <Text style={styles.emptySub}>
                当你在日常录音中提到具体人名（如「张总」「林经理」「小王」），Agent 会自动沉淀 TA 的偏好、互动氛围和你答应过的承诺。
              </Text>
            </View>
          ) : (
            filtered.map((person) => {
              const mColor = moodColor(person.avg_mood_score);
              return (
                <TouchableOpacity
                  key={person.id}
                  activeOpacity={0.85}
                  onPress={() => {
                    setMergingMode(false);
                    setSelectedPerson(person);
                  }}
                >
                  <LiquidGlass
                    radius={22}
                    intensity={66}
                    style={styles.personGlass}
                  >
                    <View style={styles.personCard}>
                      <View style={styles.personTop}>
                        <View style={styles.avatarCircle}>
                          <Text style={styles.avatarText}>
                            {person.name.slice(0, 1)}
                          </Text>
                          <View
                            style={[
                              styles.moodDot,
                              { backgroundColor: mColor },
                            ]}
                          />
                        </View>

                        <View style={{ flex: 1 }}>
                          <View style={styles.nameRow}>
                            <Text style={styles.personName}>{person.name}</Text>
                            <View style={styles.roleBadge}>
                              <Text style={styles.roleBadgeText}>
                                {person.relation_role}
                              </Text>
                            </View>
                          </View>
                          <Text style={styles.personMeta}>
                            互动 {person.interaction_count} 次 ·{" "}
                            {moodLabel(person.avg_mood_score)}
                          </Text>
                        </View>

                        <Ionicons
                          name="chevron-forward"
                          size={18}
                          color={colors.textLight}
                        />
                      </View>

                      {person.last_summary ? (
                        <Text style={styles.personSummary} numberOfLines={2}>
                          最近：{person.last_summary}
                        </Text>
                      ) : null}

                      {person.commitments.length > 0 && (
                        <View style={styles.commitBadgeRow}>
                          <Ionicons
                            name="flag"
                            size={12}
                            color={colors.warning}
                          />
                          <Text style={styles.commitBadgeText} numberOfLines={1}>
                            待跟进承诺：{person.commitments[0]}
                            {person.commitments.length > 1
                              ? ` 等 ${person.commitments.length} 项`
                              : ""}
                          </Text>
                        </View>
                      )}
                    </View>
                  </LiquidGlass>
                </TouchableOpacity>
              );
            })
          )}
        </View>
      </ScrollView>

      {/* Person Detail Modal */}
      <Modal
        visible={Boolean(selectedPerson)}
        transparent
        animationType="slide"
        onRequestClose={() => setSelectedPerson(null)}
      >
        {selectedPerson && (
          <View style={styles.detailMask}>
            <View style={styles.detailSheet}>
              <View style={styles.detailHeader}>
                <View style={styles.avatarCircle}>
                  <Text style={styles.avatarText}>
                    {selectedPerson.name.slice(0, 1)}
                  </Text>
                </View>
                <View style={{ flex: 1 }}>
                  <View style={styles.nameRow}>
                    <Text style={styles.detailName}>{selectedPerson.name}</Text>
                    <View style={styles.roleBadge}>
                      <Text style={styles.roleBadgeText}>
                        {selectedPerson.relation_role}
                      </Text>
                    </View>
                  </View>
                  <Text style={styles.personMeta}>
                    互动 {selectedPerson.interaction_count} 次 ·{" "}
                    {moodLabel(selectedPerson.avg_mood_score)}
                  </Text>
                </View>
                <TouchableOpacity
                  onPress={() => setSelectedPerson(null)}
                  style={styles.closeBtn}
                >
                  <Ionicons name="close" size={22} color={colors.textMuted} />
                </TouchableOpacity>
              </View>

              {/* 1-tap DeepSeek meeting prep button */}
              <TouchableOpacity
                activeOpacity={0.85}
                style={styles.askDeepSeekBtn}
                onPress={() => {
                  const p = selectedPerson;
                  setSelectedPerson(null);
                  onAskDeepSeekAboutPerson(p);
                }}
              >
                <Ionicons name="sparkles" size={18} color="#FFF" />
                <Text style={styles.askDeepSeekText}>
                  见 TA 前问 DeepSeek（梳理要点与承诺）
                </Text>
              </TouchableOpacity>

              <ScrollView
                style={styles.detailScroll}
                showsVerticalScrollIndicator={false}
              >
                {mergingMode ? (
                  <View style={styles.mergeBox}>
                    <Text style={styles.detailSectionTitle}>
                      选择要合并到的目标人物：
                    </Text>
                    {mergingBusy ? (
                      <ActivityIndicator
                        size="small"
                        color={colors.primary}
                        style={{ marginVertical: 14 }}
                      />
                    ) : (
                      uniquePeople
                        .filter((p) => p.id !== selectedPerson.id)
                        .map((other) => (
                          <TouchableOpacity
                            key={other.id}
                            style={styles.mergeTargetRow}
                            onPress={() => handleMergeInto(other)}
                          >
                            <Text style={styles.mergeTargetName}>
                              {other.name}（{other.relation_role}）
                            </Text>
                            <Ionicons
                              name="git-merge-outline"
                              size={18}
                              color={colors.primary}
                            />
                          </TouchableOpacity>
                        ))
                    )}
                    <TouchableOpacity
                      style={styles.mergeCancelBtn}
                      onPress={() => setMergingMode(false)}
                    >
                      <Text style={styles.mergeCancelText}>取消合并</Text>
                    </TouchableOpacity>
                  </View>
                ) : (
                  <>
                    {/* Commitments */}
                    <Text style={styles.detailSectionTitle}>
                      待跟进承诺 ({selectedPerson.commitments.length})
                    </Text>
                    {selectedPerson.commitments.length === 0 ? (
                      <Text style={styles.detailEmpty}>暂无未完成的口头承诺</Text>
                    ) : (
                      selectedPerson.commitments.map((c, idx) => (
                        <View key={idx} style={styles.bulletRow}>
                          <Ionicons
                            name="flag-outline"
                            size={15}
                            color={colors.warning}
                          />
                          <Text style={styles.bulletText}>{c}</Text>
                        </View>
                      ))
                    )}

                    {/* Facts */}
                    <Text style={styles.detailSectionTitle}>
                      画像与关键事实 ({selectedPerson.facts.length})
                    </Text>
                    {selectedPerson.facts.length === 0 ? (
                      <Text style={styles.detailEmpty}>
                        随着日常对话积累，系统会自动补充 TA 的偏好与背景
                      </Text>
                    ) : (
                      selectedPerson.facts.map((f, idx) => (
                        <View key={idx} style={styles.bulletRow}>
                          <Ionicons
                            name="ellipse"
                            size={7}
                            color={colors.primary}
                            style={{ marginTop: 6 }}
                          />
                          <Text style={styles.bulletText}>{f}</Text>
                        </View>
                      ))
                    )}

                    {/* Recent Interactions */}
                    <Text style={styles.detailSectionTitle}>
                      近期互动轨迹 ({selectedPerson.recent_interactions.length})
                    </Text>
                    {selectedPerson.recent_interactions.length === 0 ? (
                      <Text style={styles.detailEmpty}>暂无互动记录</Text>
                    ) : (
                      selectedPerson.recent_interactions.map((inter) => (
                        <View key={inter.id} style={styles.interCard}>
                          <Text style={styles.interDate}>{inter.date_str}</Text>
                          <Text style={styles.interSummary}>
                            {inter.summary}
                          </Text>
                        </View>
                      ))
                    )}
                  </>
                )}
              </ScrollView>

              <View style={styles.detailFooterRow}>
                {uniquePeople.length > 1 && !mergingMode && (
                  <TouchableOpacity
                    style={styles.footerSecondaryBtn}
                    onPress={() => setMergingMode(true)}
                  >
                    <Ionicons
                      name="git-merge-outline"
                      size={16}
                      color={colors.primary}
                    />
                    <Text
                      style={[
                        styles.footerBtnText,
                        { color: colors.primary },
                      ]}
                    >
                      合并重复别名
                    </Text>
                  </TouchableOpacity>
                )}
                <TouchableOpacity
                  style={styles.footerDangerBtn}
                  onPress={() => handleDeletePerson(selectedPerson)}
                >
                  <Ionicons
                    name="trash-outline"
                    size={16}
                    color={colors.danger}
                  />
                  <Text
                    style={[styles.footerBtnText, { color: colors.danger }]}
                  >
                    删除档案
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        )}
      </Modal>

      {/* Add Person Modal */}
      <Modal
        visible={addModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setAddModalOpen(false)}
      >
        <View style={styles.modalMask}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>添加人物档案</Text>
            <TextInput
              style={styles.modalInput}
              value={newName}
              onChangeText={setNewName}
              placeholder="姓名或称呼（如：张总、陈医生）"
              placeholderTextColor={colors.textLight}
            />
            <View style={styles.rolePickGrid}>
              {DEFAULT_ROLES.map((r) => {
                const active = newRole === r;
                return (
                  <TouchableOpacity
                    key={r}
                    onPress={() => setNewRole(r)}
                    style={[
                      styles.rolePickChip,
                      active && styles.rolePickChipActive,
                    ]}
                  >
                    <Text
                      style={[
                        styles.rolePickText,
                        active && { color: "#FFF" },
                      ]}
                    >
                      {r}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
            <TextInput
              style={styles.modalInput}
              value={newFact}
              onChangeText={setNewFact}
              placeholder="备注一条偏好或背景（可选）"
              placeholderTextColor={colors.textLight}
            />
            <View style={styles.modalBtnRow}>
              <TouchableOpacity
                style={styles.modalCancelBtn}
                onPress={() => setAddModalOpen(false)}
              >
                <Text style={styles.modalCancelText}>取消</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.modalSaveBtn}
                disabled={savingNew}
                onPress={handleAddPerson}
              >
                {savingNew ? (
                  <ActivityIndicator size="small" color="#FFF" />
                ) : (
                  <Text style={styles.modalSaveText}>保存人物</Text>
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
  summaryGlass: { marginHorizontal: 18, marginBottom: 14 },
  summaryInner: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 16,
  },
  summaryStat: { flex: 1, alignItems: "center" },
  summaryDivider: {
    width: StyleSheet.hairlineWidth,
    height: 28,
    backgroundColor: colors.hairline,
  },
  summaryNum: { fontSize: 22, fontWeight: "800", color: colors.text },
  summaryLabel: { fontSize: 11, color: colors.textMuted, marginTop: 3 },
  searchWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginHorizontal: 18,
    marginBottom: 10,
    backgroundColor: colors.bgSubtle,
    borderRadius: 16,
    paddingHorizontal: 13,
    paddingVertical: 9,
  },
  searchInput: { flex: 1, fontSize: 14, color: colors.text },
  roleScroll: { paddingHorizontal: 18, gap: 8, marginBottom: 14 },
  roleChip: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 16,
    backgroundColor: colors.bgSubtle,
  },
  roleChipActive: { backgroundColor: colors.primary },
  roleChipText: { fontSize: 13, fontWeight: "600", color: colors.textMuted },
  listWrap: { paddingHorizontal: 18, gap: 12 },
  emptyBox: {
    alignItems: "center",
    paddingVertical: 36,
    paddingHorizontal: 22,
    backgroundColor: colors.bgSubtle,
    borderRadius: 22,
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
  personGlass: { width: "100%" },
  personCard: { padding: 16 },
  personTop: { flexDirection: "row", alignItems: "center", gap: 12 },
  avatarCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.primarySoft,
    alignItems: "center",
    justifyContent: "center",
  },
  avatarText: { fontSize: 18, fontWeight: "700", color: colors.primary },
  moodDot: {
    position: "absolute",
    right: 0,
    bottom: 0,
    width: 12,
    height: 12,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: "#FFF",
  },
  nameRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  personName: { fontSize: 16, fontWeight: "700", color: colors.text },
  roleBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 8,
    backgroundColor: colors.bgSubtle,
  },
  roleBadgeText: { fontSize: 11, fontWeight: "600", color: colors.textMuted },
  personMeta: { fontSize: 12, color: colors.textMuted, marginTop: 3 },
  personSummary: {
    fontSize: 13,
    color: colors.text,
    lineHeight: 19,
    marginTop: 10,
  },
  commitBadgeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 9,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    backgroundColor: colors.warningSoft,
  },
  commitBadgeText: {
    flex: 1,
    fontSize: 12,
    fontWeight: "600",
    color: "#B45309",
  },
  detailMask: {
    flex: 1,
    backgroundColor: "rgba(15, 23, 42, 0.42)",
    justifyContent: "flex-end",
  },
  detailSheet: {
    backgroundColor: "#FFF",
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    padding: 20,
    maxHeight: "84%",
  },
  detailHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginBottom: 14,
  },
  detailName: { fontSize: 20, fontWeight: "800", color: colors.text },
  closeBtn: { padding: 6 },
  askDeepSeekBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: colors.primary,
    borderRadius: 18,
    paddingVertical: 13,
    marginBottom: 14,
  },
  askDeepSeekText: { color: "#FFF", fontSize: 14, fontWeight: "700" },
  detailScroll: { maxHeight: 380 },
  detailSectionTitle: {
    fontSize: 14,
    fontWeight: "700",
    color: colors.text,
    marginTop: 12,
    marginBottom: 8,
  },
  detailEmpty: { fontSize: 13, color: colors.textLight, marginBottom: 6 },
  bulletRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    marginBottom: 7,
  },
  bulletText: { flex: 1, fontSize: 14, color: colors.text, lineHeight: 20 },
  interCard: {
    backgroundColor: colors.bgSubtle,
    borderRadius: 14,
    padding: 12,
    marginBottom: 8,
  },
  interDate: { fontSize: 11, fontWeight: "600", color: colors.textMuted },
  interSummary: {
    fontSize: 13,
    color: colors.text,
    lineHeight: 19,
    marginTop: 4,
  },
  mergeBox: { paddingVertical: 6 },
  mergeTargetRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 12,
    paddingHorizontal: 14,
    backgroundColor: colors.bgSubtle,
    borderRadius: 14,
    marginBottom: 8,
  },
  mergeTargetName: { fontSize: 14, fontWeight: "600", color: colors.text },
  mergeCancelBtn: {
    alignItems: "center",
    paddingVertical: 10,
    marginTop: 6,
  },
  mergeCancelText: { fontSize: 13, color: colors.textMuted, fontWeight: "600" },
  detailFooterRow: {
    flexDirection: "row",
    gap: 10,
    marginTop: 14,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.hairline,
  },
  footerSecondaryBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 11,
    borderRadius: 14,
    backgroundColor: colors.primarySoft,
  },
  footerDangerBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 11,
    borderRadius: 14,
    backgroundColor: colors.dangerSoft,
  },
  footerBtnText: { fontSize: 13, fontWeight: "600" },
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
  modalInput: {
    backgroundColor: colors.bgSubtle,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
    color: colors.text,
  },
  rolePickGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  rolePickChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 12,
    backgroundColor: colors.bgSubtle,
  },
  rolePickChipActive: { backgroundColor: colors.primary },
  rolePickText: { fontSize: 13, fontWeight: "500", color: colors.text },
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
});
