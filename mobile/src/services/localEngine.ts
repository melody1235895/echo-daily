import {
  AppSettings,
  BookkeepingSummary,
  CategoryTotal,
  ChatMessage,
  ConversationSegment,
  DailyReport,
  ExpenseRecord,
  MoodPoint,
  PersonInteraction,
  PersonProfile,
  SleepSession,
  TodoItem,
  TranslationRecord,
  VoiceprintStatus,
} from "../types";
import {
  analyzeSegmentDirect,
  chatWithMemoryDirect,
  ExtractedExpenseDraft,
  ExtractedPersonDraft,
  generateDailyReviewDirect,
  parseQuickExpenseDirect,
  testDirectConnections,
  transcribeAudioDirect,
  translateTextDirect,
} from "./aiDirect";
import {
  allocateId,
  currentMonthStr,
  formatLocalHHMM,
  loadLocalDb,
  LocalDatabaseSchema,
  saveLocalDb,
  todayDateStr,
} from "./localDb";

function dedupStrings(list: string[], maxLen: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of list) {
    const clean = s.trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out.slice(-maxLen);
}

function upsertPeopleInDb(
  db: LocalDatabaseSchema,
  mentions: ExtractedPersonDraft[],
  dateStr: string,
  fallbackSummary: string
) {
  const nowIso = new Date().toISOString();
  for (const m of mentions) {
    const nameLower = m.name.trim().toLowerCase();
    let existing = db.people.find(
      (p) => p.name.trim().toLowerCase() === nameLower
    );
    const interSummary = m.interaction_summary || fallbackSummary;
    const interaction: PersonInteraction = {
      id: allocateId(db),
      date_str: dateStr,
      summary: interSummary,
      mood_score: m.interaction_mood,
      created_at: nowIso,
    };

    if (!existing) {
      existing = {
        id: allocateId(db),
        name: m.name.trim(),
        relation_role: m.relation_role || "朋友",
        facts: dedupStrings(m.facts, 20),
        commitments: dedupStrings(m.commitments, 20),
        interaction_count: 1,
        avg_mood_score: m.interaction_mood,
        last_summary: interSummary,
        last_interaction_at: nowIso,
        recent_interactions: [interaction],
      };
      db.people.unshift(existing);
    } else {
      const prevCount = existing.interaction_count || 0;
      const newCount = prevCount + 1;
      existing.avg_mood_score =
        Math.round(
          ((existing.avg_mood_score * prevCount + m.interaction_mood) / newCount) *
            100
        ) / 100;
      existing.interaction_count = newCount;
      if (m.relation_role && existing.relation_role === "朋友") {
        existing.relation_role = m.relation_role;
      }
      existing.facts = dedupStrings([...existing.facts, ...m.facts], 20);
      existing.commitments = dedupStrings(
        [...existing.commitments, ...m.commitments],
        20
      );
      existing.last_summary = interSummary;
      existing.last_interaction_at = nowIso;
      existing.recent_interactions = [
        interaction,
        ...existing.recent_interactions,
      ].slice(0, 15);
    }
  }
}

function saveExpensesInDb(
  db: LocalDatabaseSchema,
  drafts: ExtractedExpenseDraft[],
  source: string,
  segmentId: number | null,
  moodContext = ""
): ExpenseRecord[] {
  const now = new Date();
  const dateStr = todayDateStr(now);
  const monthStr = currentMonthStr(now);
  const nowIso = now.toISOString();
  const created: ExpenseRecord[] = [];

  for (const d of drafts) {
    const rec: ExpenseRecord = {
      id: allocateId(db),
      segment_id: segmentId,
      date_str: dateStr,
      month_str: monthStr,
      item: d.item,
      amount: d.amount,
      category: d.category,
      merchant: d.merchant,
      record_type: d.record_type,
      source,
      note: d.note,
      mood_context: moodContext,
      created_at: nowIso,
    };
    db.expenses.unshift(rec);
    created.push(rec);
  }
  return created;
}

// --- Health & Voiceprint ---

export async function localCheckHealth(settings: AppSettings) {
  return testDirectConnections(settings);
}

export async function localFetchVoiceprint(): Promise<VoiceprintStatus> {
  const db = await loadLocalDb();
  return db.voiceprint;
}

export async function localSaveVoiceprint(
  durationSec: number
): Promise<VoiceprintStatus> {
  const db = await loadLocalDb();
  db.voiceprint = {
    enrolled: true,
    user_label: "我",
    duration_sec: durationSec,
    updated_at: new Date().toISOString(),
  };
  await saveLocalDb(db);
  return db.voiceprint;
}

// --- Audio Chunk Analysis ---

export async function localUploadAudioChunk(
  settings: AppSettings,
  fileUri: string,
  startedAtIso: string,
  endedAtIso: string,
  durationSec: number
): Promise<ConversationSegment | null> {
  const transcript = await transcribeAudioDirect(settings, fileUri);
  const meaningfulChars = transcript.replace(/[\s.,!?。，！？、\-~]+/g, "");
  if (!meaningfulChars || meaningfulChars.length < 2) {
    return null;
  }

  const analysis = await analyzeSegmentDirect(settings, transcript);
  if (!analysis.has_meaningful_speech && analysis.utterances.length === 0) {
    return null;
  }

  const db = await loadLocalDb();
  const now = new Date();
  const dateStr = todayDateStr(now);
  const nowIso = now.toISOString();

  // Check if we should stitch into the latest ongoing conversation on the same day
  // (gap <= 90s and merged duration <= 15 minutes) so 25s ASR slices appear as ONE complete conversation!
  const latestSeg = db.segments.find((s) => s.date_str === dateStr);
  const startedMs = new Date(startedAtIso).getTime();
  const latestEndedMs = latestSeg ? new Date(latestSeg.ended_at).getTime() : 0;
  const gapSec = latestSeg ? Math.abs(startedMs - latestEndedMs) / 1000 : Infinity;
  const shouldStitch =
    Boolean(latestSeg) &&
    gapSec <= 90 &&
    (latestSeg!.duration_sec || 0) + Math.round(durationSec) <= 900;

  let targetSegment: ConversationSegment;

  if (shouldStitch && latestSeg) {
    const segId = latestSeg.id;
    const createdTodos: TodoItem[] = analysis.todos.map((t) => ({
      id: allocateId(db),
      segment_id: segId,
      date_str: dateStr,
      title: t.title,
      owner: t.owner || "我",
      due_hint: t.due_hint || "",
      priority: t.priority,
      completed: false,
      created_at: nowIso,
    }));

    const prevDur = Math.max(1, latestSeg.duration_sec || 1);
    const addDur = Math.max(1, Math.round(durationSec));
    const totalDur = prevDur + addDur;

    latestSeg.ended_at = endedAtIso;
    latestSeg.duration_sec = totalDur;
    latestSeg.utterances = [...latestSeg.utterances, ...analysis.utterances];
    latestSeg.topics = dedupStrings([...latestSeg.topics, ...analysis.topics], 6);
    latestSeg.mood_score =
      Math.round(
        ((latestSeg.mood_score * prevDur + analysis.mood_score * addDur) /
          totalDur) *
          100
      ) / 100;
    latestSeg.my_speaking_ratio =
      Math.round(
        ((latestSeg.my_speaking_ratio * prevDur +
          analysis.my_speaking_ratio * addDur) /
          totalDur) *
          100
      ) / 100;
    latestSeg.mood_label = analysis.mood_label || latestSeg.mood_label;
    if (
      analysis.summary &&
      !latestSeg.summary.includes(analysis.summary)
    ) {
      latestSeg.summary = `${latestSeg.summary}；${analysis.summary}`.slice(0, 260);
    }
    if (analysis.communication_note) {
      latestSeg.communication_note = analysis.communication_note;
    }
    if (createdTodos.length > 0) {
      latestSeg.todos = [...latestSeg.todos, ...createdTodos];
      db.todos.unshift(...createdTodos);
    }
    if (analysis.expenses.length > 0) {
      saveExpensesInDb(
        db,
        analysis.expenses,
        "auto_chunk",
        segId,
        analysis.mood_label
      );
    }
    if (analysis.people_mentions.length > 0) {
      upsertPeopleInDb(db, analysis.people_mentions, dateStr, analysis.summary);
    }
    targetSegment = { ...latestSeg };
  } else {
    const segId = allocateId(db);
    const createdTodos: TodoItem[] = analysis.todos.map((t) => ({
      id: allocateId(db),
      segment_id: segId,
      date_str: dateStr,
      title: t.title,
      owner: t.owner || "我",
      due_hint: t.due_hint || "",
      priority: t.priority,
      completed: false,
      created_at: nowIso,
    }));

    targetSegment = {
      id: segId,
      date_str: dateStr,
      started_at: startedAtIso,
      ended_at: endedAtIso,
      duration_sec: Math.round(durationSec),
      summary: analysis.summary,
      utterances: analysis.utterances,
      mood_label: analysis.mood_label,
      mood_score: analysis.mood_score,
      my_speaking_ratio: analysis.my_speaking_ratio,
      topics: analysis.topics,
      communication_note: analysis.communication_note,
      provider_used: "local-direct (SenseVoice + DeepSeek)",
      raw_audio_deleted: true,
      todos: createdTodos,
    };

    db.segments.unshift(targetSegment);
    if (createdTodos.length > 0) {
      db.todos.unshift(...createdTodos);
    }
    if (analysis.expenses.length > 0) {
      saveExpensesInDb(
        db,
        analysis.expenses,
        "auto_chunk",
        segId,
        analysis.mood_label
      );
    }
    if (analysis.people_mentions.length > 0) {
      upsertPeopleInDb(db, analysis.people_mentions, dateStr, analysis.summary);
    }
  }

  await saveLocalDb(db);
  return targetSegment;
}

export async function localUndoRecentMinutes(
  minutes = 5
): Promise<{ deleted_segments: number; deleted_todos: number }> {
  const db = await loadLocalDb();
  const cutoff = Date.now() - minutes * 60 * 1000;
  const removedSegIds = new Set<number>();

  db.segments = db.segments.filter((s) => {
    const ts = new Date(s.ended_at || s.started_at).getTime();
    if (ts >= cutoff) {
      removedSegIds.add(s.id);
      return false;
    }
    return true;
  });

  const beforeTodos = db.todos.length;
  db.todos = db.todos.filter((t) => {
    const ts = new Date(t.created_at).getTime();
    if ((t.segment_id && removedSegIds.has(t.segment_id)) || ts >= cutoff) {
      return false;
    }
    return true;
  });

  db.expenses = db.expenses.filter(
    (e) => !(e.segment_id && removedSegIds.has(e.segment_id))
  );

  await saveLocalDb(db);
  return {
    deleted_segments: removedSegIds.size,
    deleted_todos: beforeTodos - db.todos.length,
  };
}

// --- Segments & Todos ---

export async function localFetchSegments(
  dateStr?: string
): Promise<ConversationSegment[]> {
  const db = await loadLocalDb();
  if (dateStr) {
    return db.segments.filter((s) => s.date_str === dateStr);
  }
  // Return latest 100 conversations across all days so past days never vanish after midnight
  return db.segments.slice(0, 100);
}

export async function localFetchTodos(dateStr?: string): Promise<TodoItem[]> {
  const db = await loadLocalDb();
  if (!dateStr) return db.todos.slice(0, 200);
  return db.todos.filter((t) => t.date_str === dateStr);
}

export async function localToggleTodo(
  todoId: number,
  completed: boolean
): Promise<TodoItem> {
  const db = await loadLocalDb();
  const item = db.todos.find((t) => t.id === todoId);
  if (!item) throw new Error("待办事项不存在");
  item.completed = completed;
  await saveLocalDb(db);
  return item;
}

// --- Daily Report ---

export async function localFetchDailyReport(
  dateStr?: string
): Promise<DailyReport | null> {
  const db = await loadLocalDb();
  const target = dateStr || todayDateStr();
  return db.reports[target] || null;
}

export async function localGenerateDailyReport(
  settings: AppSettings,
  dateStr?: string
): Promise<DailyReport> {
  const db = await loadLocalDb();
  const target = dateStr || todayDateStr();
  const daySegs = db.segments
    .filter((s) => s.date_str === target)
    .sort((a, b) => a.id - b.id);

  if (daySegs.length === 0) {
    throw new Error("今日暂无对话记录，录一段话后再来生成复盘吧。");
  }

  const summaries = daySegs.map((s) => ({
    time: formatLocalHHMM(s.started_at),
    summary: s.summary,
    mood_label: s.mood_label,
    mood_score: s.mood_score,
    my_speaking_ratio: s.my_speaking_ratio,
    topics: s.topics,
    communication_note: s.communication_note,
  }));

  const ai = await generateDailyReviewDirect(settings, target, summaries);
  const avgMood =
    Math.round(
      (daySegs.reduce((acc, s) => acc + s.mood_score, 0) / daySegs.length) * 100
    ) / 100;
  const avgRatio =
    Math.round(
      (daySegs.reduce((acc, s) => acc + s.my_speaking_ratio, 0) /
        daySegs.length) *
        100
    ) / 100;

  const moodTimeline: MoodPoint[] = daySegs.map((s) => ({
    segment_id: s.id,
    time: formatLocalHHMM(s.started_at),
    mood_score: s.mood_score,
    mood_label: s.mood_label,
    my_speaking_ratio: s.my_speaking_ratio,
  }));

  const report: DailyReport = {
    date_str: target,
    executive_summary: ai.executive_summary,
    key_decisions: ai.key_decisions,
    top_topics: ai.top_topics,
    avg_mood_score: avgMood,
    avg_my_speaking_ratio: avgRatio,
    communication_strengths: ai.communication_strengths,
    improvement_suggestions: ai.improvement_suggestions,
    segment_count: daySegs.length,
    mood_timeline: moodTimeline,
    updated_at: new Date().toISOString(),
  };

  db.reports[target] = report;
  await saveLocalDb(db);
  return report;
}

// --- Translation ---

export async function localFetchTranslations(): Promise<TranslationRecord[]> {
  const db = await loadLocalDb();
  return db.translations.slice(0, 100);
}

export async function localTranslateText(
  settings: AppSettings,
  text: string,
  targetLang: string
): Promise<TranslationRecord> {
  const ai = await translateTextDirect(settings, text, targetLang);
  const db = await loadLocalDb();
  const rec: TranslationRecord = {
    id: allocateId(db),
    source_lang: ai.detected_source_lang,
    target_lang: ai.target_lang,
    source_text: ai.source_text || text,
    translated_text: ai.translated_text,
    notes: ai.notes,
    input_mode: "text",
    created_at: new Date().toISOString(),
  };
  db.translations.unshift(rec);
  await saveLocalDb(db);
  return rec;
}

export async function localTranslateAudio(
  settings: AppSettings,
  fileUri: string,
  targetLang: string
): Promise<TranslationRecord> {
  const transcript = await transcribeAudioDirect(settings, fileUri);
  if (!transcript) {
    throw new Error("未识别到清晰语音，请靠近麦克风重试。");
  }
  const ai = await translateTextDirect(settings, transcript, targetLang);
  const db = await loadLocalDb();
  const rec: TranslationRecord = {
    id: allocateId(db),
    source_lang: ai.detected_source_lang,
    target_lang: ai.target_lang,
    source_text: ai.source_text || transcript,
    translated_text: ai.translated_text,
    notes: ai.notes,
    input_mode: "voice",
    created_at: new Date().toISOString(),
  };
  db.translations.unshift(rec);
  await saveLocalDb(db);
  return rec;
}

export async function localDeleteTranslation(id: number): Promise<void> {
  const db = await loadLocalDb();
  db.translations = db.translations.filter((t) => t.id !== id);
  await saveLocalDb(db);
}

// --- Sleep Tracking ---

function evaluateSleepScore(
  durationMinutes: number,
  snoreCount: number,
  sleepTalkCount: number
): { score: number; deepRatio: number; summary: string; advice: string } {
  const hours = durationMinutes / 60;
  let score = 88;
  if (hours < 5) score -= 24;
  else if (hours < 6.5) score -= 12;
  else if (hours > 9.5) score -= 6;
  score -= Math.min(18, snoreCount * 2);
  score -= Math.min(12, sleepTalkCount * 3);
  score = Math.max(40, Math.min(98, Math.round(score)));

  const deepRatio =
    Math.round(Math.max(0.12, Math.min(0.36, 0.28 - snoreCount * 0.01)) * 100) /
    100;

  const summary = `本次睡眠约 ${hours.toFixed(1)} 小时，监测到鼾声 ${snoreCount} 次、梦话 ${sleepTalkCount} 次，综合评分 ${score} 分。`;
  const advice =
    hours < 6.5
      ? "睡眠时长偏短，建议今晚提前 30 分钟放下手机休息。"
      : snoreCount >= 4
      ? "夜间鼾声较频繁，建议尝试侧卧睡姿并保持卧室空气湿润。"
      : "睡眠节律整体不错，继续保持规律的作息时间。";

  return { score, deepRatio, summary, advice };
}

export async function localFetchSleepSessions(): Promise<SleepSession[]> {
  const db = await loadLocalDb();
  return db.sleepSessions.slice(0, 60);
}

export async function localStartSleep(): Promise<SleepSession> {
  const db = await loadLocalDb();
  const now = new Date();
  const sess: SleepSession = {
    id: allocateId(db),
    date_str: todayDateStr(now),
    started_at: now.toISOString(),
    ended_at: null,
    duration_minutes: 0,
    status: "sleeping",
    snore_count: 0,
    sleep_talk_count: 0,
    avg_ambient_db: -55,
    events: [],
    sleep_score: 0,
    deep_ratio: 0,
    ai_summary: "正在进行夜间声学监测...",
    ai_advice: "",
  };
  db.sleepSessions.unshift(sess);
  await saveLocalDb(db);
  return sess;
}

export async function localUploadSleepClip(
  settings: AppSettings,
  sessionId: number,
  fileUri: string,
  eventType: "鼾声" | "梦话" | "环境声",
  peakDb: number
): Promise<SleepSession> {
  const db = await loadLocalDb();
  const sess = db.sleepSessions.find((s) => s.id === sessionId);
  if (!sess) throw new Error("睡眠会话不存在");

  let transcript = "";
  if (settings.siliconflowApiKey.trim()) {
    try {
      transcript = await transcribeAudioDirect(settings, fileUri);
    } catch {
      transcript = "";
    }
  }

  const finalType: "鼾声" | "梦话" | "环境声" =
    transcript.length >= 2 ? "梦话" : eventType;

  if (finalType === "鼾声") sess.snore_count += 1;
  if (finalType === "梦话") sess.sleep_talk_count += 1;

  sess.events.push({
    time: formatLocalHHMM(new Date().toISOString()),
    event_type: finalType,
    peak_db: Math.round(peakDb),
    transcript,
  });

  await saveLocalDb(db);
  return sess;
}

export async function localEndSleep(
  sessionId: number,
  avgAmbientDb: number
): Promise<SleepSession> {
  const db = await loadLocalDb();
  const sess = db.sleepSessions.find((s) => s.id === sessionId);
  if (!sess) throw new Error("睡眠会话不存在");

  const now = new Date();
  const durationMin = Math.max(
    1,
    Math.round((now.getTime() - new Date(sess.started_at).getTime()) / 60000)
  );
  const evalRes = evaluateSleepScore(
    durationMin,
    sess.snore_count,
    sess.sleep_talk_count
  );

  sess.ended_at = now.toISOString();
  sess.duration_minutes = durationMin;
  sess.avg_ambient_db = Math.round(avgAmbientDb);
  sess.status = "completed";
  sess.sleep_score = evalRes.score;
  sess.deep_ratio = evalRes.deepRatio;
  sess.ai_summary = evalRes.summary;
  sess.ai_advice = evalRes.advice;

  await saveLocalDb(db);
  return sess;
}

export async function localManualSleep(
  durationMinutes: number,
  note = ""
): Promise<SleepSession> {
  const db = await loadLocalDb();
  const now = new Date();
  const started = new Date(now.getTime() - durationMinutes * 60000);
  const evalRes = evaluateSleepScore(durationMinutes, 0, 0);

  const sess: SleepSession = {
    id: allocateId(db),
    date_str: todayDateStr(now),
    started_at: started.toISOString(),
    ended_at: now.toISOString(),
    duration_minutes: durationMinutes,
    status: "completed",
    snore_count: 0,
    sleep_talk_count: 0,
    avg_ambient_db: -55,
    events: [],
    sleep_score: evalRes.score,
    deep_ratio: evalRes.deepRatio,
    ai_summary: note ? `${evalRes.summary} 备注：${note}` : evalRes.summary,
    ai_advice: evalRes.advice,
  };
  db.sleepSessions.unshift(sess);
  await saveLocalDb(db);
  return sess;
}

// --- Personal Memory AI Chat ---

export async function localFetchChatMessages(): Promise<ChatMessage[]> {
  const db = await loadLocalDb();
  return db.chatMessages.slice(-80);
}

export async function localSendChatMessage(
  settings: AppSettings,
  message: string,
  days = 7
): Promise<{ user_message: ChatMessage; assistant_message: ChatMessage }> {
  const db = await loadLocalDb();
  const cutoffMs = Date.now() - days * 24 * 3600 * 1000;

  const recentSegs = db.segments
    .filter((s) => new Date(s.started_at).getTime() >= cutoffMs)
    .slice(0, 35);

  const recentTodos = db.todos.slice(0, 30);
  const recentSleep = db.sleepSessions.slice(0, 5);
  const monthStr = currentMonthStr();
  const monthExpenses = db.expenses
    .filter((e) => e.month_str === monthStr)
    .slice(0, 40);
  const topPeople = db.people.slice(0, 15);

  const memoryParts: string[] = [];

  if (recentSegs.length > 0) {
    memoryParts.push(
      "【近期对话记录】\n" +
        recentSegs
          .map((s) => {
            const lines = s.utterances
              .slice(0, 8)
              .map((u) => `${u.speaker}: ${u.text}`)
              .join(" | ");
            return `- [${s.date_str} ${formatLocalHHMM(s.started_at)}] 摘要: ${
              s.summary
            } | 情绪: ${s.mood_label} | 原话: ${lines}`;
          })
          .join("\n")
    );
  }

  if (recentTodos.length > 0) {
    memoryParts.push(
      "【待办事项】\n" +
        recentTodos
          .map(
            (t) =>
              `- [${t.completed ? "已完成" : "待办"}] ${t.title}（负责人:${
                t.owner
              } ${t.due_hint}）`
          )
          .join("\n")
    );
  }

  if (monthExpenses.length > 0) {
    const expSum = monthExpenses
      .filter((e) => e.record_type !== "income")
      .reduce((acc, e) => acc + e.amount, 0);
    memoryParts.push(
      `【${monthStr} 记账账单（累计支出 ¥${expSum.toFixed(2)}）】\n` +
        monthExpenses
          .map(
            (e) =>
              `- [${e.date_str}] ${e.record_type === "income" ? "+" : "-"}¥${e.amount.toFixed(
                2
              )} ${e.item}（${e.category}${e.merchant ? "/" + e.merchant : ""}）`
          )
          .join("\n")
    );
  }

  if (topPeople.length > 0) {
    memoryParts.push(
      "【人物关系档案】\n" +
        topPeople
          .map(
            (p) =>
              `- ${p.name}（${p.relation_role}，互动${p.interaction_count}次）：` +
              `事实=[${p.facts.join("；")}]，待跟进承诺=[${p.commitments.join(
                "；"
              )}]，最近互动=${p.last_summary}`
          )
          .join("\n")
    );
  }

  if (recentSleep.length > 0) {
    memoryParts.push(
      "【近期睡眠】\n" +
        recentSleep
          .map(
            (s) =>
              `- [${s.date_str}] 时长 ${(s.duration_minutes / 60).toFixed(
                1
              )}h，评分 ${s.sleep_score}，${s.ai_summary}`
          )
          .join("\n")
    );
  }

  const systemPrompt =
    "你是用户的私人全天候记忆助理 EchoDaily（基于 DeepSeek）。" +
    "请严格基于下方用户手机本地存储的真实记忆回答问题，给出清晰、具体、有同理心且可执行的回答；" +
    "如果记忆里没有提及相关内容，请坦诚说明，不要编造。\n\n" +
    (memoryParts.length > 0
      ? memoryParts.join("\n\n")
      : "（用户本地目前暂无历史录音/记账/人物记忆数据）");

  const history = db.chatMessages.slice(-10).map((m) => ({
    role: m.role,
    content: m.content,
  }));

  const replyText = await chatWithMemoryDirect(
    settings,
    systemPrompt,
    history,
    message
  );

  const nowIso = new Date().toISOString();
  const userMsg: ChatMessage = {
    id: allocateId(db),
    role: "user",
    content: message,
    cited_count: 0,
    created_at: nowIso,
  };
  const assistantMsg: ChatMessage = {
    id: allocateId(db),
    role: "assistant",
    content: replyText,
    cited_count: recentSegs.length,
    created_at: new Date().toISOString(),
  };

  db.chatMessages.push(userMsg, assistantMsg);
  await saveLocalDb(db);
  return { user_message: userMsg, assistant_message: assistantMsg };
}

export async function localClearChatMessages(): Promise<void> {
  const db = await loadLocalDb();
  db.chatMessages = [];
  await saveLocalDb(db);
}

// --- Bookkeeping / Expenses ---

export async function localFetchBookkeepingSummary(
  monthStr?: string
): Promise<BookkeepingSummary> {
  const db = await loadLocalDb();
  const targetMonth = monthStr || currentMonthStr();
  const today = todayDateStr();
  const records = db.expenses.filter((e) => e.month_str === targetMonth);

  let monthExpense = 0;
  let monthIncome = 0;
  let todayExpense = 0;
  const catTotals = new Map<string, number>();

  for (const r of records) {
    if (r.record_type === "income") {
      monthIncome += r.amount;
    } else {
      monthExpense += r.amount;
      if (r.date_str === today) {
        todayExpense += r.amount;
      }
      catTotals.set(r.category, (catTotals.get(r.category) || 0) + r.amount);
    }
  }

  const categories: CategoryTotal[] = Array.from(catTotals.entries())
    .map(([category, total]) => ({
      category,
      total: Math.round(total * 100) / 100,
      ratio: monthExpense > 0 ? Math.round((total / monthExpense) * 1000) / 1000 : 0,
    }))
    .sort((a, b) => b.total - a.total);

  return {
    month_str: targetMonth,
    month_expense: Math.round(monthExpense * 100) / 100,
    month_income: Math.round(monthIncome * 100) / 100,
    today_expense: Math.round(todayExpense * 100) / 100,
    categories,
    records,
  };
}

export async function localCreateManualExpense(payload: {
  item: string;
  amount: number;
  category: string;
  merchant?: string;
  record_type?: "expense" | "income";
  note?: string;
}): Promise<ExpenseRecord> {
  const db = await loadLocalDb();
  const created = saveExpensesInDb(
    db,
    [
      {
        item: payload.item,
        amount: Math.round(payload.amount * 100) / 100,
        category: payload.category || "餐饮",
        merchant: payload.merchant || "",
        record_type: payload.record_type || "expense",
        note: payload.note || "",
      },
    ],
    "manual",
    null
  );
  await saveLocalDb(db);
  return created[0];
}

export async function localQuickExpenseText(
  settings: AppSettings,
  text: string
): Promise<ExpenseRecord[]> {
  const drafts = await parseQuickExpenseDirect(settings, text);
  if (drafts.length === 0) return [];
  const db = await loadLocalDb();
  const created = saveExpensesInDb(db, drafts, "quick_text", null);
  await saveLocalDb(db);
  return created;
}

export async function localQuickExpenseAudio(
  settings: AppSettings,
  fileUri: string
): Promise<ExpenseRecord[]> {
  const transcript = await transcribeAudioDirect(settings, fileUri);
  if (!transcript) return [];
  const drafts = await parseQuickExpenseDirect(settings, transcript);
  if (drafts.length === 0) return [];
  const db = await loadLocalDb();
  const created = saveExpensesInDb(db, drafts, "quick_voice", null);
  await saveLocalDb(db);
  return created;
}

export async function localDeleteExpense(expenseId: number): Promise<void> {
  const db = await loadLocalDb();
  db.expenses = db.expenses.filter((e) => e.id !== expenseId);
  await saveLocalDb(db);
}

// --- People & Relationship Graph ---

export async function localFetchPeople(): Promise<PersonProfile[]> {
  const db = await loadLocalDb();
  return [...db.people].sort((a, b) =>
    a.last_interaction_at < b.last_interaction_at ? 1 : -1
  );
}

export async function localCreateOrUpdatePerson(payload: {
  name: string;
  relation_role: string;
  facts?: string[];
  commitments?: string[];
}): Promise<PersonProfile> {
  const db = await loadLocalDb();
  const nameLower = payload.name.trim().toLowerCase();
  const nowIso = new Date().toISOString();
  let existing = db.people.find(
    (p) => p.name.trim().toLowerCase() === nameLower
  );

  if (!existing) {
    existing = {
      id: allocateId(db),
      name: payload.name.trim(),
      relation_role: payload.relation_role || "朋友",
      facts: dedupStrings(payload.facts || [], 20),
      commitments: dedupStrings(payload.commitments || [], 20),
      interaction_count: 1,
      avg_mood_score: 0.2,
      last_summary: "手动创建档案",
      last_interaction_at: nowIso,
      recent_interactions: [],
    };
    db.people.unshift(existing);
  } else {
    existing.relation_role = payload.relation_role || existing.relation_role;
    if (payload.facts) {
      existing.facts = dedupStrings([...existing.facts, ...payload.facts], 20);
    }
    if (payload.commitments) {
      existing.commitments = dedupStrings(
        [...existing.commitments, ...payload.commitments],
        20
      );
    }
    existing.last_interaction_at = nowIso;
  }

  await saveLocalDb(db);
  return existing;
}

export async function localMergePeople(
  sourcePersonId: number,
  targetPersonId: number
): Promise<PersonProfile> {
  const db = await loadLocalDb();
  const src = db.people.find((p) => p.id === sourcePersonId);
  const dst = db.people.find((p) => p.id === targetPersonId);
  if (!src || !dst) throw new Error("人物档案不存在");
  if (src.id === dst.id) return dst;

  const totalCount = (src.interaction_count || 0) + (dst.interaction_count || 0);
  if (totalCount > 0) {
    dst.avg_mood_score =
      Math.round(
        ((src.avg_mood_score * src.interaction_count +
          dst.avg_mood_score * dst.interaction_count) /
          totalCount) *
          100
      ) / 100;
  }
  dst.interaction_count = totalCount;
  dst.facts = dedupStrings([...dst.facts, ...src.facts], 25);
  dst.commitments = dedupStrings([...dst.commitments, ...src.commitments], 25);
  dst.recent_interactions = [
    ...dst.recent_interactions,
    ...src.recent_interactions,
  ]
    .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
    .slice(0, 20);

  if (src.last_interaction_at > dst.last_interaction_at) {
    dst.last_interaction_at = src.last_interaction_at;
    dst.last_summary = src.last_summary;
  }

  db.people = db.people.filter((p) => p.id !== sourcePersonId);
  await saveLocalDb(db);
  return dst;
}

export async function localDeletePerson(personId: number): Promise<void> {
  const db = await loadLocalDb();
  db.people = db.people.filter((p) => p.id !== personId);
  await saveLocalDb(db);
}
