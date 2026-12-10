from datetime import datetime, timezone
from sqlalchemy import (
    Boolean,
    Column,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
    create_engine,
)
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from .config import settings


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Base(DeclarativeBase):
    pass


class Voiceprint(Base):
    __tablename__ = "voiceprints"

    id = Column(Integer, primary_key=True, index=True)
    user_label = Column(String(64), default="我", nullable=False)
    audio_path = Column(String(512), nullable=False)
    mime_type = Column(String(64), default="audio/m4a", nullable=False)
    duration_sec = Column(Float, default=0.0, nullable=False)
    updated_at = Column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)


class ConversationSegment(Base):
    __tablename__ = "conversation_segments"

    id = Column(Integer, primary_key=True, index=True)
    date_str = Column(String(10), index=True, nullable=False)  # YYYY-MM-DD
    started_at = Column(DateTime(timezone=True), nullable=False)
    ended_at = Column(DateTime(timezone=True), nullable=False)
    duration_sec = Column(Float, default=0.0, nullable=False)

    summary = Column(Text, nullable=False)
    utterances_json = Column(Text, default="[]", nullable=False)
    mood_label = Column(String(32), default="平和", nullable=False)
    mood_score = Column(Float, default=0.0, nullable=False)  # -1.0 to 1.0
    my_speaking_ratio = Column(Float, default=0.5, nullable=False)  # 0.0 to 1.0
    topics_json = Column(Text, default="[]", nullable=False)
    communication_note = Column(Text, default="", nullable=False)

    provider_used = Column(String(32), default="mock", nullable=False)
    raw_audio_deleted = Column(Boolean, default=True, nullable=False)
    created_at = Column(DateTime(timezone=True), default=utcnow, index=True)


class TodoItem(Base):
    __tablename__ = "todo_items"

    id = Column(Integer, primary_key=True, index=True)
    segment_id = Column(
        Integer,
        ForeignKey("conversation_segments.id", ondelete="CASCADE"),
        nullable=True,
        index=True,
    )
    date_str = Column(String(10), index=True, nullable=False)
    title = Column(String(255), nullable=False)
    owner = Column(String(32), default="我", nullable=False)
    due_hint = Column(String(64), default="", nullable=False)
    priority = Column(String(16), default="medium", nullable=False)  # high|medium|low
    completed = Column(Boolean, default=False, nullable=False)
    created_at = Column(DateTime(timezone=True), default=utcnow)


class DailyReport(Base):
    __tablename__ = "daily_reports"

    id = Column(Integer, primary_key=True, index=True)
    date_str = Column(String(10), unique=True, index=True, nullable=False)
    executive_summary = Column(Text, nullable=False)
    key_decisions_json = Column(Text, default="[]", nullable=False)
    top_topics_json = Column(Text, default="[]", nullable=False)
    avg_mood_score = Column(Float, default=0.0, nullable=False)
    avg_my_speaking_ratio = Column(Float, default=0.5, nullable=False)
    communication_strengths_json = Column(Text, default="[]", nullable=False)
    improvement_suggestions_json = Column(Text, default="[]", nullable=False)
    segment_count = Column(Integer, default=0, nullable=False)
    updated_at = Column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)


class TranslationRecord(Base):
    __tablename__ = "translation_records"

    id = Column(Integer, primary_key=True, index=True)
    source_lang = Column(String(32), default="auto", nullable=False)
    target_lang = Column(String(32), default="auto", nullable=False)
    source_text = Column(Text, nullable=False)
    translated_text = Column(Text, nullable=False)
    notes = Column(Text, default="", nullable=False)
    input_mode = Column(String(16), default="voice", nullable=False)  # voice|text
    created_at = Column(DateTime(timezone=True), default=utcnow, index=True)


class SleepSession(Base):
    __tablename__ = "sleep_sessions"

    id = Column(Integer, primary_key=True, index=True)
    date_str = Column(String(10), index=True, nullable=False)
    started_at = Column(DateTime(timezone=True), nullable=False)
    ended_at = Column(DateTime(timezone=True), nullable=True)
    duration_minutes = Column(Float, default=0.0, nullable=False)
    status = Column(String(16), default="sleeping", nullable=False)  # sleeping|completed
    snore_count = Column(Integer, default=0, nullable=False)
    sleep_talk_count = Column(Integer, default=0, nullable=False)
    avg_ambient_db = Column(Float, default=-60.0, nullable=False)
    events_json = Column(Text, default="[]", nullable=False)
    sleep_score = Column(Integer, default=0, nullable=False)
    deep_ratio = Column(Float, default=0.0, nullable=False)
    ai_summary = Column(Text, default="", nullable=False)
    ai_advice = Column(Text, default="", nullable=False)
    created_at = Column(DateTime(timezone=True), default=utcnow, index=True)


class ChatMessage(Base):
    __tablename__ = "chat_messages"

    id = Column(Integer, primary_key=True, index=True)
    role = Column(String(16), nullable=False)  # user | assistant
    content = Column(Text, nullable=False)
    cited_count = Column(Integer, default=0, nullable=False)
    created_at = Column(DateTime(timezone=True), default=utcnow, index=True)


class ExpenseRecord(Base):
    __tablename__ = "expense_records"

    id = Column(Integer, primary_key=True, index=True)
    segment_id = Column(
        Integer,
        ForeignKey("conversation_segments.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    date_str = Column(String(10), index=True, nullable=False)  # YYYY-MM-DD
    month_str = Column(String(7), index=True, nullable=False)  # YYYY-MM
    item = Column(String(128), nullable=False)
    amount = Column(Float, nullable=False)
    category = Column(String(32), default="餐饮", nullable=False)
    merchant = Column(String(64), default="", nullable=False)
    record_type = Column(String(16), default="expense", nullable=False)  # expense|income
    source = Column(String(16), default="auto", nullable=False)  # auto|voice|manual
    note = Column(Text, default="", nullable=False)
    mood_context = Column(String(32), default="", nullable=False)
    created_at = Column(DateTime(timezone=True), default=utcnow, index=True)


class PersonProfile(Base):
    __tablename__ = "person_profiles"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(64), unique=True, index=True, nullable=False)
    relation_role = Column(String(32), default="朋友", nullable=False)  # 客户|同事|领导|朋友|家人|合作伙伴
    facts_json = Column(Text, default="[]", nullable=False)  # 偏好、雷区、背景标签
    commitments_json = Column(Text, default="[]", nullable=False)  # [{text, owner, done}]
    interaction_count = Column(Integer, default=1, nullable=False)
    avg_mood_score = Column(Float, default=0.0, nullable=False)
    last_summary = Column(Text, default="", nullable=False)
    last_interaction_at = Column(DateTime(timezone=True), default=utcnow, index=True)
    created_at = Column(DateTime(timezone=True), default=utcnow)


class PersonInteraction(Base):
    __tablename__ = "person_interactions"

    id = Column(Integer, primary_key=True, index=True)
    person_id = Column(
        Integer,
        ForeignKey("person_profiles.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    segment_id = Column(
        Integer,
        ForeignKey("conversation_segments.id", ondelete="SET NULL"),
        nullable=True,
    )
    date_str = Column(String(10), index=True, nullable=False)
    summary = Column(Text, nullable=False)
    mood_score = Column(Float, default=0.0, nullable=False)
    created_at = Column(DateTime(timezone=True), default=utcnow, index=True)


_db_url = settings.database_url
if _db_url.startswith("postgres://"):
    _db_url = _db_url.replace("postgres://", "postgresql://", 1)

connect_args = {"check_same_thread": False} if _db_url.startswith("sqlite") else {}
engine = create_engine(
    _db_url,
    connect_args=connect_args,
    pool_pre_ping=True,
)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


def init_db() -> None:
    Base.metadata.create_all(bind=engine)


def get_db():
    db: Session = SessionLocal()
    try:
        yield db
    finally:
        db.close()
