import { File } from "expo-file-system";
import { AppSettings, Utterance } from "../types";

export interface ExtractedTodoDraft {
  title: string;
  owner: string;
  due_hint: string;
  priority: "high" | "medium" | "low";
}

export interface ExtractedExpenseDraft {
  item: string;
  amount: number;
  category: string;
  merchant: string;
  record_type: "expense" | "income";
  note: string;
}

export interface ExtractedPersonDraft {
  name: string;
  relation_role: string;
  facts: string[];
  commitments: string[];
  interaction_summary: string;
  interaction_mood: number;
}

export interface DirectSegmentAnalysis {
  has_meaningful_speech: boolean;
  summary: string;
  utterances: Utterance[];
  mood_label: string;
  mood_score: number;
  my_speaking_ratio: number;
  topics: string[];
  communication_note: string;
  todos: ExtractedTodoDraft[];
  expenses: ExtractedExpenseDraft[];
  people_mentions: ExtractedPersonDraft[];
}

export interface DirectDailyReview {
  executive_summary: string;
  key_decisions: string[];
  top_topics: string[];
  communication_strengths: string[];
  improvement_suggestions: string[];
}

export interface DirectTranslation {
  detected_source_lang: string;
  target_lang: string;
  source_text: string;
  translated_text: string;
  notes: string;
}

const VALID_EXPENSE_CATEGORIES = new Set([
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
]);

const VALID_ROLES = new Set([
  "客户",
  "同事",
  "领导",
  "合作伙伴",
  "合作方",
  "朋友",
  "家人",
  "熟人",
]);

const IGNORED_PERSON_NAMES = new Set([
  "",
  "我",
  "本人",
  "自己",
  "对方",
  "对方1",
  "对方2",
  "路人",
  "未知",
  "某人",
]);

function clamp(val: unknown, lo: number, hi: number, fallback: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, n));
}

function normalizePriority(val: unknown): "high" | "medium" | "low" {
  const s = String(val ?? "").trim().toLowerCase();
  if (["high", "高", "高优", "紧急", "urgent", "p0", "p1"].includes(s)) {
    return "high";
  }
  if (["low", "低", "低优", "p3"].includes(s)) {
    return "low";
  }
  return "medium";
}

function cleanTranscriptText(raw: string): string {
  // Strip SenseVoice special tokens like <|zh|><|NEUTRAL|><|Speech|><|woitn|>
  return raw.replace(/<\|[^|]+\|>/g, "").trim();
}

function parseJsonSafe(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  try {
    return JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(trimmed.slice(start, end + 1)) as Record<string, unknown>;
    }
    throw new Error("大模型返回 JSON 格式异常");
  }
}

export function sanitizeExpenses(raw: unknown): ExtractedExpenseDraft[] {
  if (!Array.isArray(raw)) return [];
  const out: ExtractedExpenseDraft[] = [];
  for (const e of raw) {
    if (!e || typeof e !== "object") continue;
    const obj = e as Record<string, unknown>;
    const item = String(obj.item || "").trim();
    const amt = Math.round(Number(obj.amount) * 100) / 100;
    if (!item || !Number.isFinite(amt) || amt <= 0 || amt > 1_000_000) continue;
    let cat = String(obj.category || "其他").trim();
    if (!VALID_EXPENSE_CATEGORIES.has(cat)) cat = "其他";
    const rt = String(obj.record_type || "").toLowerCase();
    const record_type: "expense" | "income" =
      rt === "income" || rt === "收入" ? "income" : "expense";
    out.push({
      item: item.slice(0, 120),
      amount: amt,
      category: cat,
      merchant: String(obj.merchant || "").trim().slice(0, 60),
      record_type,
      note: String(obj.note || "").trim().slice(0, 200),
    });
  }
  return out;
}

function sanitizePeople(raw: unknown): ExtractedPersonDraft[] {
  if (!Array.isArray(raw)) return [];
  const out: ExtractedPersonDraft[] = [];
  for (const p of raw) {
    if (!p || typeof p !== "object") continue;
    const obj = p as Record<string, unknown>;
    const name = String(obj.name || "").trim().slice(0, 60);
    if (!name || IGNORED_PERSON_NAMES.has(name)) continue;
    let role = String(obj.relation_role || "朋友").trim();
    if (!VALID_ROLES.has(role)) role = "朋友";
    const facts = Array.isArray(obj.facts)
      ? obj.facts.map((x) => String(x || "").trim().slice(0, 80)).filter(Boolean).slice(0, 5)
      : [];
    const commitments = Array.isArray(obj.commitments)
      ? obj.commitments
          .map((x) => String(x || "").trim().slice(0, 120))
          .filter(Boolean)
          .slice(0, 5)
      : [];
    out.push({
      name,
      relation_role: role,
      facts,
      commitments,
      interaction_summary: String(obj.interaction_summary || "").trim().slice(0, 250),
      interaction_mood: clamp(obj.interaction_mood, -1, 1, 0),
    });
  }
  return out;
}

function requireKeys(settings: AppSettings, needAsr: boolean, needLlm: boolean) {
  if (needAsr && !settings.siliconflowApiKey.trim()) {
    throw new Error("请先在右上角「设置」中填写 SiliconFlow API Key（语音转写用）");
  }
  if (needLlm && !settings.deepseekApiKey.trim()) {
    throw new Error("请先在右上角「设置」中填写 DeepSeek API Key（大模型分析用）");
  }
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Direct iPhone -> SiliconFlow SenseVoiceSmall ASR (Domestic China, NO VPN needed)
 */
export async function transcribeAudioDirect(
  settings: AppSettings,
  fileUri: string
): Promise<string> {
  requireKeys(settings, true, false);
  const baseUrl = (settings.asrBaseUrl || "https://api.siliconflow.cn/v1").replace(
    /\/+$/,
    ""
  );
  const model = settings.asrModel || "FunAudioLLM/SenseVoiceSmall";
  const url = `${baseUrl}/audio/transcriptions`;

  let lastErr: Error | null = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const form = new FormData();
      form.append("file", new File(fileUri));
      form.append("model", model);

      const resp = await fetchWithTimeout(
        url,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${settings.siliconflowApiKey.trim()}`,
          },
          body: form,
        },
        45000
      );

      if (resp.status === 401 || resp.status === 403) {
        throw new Error("SiliconFlow API Key 无效或余额不足，请在设置中检查");
      }
      if (!resp.ok) {
        const text = await resp.text().catch(() => "");
        throw new Error(`语音转写 HTTP ${resp.status}: ${text.slice(0, 120)}`);
      }
      const data = (await resp.json()) as { text?: string };
      return cleanTranscriptText(String(data.text || ""));
    } catch (err) {
      lastErr = err as Error;
      if (lastErr.message.includes("API Key")) throw lastErr;
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, 1000 * attempt));
      }
    }
  }
  throw new Error(`语音转写失败: ${lastErr?.message || "网络异常"}`);
}

async function callDeepSeek(
  settings: AppSettings,
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
  jsonMode: boolean,
  temperature = 0.2
): Promise<string> {
  requireKeys(settings, false, true);
  const baseUrl = (settings.llmBaseUrl || "https://api.deepseek.com").replace(
    /\/+$/,
    ""
  );
  const model = settings.llmModel || "deepseek-chat";
  const url = `${baseUrl}/chat/completions`;

  const body: Record<string, unknown> = {
    model,
    temperature,
    messages,
  };
  if (jsonMode) {
    body.response_format = { type: "json_object" };
  }

  let lastErr: Error | null = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const resp = await fetchWithTimeout(
        url,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${settings.deepseekApiKey.trim()}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
        },
        60000
      );
      if (resp.status === 401 || resp.status === 403) {
        throw new Error("DeepSeek API Key 无效或余额不足，请在设置中检查");
      }
      if (!resp.ok) {
        const text = await resp.text().catch(() => "");
        throw new Error(`DeepSeek HTTP ${resp.status}: ${text.slice(0, 120)}`);
      }
      const data = (await resp.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      return String(data.choices?.[0]?.message?.content || "").trim();
    } catch (err) {
      lastErr = err as Error;
      if (lastErr.message.includes("API Key")) throw lastErr;
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, 1000 * attempt));
      }
    }
  }
  throw new Error(`DeepSeek 调用失败: ${lastErr?.message || "网络异常"}`);
}

export async function analyzeSegmentDirect(
  settings: AppSettings,
  transcript: string
): Promise<DirectSegmentAnalysis> {
  if (!transcript || transcript.length < 2) {
    return {
      has_meaningful_speech: false,
      summary: "未检测到有效人声对话",
      utterances: [],
      mood_label: "平和",
      mood_score: 0,
      my_speaking_ratio: 0,
      topics: [],
      communication_note: "",
      todos: [],
      expenses: [],
      people_mentions: [],
    };
  }

  const systemPrompt =
    "你是 EchoDaily 个人全天候对话分析 Agent。" +
    "请根据语音转写文本分析说话人（尽量区分'我'和'对方1'）、情绪、发言占比、纪要、待办事项、" +
    "用户本人真实发生的消费记账以及对话中提到的具名人物档案，" +
    "严格返回一个 JSON 对象，包含字段：" +
    "has_meaningful_speech(bool), summary(string，一句简明摘要), " +
    "utterances([{speaker, text, emotion}])（重要：必须逐句完整保留转写原文的全部内容，严禁删减、省略、改写或只保留最后几句！）, " +
    "mood_label(string), mood_score(-1.0到1.0浮点数), my_speaking_ratio(0.0到1.0浮点数), " +
    "topics(string数组), communication_note(string), " +
    "todos([{title, owner, due_hint, priority: high|medium|low}]), " +
    "expenses([{item, amount, category(餐饮|交通|购物|日用|娱乐|人情|医疗|办公|居住|其他), merchant, record_type(expense|income), note}])" +
    "（注意：仅当用户本人明确发生真实个人消费/收支时提取，严禁把工作报价或别人花钱计入！没有就返回空数组[]）, " +
    "people_mentions([{name(具体姓名或称呼，绝不填'我'/'对方'), relation_role(客户|同事|领导|合作伙伴|朋友|家人), facts(偏好/雷区短语数组), commitments(承诺数组), interaction_summary, interaction_mood(-1到1)}])。";

  const raw = await callDeepSeek(
    settings,
    [
      { role: "system", content: systemPrompt },
      { role: "user", content: `以下是刚录制的对话转写文本：\n${transcript}` },
    ],
    true,
    0.2
  );
  const data = parseJsonSafe(raw);

  let utterances: Utterance[] = Array.isArray(data.utterances)
    ? data.utterances
        .filter((u): u is Record<string, unknown> => Boolean(u && typeof u === "object"))
        .filter((u) => Boolean(u.text))
        .map((u) => ({
          speaker: String(u.speaker || "我"),
          text: String(u.text || ""),
          emotion: String(u.emotion || "平和"),
        }))
    : [];

  // Programmatic verbatim safeguard: if LLM dropped >35% of transcript characters, preserve full verbatim text
  const llmTextLen = utterances.reduce((acc, u) => acc + u.text.trim().length, 0);
  if (utterances.length === 0 || (transcript.length >= 20 && llmTextLen < transcript.length * 0.65)) {
    const sentences = transcript
      .split(/(?<=[。！？.!?])\s*/)
      .map((s) => s.trim())
      .filter(Boolean);
    utterances = (sentences.length > 0 ? sentences : [transcript]).map((s) => ({
      speaker: "我",
      text: s,
      emotion: String(data.mood_label || "平和").slice(0, 16),
    }));
  }

  const todos: ExtractedTodoDraft[] = Array.isArray(data.todos)
    ? data.todos
        .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === "object"))
        .filter((t) => Boolean(t.title))
        .map((t) => ({
          title: String(t.title).slice(0, 250),
          owner: String(t.owner || "我").slice(0, 32),
          due_hint: String(t.due_hint || "").slice(0, 64),
          priority: normalizePriority(t.priority),
        }))
    : [];

  const topics = Array.isArray(data.topics)
    ? data.topics.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 5)
    : [];

  return {
    has_meaningful_speech:
      data.has_meaningful_speech === undefined
        ? true
        : Boolean(data.has_meaningful_speech),
    summary: String(data.summary || "已完成对话记录"),
    utterances,
    mood_label: String(data.mood_label || "平和").slice(0, 32),
    mood_score: clamp(data.mood_score, -1, 1, 0),
    my_speaking_ratio: clamp(data.my_speaking_ratio, 0, 1, 0.5),
    topics,
    communication_note: String(data.communication_note || ""),
    todos,
    expenses: sanitizeExpenses(data.expenses),
    people_mentions: sanitizePeople(data.people_mentions),
  };
}

export async function generateDailyReviewDirect(
  settings: AppSettings,
  dateStr: string,
  segmentSummaries: Array<Record<string, unknown>>
): Promise<DirectDailyReview> {
  const systemPrompt =
    "你是 EchoDaily 个人效率与沟通教练 Agent。" +
    "请根据今日全部对话片段数据，生成每日复盘和沟通分析报告，" +
    "严格返回一个 JSON 对象，包含字段：" +
    "executive_summary(string), key_decisions(string数组), " +
    "top_topics(string数组), communication_strengths(string数组), " +
    "improvement_suggestions(string数组)。";

  const raw = await callDeepSeek(
    settings,
    [
      { role: "system", content: systemPrompt },
      {
        role: "user",
        content: `日期：${dateStr}\n数据：\n${JSON.stringify(segmentSummaries)}`,
      },
    ],
    true,
    0.25
  );
  const data = parseJsonSafe(raw);
  const strList = (k: string): string[] =>
    Array.isArray(data[k])
      ? (data[k] as unknown[]).map((x) => String(x || "").trim()).filter(Boolean)
      : [];

  return {
    executive_summary: String(data.executive_summary || "今日对话已汇总。"),
    key_decisions: strList("key_decisions"),
    top_topics: strList("top_topics"),
    communication_strengths: strList("communication_strengths"),
    improvement_suggestions: strList("improvement_suggestions"),
  };
}

function langRule(targetLang: string): string {
  const rules: Record<string, string> = {
    auto: "如果输入主要是中文，则翻译为自然地道的英文；如果是英文或其他外语，则翻译为自然流畅的简体中文。",
    zh: "翻译为自然流畅的简体中文。",
    en: "翻译为自然地道的英文。",
    ja: "翻译为自然地道的日语。",
    ko: "翻译为自然地道的韩语。",
  };
  return rules[targetLang] || rules.auto;
}

export async function translateTextDirect(
  settings: AppSettings,
  text: string,
  targetLang = "auto"
): Promise<DirectTranslation> {
  const systemPrompt =
    "你是 EchoDaily 随身同声传译专家。" +
    langRule(targetLang) +
    "严格返回一个 JSON 对象，包含字段：" +
    "detected_source_lang(源语言中文名), target_lang(目标语言中文名), " +
    "source_text(原文), translated_text(地道译文), notes(一句简短用法或语气提示，无则留空)。";

  const raw = await callDeepSeek(
    settings,
    [
      { role: "system", content: systemPrompt },
      { role: "user", content: text },
    ],
    true,
    0.2
  );
  const parsed = parseJsonSafe(raw);
  return {
    detected_source_lang: String(parsed.detected_source_lang || "自动检测"),
    target_lang: String(parsed.target_lang || targetLang),
    source_text: String(parsed.source_text || text),
    translated_text: String(parsed.translated_text || ""),
    notes: String(parsed.notes || ""),
  };
}

export async function parseQuickExpenseDirect(
  settings: AppSettings,
  text: string
): Promise<ExtractedExpenseDraft[]> {
  const systemPrompt =
    "你是精准的语音记账助手。请把用户的一句话解析为 1 条或多条消费/收入记录。" +
    '严格返回 JSON 对象：{"expenses": [{item, amount(正数), category(餐饮|交通|购物|日用|娱乐|人情|医疗|办公|居住|其他), merchant, record_type(expense|income), note}]}。' +
    '如果用户没有提到明确金额，返回 {"expenses": []}。';

  const raw = await callDeepSeek(
    settings,
    [
      { role: "system", content: systemPrompt },
      { role: "user", content: text },
    ],
    true,
    0.1
  );
  const parsed = parseJsonSafe(raw);
  return sanitizeExpenses(parsed.expenses);
}

export async function chatWithMemoryDirect(
  settings: AppSettings,
  systemPrompt: string,
  history: Array<{ role: "user" | "assistant"; content: string }>,
  userMessage: string
): Promise<string> {
  const messages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
    { role: "system", content: systemPrompt },
    ...history.slice(-10),
    { role: "user", content: userMessage },
  ];
  return callDeepSeek(settings, messages, false, 0.4);
}

export async function testDirectConnections(settings: AppSettings): Promise<{
  status: string;
  provider: string;
  burn_after_reading: boolean;
}> {
  requireKeys(settings, true, true);
  const asrBase = (settings.asrBaseUrl || "https://api.siliconflow.cn/v1").replace(
    /\/+$/,
    ""
  );
  const llmBase = (settings.llmBaseUrl || "https://api.deepseek.com").replace(
    /\/+$/,
    ""
  );

  const [asrResp, llmResp] = await Promise.all([
    fetchWithTimeout(
      `${asrBase}/models`,
      {
        headers: {
          Authorization: `Bearer ${settings.siliconflowApiKey.trim()}`,
        },
      },
      12000
    ),
    fetchWithTimeout(
      `${llmBase}/models`,
      {
        headers: {
          Authorization: `Bearer ${settings.deepseekApiKey.trim()}`,
        },
      },
      12000
    ),
  ]);

  if (!asrResp.ok) {
    throw new Error(`SiliconFlow 校验失败 (HTTP ${asrResp.status})，请检查语音 Key`);
  }
  if (!llmResp.ok) {
    throw new Error(`DeepSeek 校验失败 (HTTP ${llmResp.status})，请检查大模型 Key`);
  }

  return {
    status: "ok",
    provider: "手机本地存储 + 国内直连 (SenseVoice + DeepSeek)",
    burn_after_reading: true,
  };
}
