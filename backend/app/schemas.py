from datetime import datetime
from typing import List, Literal, Optional
from pydantic import BaseModel, Field


# --- Structured Output Schemas for AI Providers ---


class Utterance(BaseModel):
    speaker: str = Field(
        description="说话人标签：如果是用户本人声纹匹配则为 '我'，否则为 '对方1'、'对方2' 等"
    )
    text: str = Field(description="该轮发言的转写文本")
    emotion: str = Field(
        default="平和",
        description="说话时的语气或情绪标签，如：平静、积极、焦虑、急躁、思考、轻松",
    )


class ExtractedTodo(BaseModel):
    title: str = Field(description="清晰可执行的待办事项或承诺内容")
    owner: str = Field(default="我", description="责任人：'我' 或 '对方'")
    due_hint: str = Field(default="", description="时间提示，如 '今天下午'、'周五前'，无则留空")
    priority: Literal["high", "medium", "low"] = Field(default="medium")


class ExtractedExpense(BaseModel):
    item: str = Field(description="消费或收入项目，如 '瑞幸咖啡'、'打车到公司'、'午饭外卖'")
    amount: float = Field(gt=0, description="金额（人民币数字，正数）")
    category: str = Field(
        default="餐饮",
        description="分类之一：餐饮、交通、购物、日用、娱乐、人情、医疗、办公、其他",
    )
    merchant: str = Field(default="", description="商家或平台名，无则留空")
    record_type: Literal["expense", "income"] = Field(default="expense")
    note: str = Field(default="", description="简短备注，无则留空")


class ExtractedPersonMention(BaseModel):
    name: str = Field(description="对话中明确提到的真实人物姓名或称呼，如 '王总'、'小李'、'妈妈'（不要填'我'、'对方'、'路人'）")
    relation_role: str = Field(
        default="朋友",
        description="关系类型之一：客户、同事、领导、合作伙伴、朋友、家人",
    )
    facts: List[str] = Field(
        default_factory=list,
        description="新发现的关于此人的偏好、背景或雷区标签（1~3条短语）",
    )
    commitments: List[str] = Field(
        default_factory=list,
        description="与该人物相关的承诺事项（如 '明天下午发报价给王总'）",
    )
    interaction_summary: str = Field(
        default="", description="本次与该人物相关的 1 句话互动纪要"
    )
    interaction_mood: float = Field(
        default=0.0, ge=-1.0, le=1.0, description="本次互动氛围分值 -1.0 到 1.0"
    )


class SegmentAnalysisResult(BaseModel):
    has_meaningful_speech: bool = Field(
        default=True, description="音频中是否包含有意义的人声对话（纯噪音/自言自语碎片为 False）"
    )
    summary: str = Field(description="1~3 句简明扼要的对话片段纪要")
    utterances: List[Utterance] = Field(
        default_factory=list, description="区分说话人后的对话逐字记录"
    )
    mood_label: str = Field(
        default="平和", description="用户本人在本段对话中的主要情绪，如：专注、愉悦、疲惫、紧绷、平和"
    )
    mood_score: float = Field(
        default=0.0,
        ge=-1.0,
        le=1.0,
        description="情绪分值：-1.0(极度负面/压力大) 到 0.0(平静) 到 1.0(极度积极)",
    )
    my_speaking_ratio: float = Field(
        default=0.5,
        ge=0.0,
        le=1.0,
        description="用户本人（'我'）的发言时长或字数占比（0.0~1.0）",
    )
    topics: List[str] = Field(default_factory=list, description="1~3 个核心话题标签")
    communication_note: str = Field(
        default="", description="一句针对用户本人沟通表现的即时观察或建议"
    )
    todos: List[ExtractedTodo] = Field(
        default_factory=list, description="从对话中提取的待办或承诺事项"
    )
    expenses: List[ExtractedExpense] = Field(
        default_factory=list,
        description="仅当用户本人明确发生真实个人花销/收入时提取（如'买咖啡花了18块'）；严禁把工作项目报价、合同金额或别人花钱误记为消费",
    )
    people_mentions: List[ExtractedPersonMention] = Field(
        default_factory=list,
        description="对话中明确提到的具名人物及其画像、承诺与互动氛围",
    )


class DailyReviewAIResult(BaseModel):
    executive_summary: str = Field(description="今日全天对话的高质量复盘总结（3~5 句话）")
    key_decisions: List[str] = Field(
        default_factory=list, description="今天达成的重要决定或结论"
    )
    top_topics: List[str] = Field(
        default_factory=list, description="今天占用最多精力的 3~5 个核心话题"
    )
    communication_strengths: List[str] = Field(
        default_factory=list, description="今天沟通中做得好的地方（2~3 条）"
    )
    improvement_suggestions: List[str] = Field(
        default_factory=list, description="明天可以优化的沟通或精力管理建议（2~3 条）"
    )


# --- REST API Response Schemas ---


class TodoOut(BaseModel):
    id: int
    segment_id: Optional[int]
    date_str: str
    title: str
    owner: str
    due_hint: str
    priority: str
    completed: bool
    created_at: datetime


class TodoUpdateRequest(BaseModel):
    completed: Optional[bool] = None
    title: Optional[str] = None
    priority: Optional[Literal["high", "medium", "low"]] = None


class SegmentOut(BaseModel):
    id: int
    date_str: str
    started_at: datetime
    ended_at: datetime
    duration_sec: float
    summary: str
    utterances: List[Utterance]
    mood_label: str
    mood_score: float
    my_speaking_ratio: float
    topics: List[str]
    communication_note: str
    provider_used: str
    raw_audio_deleted: bool
    todos: List[TodoOut] = []


class DailyReportOut(BaseModel):
    date_str: str
    executive_summary: str
    key_decisions: List[str]
    top_topics: List[str]
    avg_mood_score: float
    avg_my_speaking_ratio: float
    communication_strengths: List[str]
    improvement_suggestions: List[str]
    segment_count: int
    mood_timeline: List[dict] = []
    updated_at: datetime


class VoiceprintStatusOut(BaseModel):
    enrolled: bool
    user_label: str = "我"
    duration_sec: float = 0.0
    updated_at: Optional[datetime] = None


class UndoResultOut(BaseModel):
    deleted_segments: int
    deleted_todos: int
    window_minutes: int


# --- Translation Schemas ---


class TranslationAIResult(BaseModel):
    detected_source_lang: str = Field(default="中文", description="检测到的源语言名称")
    target_lang: str = Field(default="英语", description="目标语言名称")
    source_text: str = Field(description="原文")
    translated_text: str = Field(description="自然地道的译文")
    notes: str = Field(default="", description="一句简短的语气/地道用法说明，无则留空")


class TranslateTextRequest(BaseModel):
    text: str = Field(min_length=1, max_length=4000)
    target_lang: str = Field(
        default="auto",
        description="auto(中英自动互译) | zh | en | ja | ko",
    )


class TranslationOut(BaseModel):
    id: int
    source_lang: str
    target_lang: str
    source_text: str
    translated_text: str
    notes: str
    input_mode: str
    created_at: datetime


# --- Sleep Tracking Schemas ---


class SleepSoundEvent(BaseModel):
    time: str
    event_type: Literal["鼾声", "梦话", "环境声"] = "环境声"
    peak_db: float = -40.0
    transcript: str = ""


class SleepStartRequest(BaseModel):
    note: str = ""


class SleepEventRequest(BaseModel):
    event_type: Literal["鼾声", "梦话", "环境声"] = "环境声"
    peak_db: float = -35.0
    transcript: str = ""


class SleepEndRequest(BaseModel):
    avg_ambient_db: float = -55.0
    snore_count: Optional[int] = None
    sleep_talk_count: Optional[int] = None


class SleepManualRequest(BaseModel):
    duration_minutes: float = Field(ge=10, le=1440)
    snore_count: int = 0
    sleep_talk_count: int = 0
    note: str = ""


class SleepSessionOut(BaseModel):
    id: int
    date_str: str
    started_at: datetime
    ended_at: Optional[datetime]
    duration_minutes: float
    status: str
    snore_count: int
    sleep_talk_count: int
    avg_ambient_db: float
    events: List[SleepSoundEvent] = []
    sleep_score: int
    deep_ratio: float
    ai_summary: str
    ai_advice: str


# --- Personal Memory AI Chat Schemas ---


class ChatSendRequest(BaseModel):
    message: str = Field(min_length=1, max_length=4000)
    days: int = Field(default=7, ge=1, le=90)


class ChatMessageOut(BaseModel):
    id: int
    role: Literal["user", "assistant"]
    content: str
    cited_count: int = 0
    created_at: datetime


class ChatTurnOut(BaseModel):
    user_message: ChatMessageOut
    assistant_message: ChatMessageOut


# --- Bookkeeping / Expense Schemas ---


class ExpenseOut(BaseModel):
    id: int
    segment_id: Optional[int]
    date_str: str
    month_str: str
    item: str
    amount: float
    category: str
    merchant: str
    record_type: str
    source: str
    note: str
    mood_context: str
    created_at: datetime


class ExpenseManualCreate(BaseModel):
    item: str = Field(min_length=1, max_length=128)
    amount: float = Field(gt=0)
    category: str = Field(default="餐饮")
    merchant: str = Field(default="")
    record_type: Literal["expense", "income"] = Field(default="expense")
    note: str = Field(default="")


class ExpenseQuickTextRequest(BaseModel):
    text: str = Field(min_length=1, max_length=500)


class CategoryTotal(BaseModel):
    category: str
    total: float
    ratio: float


class BookkeepingSummaryOut(BaseModel):
    month_str: str
    month_expense: float
    month_income: float
    today_expense: float
    categories: List[CategoryTotal] = []
    records: List[ExpenseOut] = []


# --- People & Relationship Graph (Personal CRM) Schemas ---


class PersonInteractionOut(BaseModel):
    id: int
    date_str: str
    summary: str
    mood_score: float
    created_at: datetime


class PersonProfileOut(BaseModel):
    id: int
    name: str
    relation_role: str
    facts: List[str] = []
    commitments: List[str] = []
    interaction_count: int
    avg_mood_score: float
    last_summary: str
    last_interaction_at: datetime
    recent_interactions: List[PersonInteractionOut] = []


class PersonCreateOrUpdateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    relation_role: str = Field(default="朋友")
    facts: Optional[List[str]] = None
    commitments: Optional[List[str]] = None


class PersonMergeRequest(BaseModel):
    source_person_id: int
    target_person_id: int
