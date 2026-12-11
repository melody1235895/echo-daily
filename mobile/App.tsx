import React, { useCallback, useEffect, useRef, useState } from "react";
import { Alert, StyleSheet, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { colors } from "./src/theme";
import {
  AppSettings,
  BookkeepingSummary,
  ChatMessage,
  ConversationSegment,
  DailyReport,
  PersonProfile,
  SleepSession,
  TodoItem,
  TranslationRecord,
  VoiceprintStatus,
} from "./src/types";
import {
  connectRealtimeSocket,
  DEFAULT_SETTINGS,
  fetchBookkeepingSummary,
  fetchChatMessages,
  fetchDailyReport,
  fetchPeople,
  fetchSegments,
  fetchSleepSessions,
  fetchTodos,
  fetchTranslations,
  fetchVoiceprintStatus,
  loadSettings,
  saveSettings,
  toggleTodoCompleted,
} from "./src/services/api";
import {
  notifyDailyReportUpdated,
  notifySegmentAnalyzed,
  requestNotificationPermission,
} from "./src/services/notifications";
import { AllDayRecorderEngine, RecorderState } from "./src/services/recorder";
import { FloatingDock, TabKey } from "./src/components/FloatingDock";
import { RecordScreen } from "./src/screens/RecordScreen";
import { TimelineScreen } from "./src/screens/TimelineScreen";
import { TodosScreen } from "./src/screens/TodosScreen";
import { TranslateScreen } from "./src/screens/TranslateScreen";
import { SleepScreen } from "./src/screens/SleepScreen";
import { BookkeepingScreen } from "./src/screens/BookkeepingScreen";
import { PeopleScreen } from "./src/screens/PeopleScreen";
import { InsightsScreen } from "./src/screens/InsightsScreen";
import { ChatScreen } from "./src/screens/ChatScreen";
import { SettingsScreen } from "./src/screens/SettingsScreen";

function mergeById<T extends { id: number }>(incoming: T[], prev: T[]): T[] {
  const map = new Map<number, T>();
  for (const item of incoming) {
    map.set(item.id, item);
  }
  for (const item of prev) {
    if (!map.has(item.id)) {
      map.set(item.id, item);
    }
  }
  return Array.from(map.values()).sort((a, b) => b.id - a.id);
}

export default function App() {
  const [tab, setTab] = useState<TabKey>("record");
  const [prevTab, setPrevTab] = useState<TabKey>("record");
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [settingsReady, setSettingsReady] = useState(false);

  const [segments, setSegments] = useState<ConversationSegment[]>([]);
  const [todos, setTodos] = useState<TodoItem[]>([]);
  const [translations, setTranslations] = useState<TranslationRecord[]>([]);
  const [sleepSessions, setSleepSessions] = useState<SleepSession[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [bookkeepingSummary, setBookkeepingSummary] =
    useState<BookkeepingSummary | null>(null);
  const [people, setPeople] = useState<PersonProfile[]>([]);
  const [chatInitialPrompt, setChatInitialPrompt] = useState<string | null>(null);
  const [report, setReport] = useState<DailyReport | null>(null);
  const [voiceprint, setVoiceprint] = useState<VoiceprintStatus | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const [recorderState, setRecorderState] = useState<RecorderState>({
    isRecording: false,
    isPrivacyPaused: false,
    isProcessingQueue: false,
    meteringDb: -100,
    isVoiceActive: false,
    chunkElapsedSec: 0,
    uploadedCount: 0,
    skippedSilentCount: 0,
    lastStatusText: "待机中",
    nextAutoReviewAt: null,
    logs: [],
  });

  const engineRef = useRef<AllDayRecorderEngine | null>(null);
  const notifiedSegIdsRef = useRef<Set<number>>(new Set());

  const settingsRef = useRef<AppSettings>(DEFAULT_SETTINGS);
  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  const ingestSegment = useCallback(
    (seg: ConversationSegment, shouldNotify: boolean) => {
      setSegments((prev) => mergeById([seg], prev));
      if (seg.todos && seg.todos.length > 0) {
        setTodos((prev) => mergeById(seg.todos, prev));
      }
      // Refresh bookkeeping & people CRM in background when a new segment lands
      fetchBookkeepingSummary(settingsRef.current)
        .then((bk) => setBookkeepingSummary(bk))
        .catch(() => {});
      fetchPeople(settingsRef.current)
        .then((ppl) => setPeople(mergeById(ppl, [])))
        .catch(() => {});

      if (shouldNotify && !notifiedSegIdsRef.current.has(seg.id)) {
        notifiedSegIdsRef.current.add(seg.id);
        notifySegmentAnalyzed(seg).catch(() => {});
      }
    },
    []
  );

  const navigateTo = useCallback(
    (next: TabKey) => {
      if (next === "chat" && tab !== "chat") {
        setPrevTab(tab);
      }
      setTab(next);
    },
    [tab]
  );

  const refreshAll = useCallback(async (cfg: AppSettings) => {
    setRefreshing(true);
    try {
      const [segs, td, rep, vp, trs, slps, chats, bk, ppl] = await Promise.all([
        fetchSegments(cfg).catch(() => []),
        fetchTodos(cfg).catch(() => []),
        fetchDailyReport(cfg).catch(() => null),
        fetchVoiceprintStatus(cfg).catch(() => null),
        fetchTranslations(cfg).catch(() => []),
        fetchSleepSessions(cfg).catch(() => []),
        fetchChatMessages(cfg).catch(() => []),
        fetchBookkeepingSummary(cfg).catch(() => null),
        fetchPeople(cfg).catch(() => []),
      ]);
      setSegments(mergeById(segs, []));
      setTodos(mergeById(td, []));
      setReport(rep);
      setVoiceprint(vp);
      setTranslations(mergeById(trs, []));
      setSleepSessions(mergeById(slps, []));
      setChatMessages(chats);
      setBookkeepingSummary(bk);
      setPeople(mergeById(ppl, []));
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    (async () => {
      await requestNotificationPermission();
      const loaded = await loadSettings();
      setSettings(loaded);
      setSettingsReady(true);
      await refreshAll(loaded);
    })();
  }, [refreshAll]);

  useEffect(() => {
    if (!settingsReady) return;

    if (!engineRef.current) {
      engineRef.current = new AllDayRecorderEngine(
        settings,
        (nextState) => setRecorderState(nextState),
        (newSeg) => ingestSegment(newSeg, false),
        (newReport) => {
          setReport(newReport);
          notifyDailyReportUpdated(newReport).catch(() => {});
        }
      );
    } else {
      engineRef.current.updateSettings(settings);
    }

    const disconnect = connectRealtimeSocket(
      settings,
      (seg) => ingestSegment(seg, true),
      (updatedReport) => {
        setReport(updatedReport);
        notifyDailyReportUpdated(updatedReport).catch(() => {});
      }
    );

    return () => disconnect();
  }, [settings, settingsReady, ingestSegment]);

  const handleToggleRecord = async () => {
    try {
      if (recorderState.isRecording) {
        await engineRef.current?.stop();
      } else {
        await engineRef.current?.start();
      }
    } catch (err) {
      Alert.alert("录音控制失败", (err as Error).message);
    }
  };

  const handleTogglePrivacy = async () => {
    try {
      await engineRef.current?.togglePrivacyPause();
    } catch (err) {
      Alert.alert("操作失败", (err as Error).message);
    }
  };

  const handleToggleTodo = async (todo: TodoItem) => {
    const nextDone = !todo.completed;
    setTodos((prev) =>
      prev.map((t) => (t.id === todo.id ? { ...t, completed: nextDone } : t))
    );
    try {
      await toggleTodoCompleted(settings, todo.id, nextDone);
    } catch {
      setTodos((prev) =>
        prev.map((t) => (t.id === todo.id ? { ...t, completed: !nextDone } : t))
      );
    }
  };

  const handleUpdateBudget = async (monthlyBudget: number) => {
    const next = { ...settings, monthlyBudget };
    setSettings(next);
    await saveSettings(next);
  };

  const handleAskDeepSeekAboutPerson = (person: PersonProfile) => {
    const prompt = `我马上要见「${person.name}」（${person.relation_role}），请结合我之前和 TA 的对话记忆、已知事实和待跟进承诺，帮我总结见面前需要注意的要点和开场话题。`;
    setChatInitialPrompt(prompt);
    navigateTo("chat");
  };

  const pendingTodoCount = todos.filter((t) => !t.completed).length;

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.root} edges={["top", "left", "right"]}>
        <StatusBar style="dark" />
        <View style={styles.body}>
          {tab === "record" && (
            <RecordScreen
              settings={settings}
              recorderState={recorderState}
              voiceprint={voiceprint}
              segmentCount={segments.length}
              pendingTodoCount={pendingTodoCount}
              onStart={() => engineRef.current!.start()}
              onStop={() => engineRef.current!.stop()}
              onCheckpoint={() => engineRef.current!.checkpointAndAnalyze()}
              onTogglePrivacy={handleTogglePrivacy}
              onVoiceprintUpdated={setVoiceprint}
              onUndoSuccess={() => refreshAll(settings)}
              onNavigate={navigateTo}
            />
          )}
          {tab === "timeline" && (
            <TimelineScreen
              segments={segments}
              pendingTodoCount={pendingTodoCount}
              refreshing={refreshing}
              voiceprintEnrolled={Boolean(voiceprint?.enrolled)}
              onRefresh={() => refreshAll(settings)}
              onSwitchToTodos={() => setTab("todos")}
              onOpenSettings={() => setTab("settings")}
            />
          )}
          {tab === "todos" && (
            <TodosScreen
              todos={todos}
              segmentCount={segments.length}
              refreshing={refreshing}
              voiceprintEnrolled={Boolean(voiceprint?.enrolled)}
              onRefresh={() => refreshAll(settings)}
              onToggle={handleToggleTodo}
              onSwitchToTimeline={() => setTab("timeline")}
              onOpenSettings={() => setTab("settings")}
            />
          )}
          {tab === "translate" && (
            <TranslateScreen
              settings={settings}
              records={translations}
              refreshing={refreshing}
              isDaytimeRecording={recorderState.isRecording}
              voiceprintEnrolled={Boolean(voiceprint?.enrolled)}
              onRefresh={() => refreshAll(settings)}
              onRecordAdded={(rec) =>
                setTranslations((prev) => mergeById([rec], prev))
              }
              onRecordDeleted={(id) =>
                setTranslations((prev) => prev.filter((x) => x.id !== id))
              }
              onStopDaytimeRecording={() => engineRef.current!.stop()}
              onOpenSettings={() => setTab("settings")}
            />
          )}
          {tab === "sleep" && (
            <SleepScreen
              settings={settings}
              sessions={sleepSessions}
              refreshing={refreshing}
              isDaytimeRecording={recorderState.isRecording}
              voiceprintEnrolled={Boolean(voiceprint?.enrolled)}
              onRefresh={() => refreshAll(settings)}
              onSessionUpdated={(s) =>
                setSleepSessions((prev) => mergeById([s], prev))
              }
              onStopDaytimeRecording={() => engineRef.current!.stop()}
              onOpenSettings={() => setTab("settings")}
            />
          )}
          {tab === "bookkeeping" && (
            <BookkeepingScreen
              settings={settings}
              summary={bookkeepingSummary}
              refreshing={refreshing}
              isDaytimeRecording={recorderState.isRecording}
              voiceprintEnrolled={Boolean(voiceprint?.enrolled)}
              onRefresh={() => refreshAll(settings)}
              onUpdateBudget={handleUpdateBudget}
              onStopDaytimeRecording={() => engineRef.current!.stop()}
              onOpenSettings={() => setTab("settings")}
            />
          )}
          {tab === "people" && (
            <PeopleScreen
              settings={settings}
              people={people}
              refreshing={refreshing}
              voiceprintEnrolled={Boolean(voiceprint?.enrolled)}
              onRefresh={() => refreshAll(settings)}
              onAskDeepSeekAboutPerson={handleAskDeepSeekAboutPerson}
              onOpenSettings={() => setTab("settings")}
            />
          )}
          {tab === "insights" && (
            <InsightsScreen
              settings={settings}
              report={report}
              refreshing={refreshing}
              voiceprintEnrolled={Boolean(voiceprint?.enrolled)}
              onRefresh={() => refreshAll(settings)}
              onReportGenerated={setReport}
              onOpenChat={() => navigateTo("chat")}
              onOpenSettings={() => navigateTo("settings")}
            />
          )}
          {tab === "chat" && (
            <ChatScreen
              settings={settings}
              messages={chatMessages}
              segmentCount={segments.length}
              initialPrompt={chatInitialPrompt}
              onConsumeInitialPrompt={() => setChatInitialPrompt(null)}
              onMessagesChanged={setChatMessages}
              onBack={() => setTab(prevTab)}
            />
          )}
          {tab === "settings" && (
            <SettingsScreen
              settings={settings}
              voiceprintEnrolled={Boolean(voiceprint?.enrolled)}
              onChange={(next) => {
                setSettings(next);
                refreshAll(next);
              }}
            />
          )}
        </View>

        {tab !== "chat" && (
          <FloatingDock
            activeTab={tab}
            onSelectTab={navigateTo}
            recorderState={recorderState}
            pendingTodoCount={pendingTodoCount}
            onToggleRecord={handleToggleRecord}
            onTogglePrivacy={handleTogglePrivacy}
          />
        )}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  body: { flex: 1 },
});
