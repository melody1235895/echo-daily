import AsyncStorage from "@react-native-async-storage/async-storage";
import { File } from "expo-file-system";
import {
  AppSettings,
  BookkeepingSummary,
  ChatMessage,
  ConversationSegment,
  DailyReport,
  ExpenseRecord,
  PersonProfile,
  SleepSession,
  TodoItem,
  TranslationRecord,
  VoiceprintStatus,
} from "../types";
import {
  localCheckHealth,
  localClearChatMessages,
  localCreateManualExpense,
  localCreateOrUpdatePerson,
  localDeleteExpense,
  localDeletePerson,
  localDeleteTranslation,
  localEndSleep,
  localFetchBookkeepingSummary,
  localFetchChatMessages,
  localFetchDailyReport,
  localFetchPeople,
  localFetchSegments,
  localFetchSleepSessions,
  localFetchTodos,
  localFetchTranslations,
  localFetchVoiceprint,
  localGenerateDailyReport,
  localManualSleep,
  localMergePeople,
  localQuickExpenseAudio,
  localQuickExpenseText,
  localSaveVoiceprint,
  localSendChatMessage,
  localStartSleep,
  localToggleTodo,
  localTranslateAudio,
  localTranslateText,
  localUndoRecentMinutes,
  localUploadAudioChunk,
  localUploadSleepClip,
} from "./localEngine";

const SETTINGS_KEY = "@echo_daily_settings_v2";

export const DEFAULT_SETTINGS: AppSettings = {
  storageMode: "local",
  siliconflowApiKey: "",
  deepseekApiKey: "",
  asrBaseUrl: "https://api.siliconflow.cn/v1",
  asrModel: "FunAudioLLM/SenseVoiceSmall",
  llmBaseUrl: "https://api.deepseek.com",
  llmModel: "deepseek-chat",
  apiBaseUrl: "https://echodaily-backend.onrender.com",
  apiToken: "",
  chunkDurationSec: 25,
  vadThresholdDb: -58,
  autoReviewIntervalHours: 3,
  monthlyBudget: 3000,
};

function isLocalMode(settings: AppSettings): boolean {
  return settings.storageMode !== "cloud";
}

export async function loadSettings(): Promise<AppSettings> {
  try {
    const raw = await AsyncStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const merged = { ...DEFAULT_SETTINGS, ...JSON.parse(raw) } as AppSettings;
      // v2.1 migration: enforce <=25s chunk for SenseVoiceSmall 30s window & -58dB VAD
      if (merged.chunkDurationSec > 30) {
        merged.chunkDurationSec = 25;
      }
      if (merged.vadThresholdDb === -48) {
        merged.vadThresholdDb = -58;
      }
      return merged;
    }
    // Migrate legacy v1 settings if present, defaulting storageMode to "local"
    const legacy = await AsyncStorage.getItem("@echo_daily_settings_v1");
    if (legacy) {
      const parsed = JSON.parse(legacy);
      return {
        ...DEFAULT_SETTINGS,
        ...parsed,
        storageMode: "local",
        chunkDurationSec: 25,
        vadThresholdDb: -58,
      };
    }
    return DEFAULT_SETTINGS;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

function buildHeaders(settings: AppSettings, extra?: Record<string, string>) {
  const headers: Record<string, string> = { ...(extra || {}) };
  if (settings.apiToken) {
    headers["X-API-Token"] = settings.apiToken;
  }
  return headers;
}

function cleanUrl(base: string): string {
  return base.trim().replace(/\/+$/, "");
}

export async function checkHealth(settings: AppSettings): Promise<{
  status: string;
  provider: string;
  burn_after_reading: boolean;
}> {
  if (isLocalMode(settings)) {
    return localCheckHealth(settings);
  }
  const resp = await fetch(`${cleanUrl(settings.apiBaseUrl)}/api/health`, {
    headers: buildHeaders(settings),
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

export async function fetchVoiceprintStatus(
  settings: AppSettings
): Promise<VoiceprintStatus> {
  if (isLocalMode(settings)) {
    return localFetchVoiceprint();
  }
  const resp = await fetch(`${cleanUrl(settings.apiBaseUrl)}/api/voiceprint`, {
    headers: buildHeaders(settings),
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

export async function uploadVoiceprint(
  settings: AppSettings,
  fileUri: string,
  durationSec: number
): Promise<VoiceprintStatus> {
  if (isLocalMode(settings)) {
    return localSaveVoiceprint(durationSec);
  }
  const form = new FormData();
  form.append("file", new File(fileUri));
  form.append("duration_sec", String(durationSec));
  form.append("user_label", "我");

  const resp = await fetch(`${cleanUrl(settings.apiBaseUrl)}/api/voiceprint`, {
    method: "POST",
    headers: buildHeaders(settings),
    body: form,
  });
  if (!resp.ok) throw new Error(`声纹上传失败: HTTP ${resp.status}`);
  return resp.json();
}

export async function uploadAudioChunk(
  settings: AppSettings,
  fileUri: string,
  startedAtIso: string,
  endedAtIso: string,
  durationSec: number
): Promise<ConversationSegment | null> {
  if (isLocalMode(settings)) {
    return localUploadAudioChunk(
      settings,
      fileUri,
      startedAtIso,
      endedAtIso,
      durationSec
    );
  }
  const form = new FormData();
  form.append("file", new File(fileUri));
  form.append("started_at", startedAtIso);
  form.append("ended_at", endedAtIso);
  form.append("duration_sec", String(durationSec));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90000);
  try {
    const resp = await fetch(
      `${cleanUrl(settings.apiBaseUrl)}/api/audio/chunk`,
      {
        method: "POST",
        headers: buildHeaders(settings),
        body: form,
        signal: controller.signal,
      }
    );
    if (!resp.ok) {
      const detail = await resp.text().catch(() => "");
      throw new Error(
        `HTTP ${resp.status}${detail ? ` (${detail.slice(0, 80)})` : ""}`
      );
    }
    return resp.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function undoRecentMinutes(
  settings: AppSettings,
  minutes = 5
): Promise<{ deleted_segments: number; deleted_todos: number }> {
  if (isLocalMode(settings)) {
    return localUndoRecentMinutes(minutes);
  }
  const resp = await fetch(
    `${cleanUrl(settings.apiBaseUrl)}/api/privacy/undo-recent?minutes=${minutes}`,
    {
      method: "POST",
      headers: buildHeaders(settings),
    }
  );
  if (!resp.ok) throw new Error(`撤回失败: HTTP ${resp.status}`);
  return resp.json();
}

export async function fetchSegments(
  settings: AppSettings,
  dateStr?: string
): Promise<ConversationSegment[]> {
  if (isLocalMode(settings)) {
    return localFetchSegments(dateStr);
  }
  const qs = dateStr ? `?date_str=${encodeURIComponent(dateStr)}` : "";
  const resp = await fetch(`${cleanUrl(settings.apiBaseUrl)}/api/segments${qs}`, {
    headers: buildHeaders(settings),
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

export async function fetchTodos(
  settings: AppSettings,
  dateStr?: string
): Promise<TodoItem[]> {
  if (isLocalMode(settings)) {
    return localFetchTodos(dateStr);
  }
  const qs = dateStr ? `?date_str=${encodeURIComponent(dateStr)}` : "";
  const resp = await fetch(`${cleanUrl(settings.apiBaseUrl)}/api/todos${qs}`, {
    headers: buildHeaders(settings),
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

export async function toggleTodoCompleted(
  settings: AppSettings,
  todoId: number,
  completed: boolean
): Promise<TodoItem> {
  if (isLocalMode(settings)) {
    return localToggleTodo(todoId, completed);
  }
  const resp = await fetch(
    `${cleanUrl(settings.apiBaseUrl)}/api/todos/${todoId}`,
    {
      method: "PATCH",
      headers: buildHeaders(settings, { "Content-Type": "application/json" }),
      body: JSON.stringify({ completed }),
    }
  );
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

export async function fetchDailyReport(
  settings: AppSettings,
  dateStr?: string
): Promise<DailyReport | null> {
  if (isLocalMode(settings)) {
    return localFetchDailyReport(dateStr);
  }
  const qs = dateStr ? `?date_str=${encodeURIComponent(dateStr)}` : "";
  const resp = await fetch(
    `${cleanUrl(settings.apiBaseUrl)}/api/reports/daily${qs}`,
    {
      headers: buildHeaders(settings),
    }
  );
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

export async function generateDailyReport(
  settings: AppSettings,
  dateStr?: string
): Promise<DailyReport> {
  if (isLocalMode(settings)) {
    return localGenerateDailyReport(settings, dateStr);
  }
  const qs = dateStr ? `?date_str=${encodeURIComponent(dateStr)}` : "";
  const resp = await fetch(
    `${cleanUrl(settings.apiBaseUrl)}/api/reports/daily/generate${qs}`,
    {
      method: "POST",
      headers: buildHeaders(settings),
    }
  );
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(text || `HTTP ${resp.status}`);
  }
  return resp.json();
}

// --- Translation API ---

export async function fetchTranslations(
  settings: AppSettings
): Promise<TranslationRecord[]> {
  if (isLocalMode(settings)) {
    return localFetchTranslations();
  }
  const resp = await fetch(`${cleanUrl(settings.apiBaseUrl)}/api/translations`, {
    headers: buildHeaders(settings),
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

export async function translateText(
  settings: AppSettings,
  text: string,
  targetLang: string
): Promise<TranslationRecord> {
  if (isLocalMode(settings)) {
    return localTranslateText(settings, text, targetLang);
  }
  const resp = await fetch(
    `${cleanUrl(settings.apiBaseUrl)}/api/translate/text`,
    {
      method: "POST",
      headers: buildHeaders(settings, { "Content-Type": "application/json" }),
      body: JSON.stringify({ text, target_lang: targetLang }),
    }
  );
  if (!resp.ok) {
    const detail = await resp.text().catch(() => "");
    throw new Error(`翻译失败: HTTP ${resp.status} ${detail.slice(0, 80)}`);
  }
  return resp.json();
}

export async function translateAudio(
  settings: AppSettings,
  fileUri: string,
  targetLang: string
): Promise<TranslationRecord> {
  if (isLocalMode(settings)) {
    return localTranslateAudio(settings, fileUri, targetLang);
  }
  const form = new FormData();
  form.append("file", new File(fileUri));
  form.append("target_lang", targetLang);

  const resp = await fetch(
    `${cleanUrl(settings.apiBaseUrl)}/api/translate/audio`,
    {
      method: "POST",
      headers: buildHeaders(settings),
      body: form,
    }
  );
  if (!resp.ok) {
    const detail = await resp.text().catch(() => "");
    throw new Error(`语音翻译失败: HTTP ${resp.status} ${detail.slice(0, 80)}`);
  }
  return resp.json();
}

export async function deleteTranslation(
  settings: AppSettings,
  id: number
): Promise<void> {
  if (isLocalMode(settings)) {
    return localDeleteTranslation(id);
  }
  const resp = await fetch(
    `${cleanUrl(settings.apiBaseUrl)}/api/translations/${id}`,
    {
      method: "DELETE",
      headers: buildHeaders(settings),
    }
  );
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
}

// --- Sleep Tracking API ---

export async function fetchSleepSessions(
  settings: AppSettings
): Promise<SleepSession[]> {
  if (isLocalMode(settings)) {
    return localFetchSleepSessions();
  }
  const resp = await fetch(
    `${cleanUrl(settings.apiBaseUrl)}/api/sleep/sessions`,
    {
      headers: buildHeaders(settings),
    }
  );
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

export async function startSleepSessionApi(
  settings: AppSettings
): Promise<SleepSession> {
  if (isLocalMode(settings)) {
    return localStartSleep();
  }
  const resp = await fetch(`${cleanUrl(settings.apiBaseUrl)}/api/sleep/start`, {
    method: "POST",
    headers: buildHeaders(settings),
  });
  if (!resp.ok) throw new Error(`开始睡眠记录失败: HTTP ${resp.status}`);
  return resp.json();
}

export async function uploadSleepSoundClipApi(
  settings: AppSettings,
  sessionId: number,
  fileUri: string,
  eventType: "鼾声" | "梦话" | "环境声",
  peakDb: number
): Promise<SleepSession> {
  if (isLocalMode(settings)) {
    return localUploadSleepClip(settings, sessionId, fileUri, eventType, peakDb);
  }
  const form = new FormData();
  form.append("file", new File(fileUri));
  form.append("event_type", eventType);
  form.append("peak_db", String(peakDb));

  const resp = await fetch(
    `${cleanUrl(settings.apiBaseUrl)}/api/sleep/${sessionId}/sound-clip`,
    {
      method: "POST",
      headers: buildHeaders(settings),
      body: form,
    }
  );
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

export async function endSleepSessionApi(
  settings: AppSettings,
  sessionId: number,
  avgAmbientDb: number
): Promise<SleepSession> {
  if (isLocalMode(settings)) {
    return localEndSleep(sessionId, avgAmbientDb);
  }
  const resp = await fetch(
    `${cleanUrl(settings.apiBaseUrl)}/api/sleep/${sessionId}/end`,
    {
      method: "POST",
      headers: buildHeaders(settings, { "Content-Type": "application/json" }),
      body: JSON.stringify({ avg_ambient_db: avgAmbientDb }),
    }
  );
  if (!resp.ok) throw new Error(`结束睡眠记录失败: HTTP ${resp.status}`);
  return resp.json();
}

export async function logManualSleepApi(
  settings: AppSettings,
  durationMinutes: number,
  note = ""
): Promise<SleepSession> {
  if (isLocalMode(settings)) {
    return localManualSleep(durationMinutes, note);
  }
  const resp = await fetch(
    `${cleanUrl(settings.apiBaseUrl)}/api/sleep/manual`,
    {
      method: "POST",
      headers: buildHeaders(settings, { "Content-Type": "application/json" }),
      body: JSON.stringify({ duration_minutes: durationMinutes, note }),
    }
  );
  if (!resp.ok) throw new Error(`补录睡眠失败: HTTP ${resp.status}`);
  return resp.json();
}

// --- Personal Memory AI Chat API ---

export async function fetchChatMessages(
  settings: AppSettings
): Promise<ChatMessage[]> {
  if (isLocalMode(settings)) {
    return localFetchChatMessages();
  }
  const resp = await fetch(`${cleanUrl(settings.apiBaseUrl)}/api/chat/messages`, {
    headers: buildHeaders(settings),
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

export async function sendChatMessage(
  settings: AppSettings,
  message: string,
  days = 7
): Promise<{ user_message: ChatMessage; assistant_message: ChatMessage }> {
  if (isLocalMode(settings)) {
    return localSendChatMessage(settings, message, days);
  }
  const resp = await fetch(`${cleanUrl(settings.apiBaseUrl)}/api/chat/send`, {
    method: "POST",
    headers: buildHeaders(settings, { "Content-Type": "application/json" }),
    body: JSON.stringify({ message, days }),
  });
  if (!resp.ok) {
    const detail = await resp.text().catch(() => "");
    throw new Error(`AI 回复失败: HTTP ${resp.status} ${detail.slice(0, 80)}`);
  }
  return resp.json();
}

export async function clearChatMessages(settings: AppSettings): Promise<void> {
  if (isLocalMode(settings)) {
    return localClearChatMessages();
  }
  const resp = await fetch(`${cleanUrl(settings.apiBaseUrl)}/api/chat/messages`, {
    method: "DELETE",
    headers: buildHeaders(settings),
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
}

// --- Bookkeeping / Expense API ---

export async function fetchBookkeepingSummary(
  settings: AppSettings,
  monthStr?: string
): Promise<BookkeepingSummary> {
  if (isLocalMode(settings)) {
    return localFetchBookkeepingSummary(monthStr);
  }
  const qs = monthStr ? `?month_str=${encodeURIComponent(monthStr)}` : "";
  const resp = await fetch(
    `${cleanUrl(settings.apiBaseUrl)}/api/expenses/summary${qs}`,
    { headers: buildHeaders(settings) }
  );
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

export async function createManualExpense(
  settings: AppSettings,
  payload: {
    item: string;
    amount: number;
    category: string;
    merchant?: string;
    record_type?: "expense" | "income";
    note?: string;
  }
): Promise<ExpenseRecord> {
  if (isLocalMode(settings)) {
    return localCreateManualExpense(payload);
  }
  const resp = await fetch(
    `${cleanUrl(settings.apiBaseUrl)}/api/expenses/manual`,
    {
      method: "POST",
      headers: buildHeaders(settings, { "Content-Type": "application/json" }),
      body: JSON.stringify(payload),
    }
  );
  if (!resp.ok) {
    const detail = await resp.text().catch(() => "");
    throw new Error(`记账失败: HTTP ${resp.status} ${detail.slice(0, 80)}`);
  }
  return resp.json();
}

export async function quickExpenseText(
  settings: AppSettings,
  text: string
): Promise<ExpenseRecord[]> {
  if (isLocalMode(settings)) {
    return localQuickExpenseText(settings, text);
  }
  const resp = await fetch(
    `${cleanUrl(settings.apiBaseUrl)}/api/expenses/quick-text`,
    {
      method: "POST",
      headers: buildHeaders(settings, { "Content-Type": "application/json" }),
      body: JSON.stringify({ text }),
    }
  );
  if (!resp.ok) {
    const detail = await resp.text().catch(() => "");
    throw new Error(`智能记账失败: HTTP ${resp.status} ${detail.slice(0, 80)}`);
  }
  return resp.json();
}

export async function quickExpenseAudio(
  settings: AppSettings,
  fileUri: string
): Promise<ExpenseRecord[]> {
  if (isLocalMode(settings)) {
    return localQuickExpenseAudio(settings, fileUri);
  }
  const form = new FormData();
  form.append("file", new File(fileUri));

  const resp = await fetch(
    `${cleanUrl(settings.apiBaseUrl)}/api/expenses/quick-audio`,
    {
      method: "POST",
      headers: buildHeaders(settings),
      body: form,
    }
  );
  if (!resp.ok) {
    const detail = await resp.text().catch(() => "");
    throw new Error(`语音记账失败: HTTP ${resp.status} ${detail.slice(0, 80)}`);
  }
  return resp.json();
}

export async function deleteExpense(
  settings: AppSettings,
  expenseId: number
): Promise<void> {
  if (isLocalMode(settings)) {
    return localDeleteExpense(expenseId);
  }
  const resp = await fetch(
    `${cleanUrl(settings.apiBaseUrl)}/api/expenses/${expenseId}`,
    {
      method: "DELETE",
      headers: buildHeaders(settings),
    }
  );
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
}

// --- People & Relationship Graph (Personal CRM) API ---

export async function fetchPeople(
  settings: AppSettings
): Promise<PersonProfile[]> {
  if (isLocalMode(settings)) {
    return localFetchPeople();
  }
  const resp = await fetch(`${cleanUrl(settings.apiBaseUrl)}/api/people`, {
    headers: buildHeaders(settings),
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

export async function createOrUpdatePerson(
  settings: AppSettings,
  payload: {
    name: string;
    relation_role: string;
    facts?: string[];
    commitments?: string[];
  }
): Promise<PersonProfile> {
  if (isLocalMode(settings)) {
    return localCreateOrUpdatePerson(payload);
  }
  const resp = await fetch(`${cleanUrl(settings.apiBaseUrl)}/api/people`, {
    method: "POST",
    headers: buildHeaders(settings, { "Content-Type": "application/json" }),
    body: JSON.stringify(payload),
  });
  if (!resp.ok) {
    const detail = await resp.text().catch(() => "");
    throw new Error(`保存人物失败: HTTP ${resp.status} ${detail.slice(0, 80)}`);
  }
  return resp.json();
}

export async function mergePeopleApi(
  settings: AppSettings,
  sourcePersonId: number,
  targetPersonId: number
): Promise<PersonProfile> {
  if (isLocalMode(settings)) {
    return localMergePeople(sourcePersonId, targetPersonId);
  }
  const resp = await fetch(
    `${cleanUrl(settings.apiBaseUrl)}/api/people/merge`,
    {
      method: "POST",
      headers: buildHeaders(settings, { "Content-Type": "application/json" }),
      body: JSON.stringify({
        source_person_id: sourcePersonId,
        target_person_id: targetPersonId,
      }),
    }
  );
  if (!resp.ok) {
    const detail = await resp.text().catch(() => "");
    throw new Error(`合并失败: HTTP ${resp.status} ${detail.slice(0, 80)}`);
  }
  return resp.json();
}

export async function deletePersonApi(
  settings: AppSettings,
  personId: number
): Promise<void> {
  if (isLocalMode(settings)) {
    return localDeletePerson(personId);
  }
  const resp = await fetch(
    `${cleanUrl(settings.apiBaseUrl)}/api/people/${personId}`,
    {
      method: "DELETE",
      headers: buildHeaders(settings),
    }
  );
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
}

export function connectRealtimeSocket(
  settings: AppSettings,
  onSegmentAnalyzed: (segment: ConversationSegment) => void,
  onDailyReportUpdated?: (report: DailyReport) => void
): () => void {
  // Local-first mode stores everything directly on device; no WebSocket server needed
  if (isLocalMode(settings)) {
    return () => {};
  }

  const wsUrl = cleanUrl(settings.apiBaseUrl)
    .replace(/^https:\/\//i, "wss://")
    .replace(/^http:\/\//i, "ws://");

  let closed = false;
  let ws: WebSocket | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;

  const connect = () => {
    if (closed) return;
    try {
      ws = new WebSocket(`${wsUrl}/ws`);
      ws.onopen = () => {
        pingTimer = setInterval(() => {
          if (ws?.readyState === WebSocket.OPEN) {
            ws.send("ping");
          }
        }, 25000);
      };
      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data);
          if (msg.type === "segment_analyzed" && msg.segment) {
            onSegmentAnalyzed(msg.segment as ConversationSegment);
          } else if (
            msg.type === "daily_report_updated" &&
            msg.report &&
            onDailyReportUpdated
          ) {
            onDailyReportUpdated(msg.report as DailyReport);
          }
        } catch {
          // ignore malformed messages
        }
      };
      ws.onclose = () => {
        if (pingTimer) clearInterval(pingTimer);
        if (!closed) {
          retryTimer = setTimeout(connect, 5000);
        }
      };
      ws.onerror = () => {
        ws?.close();
      };
    } catch {
      if (!closed) {
        retryTimer = setTimeout(connect, 5000);
      }
    }
  };

  connect();

  return () => {
    closed = true;
    if (retryTimer) clearTimeout(retryTimer);
    if (pingTimer) clearInterval(pingTimer);
    ws?.close();
  };
}
