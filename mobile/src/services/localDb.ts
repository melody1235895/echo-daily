import { File, Paths } from "expo-file-system";
import {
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

export interface LocalDatabaseSchema {
  version: number;
  nextId: number;
  voiceprint: VoiceprintStatus;
  segments: ConversationSegment[];
  todos: TodoItem[];
  reports: Record<string, DailyReport>;
  translations: TranslationRecord[];
  sleepSessions: SleepSession[];
  chatMessages: ChatMessage[];
  expenses: ExpenseRecord[];
  people: PersonProfile[];
}

function createEmptyDb(): LocalDatabaseSchema {
  return {
    version: 2,
    nextId: 1,
    voiceprint: {
      enrolled: false,
      user_label: "我",
      duration_sec: 0,
      updated_at: null,
    },
    segments: [],
    todos: [],
    reports: {},
    translations: [],
    sleepSessions: [],
    chatMessages: [],
    expenses: [],
    people: [],
  };
}

let cachedDb: LocalDatabaseSchema | null = null;
let writeQueue: Promise<void> = Promise.resolve();

function getDbFile(): File {
  return new File(Paths.document, "echodaily_local_db_v2.json");
}

export async function loadLocalDb(): Promise<LocalDatabaseSchema> {
  if (cachedDb) return cachedDb;
  try {
    const file = getDbFile();
    if (!file.exists) {
      cachedDb = createEmptyDb();
      return cachedDb;
    }
    const raw = await file.text();
    if (!raw || !raw.trim()) {
      cachedDb = createEmptyDb();
      return cachedDb;
    }
    const parsed = JSON.parse(raw) as Partial<LocalDatabaseSchema>;
    const base = createEmptyDb();
    cachedDb = {
      ...base,
      ...parsed,
      voiceprint: parsed.voiceprint || base.voiceprint,
      segments: Array.isArray(parsed.segments) ? parsed.segments : [],
      todos: Array.isArray(parsed.todos) ? parsed.todos : [],
      reports: parsed.reports && typeof parsed.reports === "object" ? parsed.reports : {},
      translations: Array.isArray(parsed.translations) ? parsed.translations : [],
      sleepSessions: Array.isArray(parsed.sleepSessions) ? parsed.sleepSessions : [],
      chatMessages: Array.isArray(parsed.chatMessages) ? parsed.chatMessages : [],
      expenses: Array.isArray(parsed.expenses) ? parsed.expenses : [],
      people: Array.isArray(parsed.people) ? parsed.people : [],
      nextId: typeof parsed.nextId === "number" && parsed.nextId > 0 ? parsed.nextId : 1,
    };
    return cachedDb;
  } catch {
    cachedDb = createEmptyDb();
    return cachedDb;
  }
}

export async function saveLocalDb(db: LocalDatabaseSchema): Promise<void> {
  cachedDb = db;
  const serialized = JSON.stringify(db);
  writeQueue = writeQueue
    .then(async () => {
      const file = getDbFile();
      if (!file.exists) {
        file.create({ intermediates: true, overwrite: true });
      }
      await file.write(serialized);
    })
    .catch(() => {
      // keep writeQueue alive even if a single write fails
    });
  await writeQueue;
}

export function allocateId(db: LocalDatabaseSchema): number {
  const id = db.nextId;
  db.nextId = id + 1;
  return id;
}

export function todayDateStr(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function currentMonthStr(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

export function formatLocalHHMM(isoStr: string): string {
  try {
    const dt = new Date(isoStr);
    const h = String(dt.getHours()).padStart(2, "0");
    const m = String(dt.getMinutes()).padStart(2, "0");
    return `${h}:${m}`;
  } catch {
    return "00:00";
  }
}

export async function getLocalDbStats(): Promise<{
  segments: number;
  todos: number;
  expenses: number;
  people: number;
  translations: number;
  sleepSessions: number;
}> {
  const db = await loadLocalDb();
  return {
    segments: db.segments.length,
    todos: db.todos.length,
    expenses: db.expenses.length,
    people: db.people.length,
    translations: db.translations.length,
    sleepSessions: db.sleepSessions.length,
  };
}

export async function exportLocalBackupJson(): Promise<string> {
  const db = await loadLocalDb();
  return JSON.stringify(db, null, 2);
}

export async function importLocalBackupJson(raw: string): Promise<{
  segments: number;
  expenses: number;
  people: number;
}> {
  const parsed = JSON.parse(raw) as Partial<LocalDatabaseSchema>;
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.segments)) {
    throw new Error("备份 JSON 格式不正确，请粘贴完整的 EchoDaily 备份文本。");
  }
  const base = createEmptyDb();
  const merged: LocalDatabaseSchema = {
    ...base,
    ...parsed,
    version: 2,
    nextId: Math.max(
      typeof parsed.nextId === "number" ? parsed.nextId : 1,
      (parsed.segments?.length || 0) +
        (parsed.todos?.length || 0) +
        (parsed.expenses?.length || 0) +
        (parsed.people?.length || 0) +
        10
    ),
  };
  await saveLocalDb(merged);
  return {
    segments: merged.segments.length,
    expenses: merged.expenses.length,
    people: merged.people.length,
  };
}
