import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import List, Optional, Set

from fastapi import WebSocket
from sqlalchemy.orm import Session

from ..database import ConversationSegment, TodoItem, Voiceprint
from ..schemas import SegmentOut, TodoOut, Utterance
from .providers import get_provider


class ConnectionManager:
    """Broadcasts near-real-time segment & todo events to connected mobile apps."""

    def __init__(self) -> None:
        self.active: Set[WebSocket] = set()

    async def connect(self, ws: WebSocket) -> None:
        await ws.accept()
        self.active.add(ws)

    def disconnect(self, ws: WebSocket) -> None:
        self.active.discard(ws)

    async def broadcast(self, event: dict) -> None:
        dead: List[WebSocket] = []
        payload = json.dumps(event, ensure_ascii=False, default=str)
        for ws in list(self.active):
            try:
                await ws.send_text(payload)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.disconnect(ws)


ws_manager = ConnectionManager()


def _ensure_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def serialize_todo(item: TodoItem) -> TodoOut:
    return TodoOut(
        id=item.id,
        segment_id=item.segment_id,
        date_str=item.date_str,
        title=item.title,
        owner=item.owner,
        due_hint=item.due_hint,
        priority=item.priority,
        completed=item.completed,
        created_at=_ensure_utc(item.created_at),
    )


def serialize_segment(db: Session, seg: ConversationSegment) -> SegmentOut:
    todos = (
        db.query(TodoItem)
        .filter(TodoItem.segment_id == seg.id)
        .order_by(TodoItem.id.asc())
        .all()
    )
    utterances_raw = json.loads(seg.utterances_json or "[]")
    utterances = [Utterance(**u) for u in utterances_raw]
    topics = json.loads(seg.topics_json or "[]")
    return SegmentOut(
        id=seg.id,
        date_str=seg.date_str,
        started_at=_ensure_utc(seg.started_at),
        ended_at=_ensure_utc(seg.ended_at),
        duration_sec=seg.duration_sec,
        summary=seg.summary,
        utterances=utterances,
        mood_label=seg.mood_label,
        mood_score=seg.mood_score,
        my_speaking_ratio=seg.my_speaking_ratio,
        topics=topics,
        communication_note=seg.communication_note,
        provider_used=seg.provider_used,
        raw_audio_deleted=seg.raw_audio_deleted,
        todos=[serialize_todo(t) for t in todos],
    )


async def process_audio_chunk(
    db: Session,
    temp_audio_path: Path,
    mime_type: str,
    started_at: datetime,
    ended_at: datetime,
    duration_sec: float,
) -> Optional[SegmentOut]:
    """
    Core burn-after-reading pipeline:
    1. Load optional user voiceprint reference.
    2. Call active pluggable AI provider.
    3. ALWAYS delete raw temp audio file in finally block (burn-after-reading).
    4. Persist transcript/summary/todos and broadcast near-real-time event over WS.
    """
    provider = get_provider()
    vp = db.query(Voiceprint).order_by(Voiceprint.id.desc()).first()
    vp_path = Path(vp.audio_path) if vp and vp.audio_path else None
    vp_mime = vp.mime_type if vp else None

    try:
        analysis = await provider.analyze_audio_segment(
            audio_path=temp_audio_path,
            mime_type=mime_type,
            voiceprint_path=vp_path,
            voiceprint_mime_type=vp_mime,
        )
    finally:
        # Burn-after-reading: unconditionally delete raw audio file
        try:
            if temp_audio_path.exists():
                temp_audio_path.unlink()
        except OSError:
            pass

    if not analysis.has_meaningful_speech:
        return None

    local_date = started_at.astimezone().strftime("%Y-%m-%d")
    seg = ConversationSegment(
        date_str=local_date,
        started_at=started_at,
        ended_at=ended_at,
        duration_sec=duration_sec,
        summary=analysis.summary,
        utterances_json=json.dumps(
            [u.model_dump() for u in analysis.utterances], ensure_ascii=False
        ),
        mood_label=analysis.mood_label,
        mood_score=analysis.mood_score,
        my_speaking_ratio=analysis.my_speaking_ratio,
        topics_json=json.dumps(analysis.topics, ensure_ascii=False),
        communication_note=analysis.communication_note,
        provider_used=provider.name,
        raw_audio_deleted=not temp_audio_path.exists(),
    )
    db.add(seg)
    db.flush()

    created_todos: List[TodoItem] = []
    for t in analysis.todos:
        todo = TodoItem(
            segment_id=seg.id,
            date_str=local_date,
            title=t.title,
            owner=t.owner,
            due_hint=t.due_hint,
            priority=t.priority,
            completed=False,
        )
        db.add(todo)
        created_todos.append(todo)

    # Auto-save extracted expenses & people mentions from daily conversations
    if analysis.expenses:
        from .bookkeeping import save_extracted_expenses

        save_extracted_expenses(
            db=db,
            items=analysis.expenses,
            date_str=local_date,
            segment_id=seg.id,
            source="auto",
            mood_context=analysis.mood_label,
        )

    if analysis.people_mentions:
        from .people_crm import upsert_people_mentions

        upsert_people_mentions(
            db=db,
            mentions=analysis.people_mentions,
            date_str=local_date,
            segment_id=seg.id,
            fallback_summary=analysis.summary,
        )

    db.commit()
    db.refresh(seg)
    for t in created_todos:
        db.refresh(t)

    seg_out = serialize_segment(db, seg)

    # Push near-real-time event to mobile client for local notification + live UI update
    await ws_manager.broadcast(
        {
            "type": "segment_analyzed",
            "segment": seg_out.model_dump(mode="json"),
        }
    )
    return seg_out


def undo_recent_minutes(db: Session, minutes: int = 5) -> tuple[int, int]:
    """Delete all segments and associated todos created within the last N minutes."""
    cutoff = datetime.now(timezone.utc) - timedelta(minutes=minutes)
    recent_segments = (
        db.query(ConversationSegment)
        .filter(ConversationSegment.created_at >= cutoff)
        .all()
    )
    if not recent_segments:
        return 0, 0

    seg_ids = [s.id for s in recent_segments]
    deleted_todos = (
        db.query(TodoItem)
        .filter(TodoItem.segment_id.in_(seg_ids))
        .delete(synchronize_session=False)
    )
    deleted_segments = (
        db.query(ConversationSegment)
        .filter(ConversationSegment.id.in_(seg_ids))
        .delete(synchronize_session=False)
    )
    db.commit()
    return deleted_segments, deleted_todos
