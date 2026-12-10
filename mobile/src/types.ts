export interface Utterance {
  speaker: string;
  text: string;
  emotion: string;
}

export interface TodoItem {
  id: number;
  segment_id: number | null;
  date_str: string;
  title: string;
  owner: string;
  due_hint: string;
  priority: "high" | "medium" | "low";
  completed: boolean;
  created_at: string;
}

export interface ConversationSegment {
  id: number;
  date_str: string;
  started_at: string;
  ended_at: string;
  duration_sec: number;
  summary: string;
  utterances: Utterance[];
  mood_label: string;
  mood_score: number;
  my_speaking_ratio: number;
  topics: string[];
  communication_note: string;
  provider_used: string;
  raw_audio_deleted: boolean;
  todos: TodoItem[];
}

export interface MoodPoint {
  segment_id: number;
  time: string;
  mood_score: number;
  mood_label: string;
  my_speaking_ratio: number;
}

export interface DailyReport {
  date_str: string;
  executive_summary: string;
  key_decisions: string[];
  top_topics: string[];
  avg_mood_score: number;
  avg_my_speaking_ratio: number;
  communication_strengths: string[];
  improvement_suggestions: string[];
  segment_count: number;
  mood_timeline: MoodPoint[];
  updated_at: string;
}

export interface VoiceprintStatus {
  enrolled: boolean;
  user_label: string;
  duration_sec: number;
  updated_at: string | null;
}

export interface AppSettings {
  storageMode: "local" | "cloud"; // Default "local" (phone storage + direct domestic AI, no VPN)
  siliconflowApiKey: string;
  deepseekApiKey: string;
  asrBaseUrl: string;
  asrModel: string;
  llmBaseUrl: string;
  llmModel: string;
  apiBaseUrl: string;
  apiToken: string;
  chunkDurationSec: number; // Default 150s (2.5 min)
  vadThresholdDb: number; // Default -48 dBFS
  autoReviewIntervalHours: number; // Default 3 hours
  monthlyBudget: number; // Default ¥3000, editable anytime
}

export interface TranslationRecord {
  id: number;
  source_lang: string;
  target_lang: string;
  source_text: string;
  translated_text: string;
  notes: string;
  input_mode: "voice" | "text" | string;
  created_at: string;
}

export interface SleepSoundEvent {
  time: string;
  event_type: "鼾声" | "梦话" | "环境声" | string;
  peak_db: number;
  transcript: string;
}

export interface SleepSession {
  id: number;
  date_str: string;
  started_at: string;
  ended_at: string | null;
  duration_minutes: number;
  status: "sleeping" | "completed" | string;
  snore_count: number;
  sleep_talk_count: number;
  avg_ambient_db: number;
  events: SleepSoundEvent[];
  sleep_score: number;
  deep_ratio: number;
  ai_summary: string;
  ai_advice: string;
}

export interface ChatMessage {
  id: number;
  role: "user" | "assistant";
  content: string;
  cited_count: number;
  created_at: string;
}

export interface ExpenseRecord {
  id: number;
  segment_id: number | null;
  date_str: string;
  month_str: string;
  item: string;
  amount: number;
  category: string;
  merchant: string;
  record_type: "expense" | "income" | string;
  source: "auto_chunk" | "quick_voice" | "quick_text" | "manual" | string;
  note: string;
  mood_context: string;
  created_at: string;
}

export interface CategoryTotal {
  category: string;
  total: number;
  ratio: number;
}

export interface BookkeepingSummary {
  month_str: string;
  month_expense: number;
  month_income: number;
  today_expense: number;
  categories: CategoryTotal[];
  records: ExpenseRecord[];
}

export interface PersonInteraction {
  id: number;
  date_str: string;
  summary: string;
  mood_score: number;
  created_at: string;
}

export interface PersonProfile {
  id: number;
  name: string;
  relation_role: string;
  facts: string[];
  commitments: string[];
  interaction_count: number;
  avg_mood_score: number;
  last_summary: string;
  last_interaction_at: string;
  recent_interactions: PersonInteraction[];
}
