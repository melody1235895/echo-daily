import json
from datetime import datetime, timezone
from typing import Optional

from sqlalchemy.orm import Session

from ..database import ConversationSegment, DailyReport
from ..schemas import DailyReportOut
from .analyzer import ws_manager
from .providers import get_provider


def _to_local_hhmm(dt: datetime) -> str:
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone().strftime("%H:%M")


def _build_mood_timeline(segments: list[ConversationSegment]) -> list[dict]:
    return [
        {
            "segment_id": s.id,
            "time": _to_local_hhmm(s.started_at),
            "mood_score": round(s.mood_score, 2),
            "mood_label": s.mood_label,
            "my_speaking_ratio": round(s.my_speaking_ratio, 2),
        }
        for s in segments
    ]


def serialize_daily_report(
    report: DailyReport, segments: list[ConversationSegment]
) -> DailyReportOut:
    return DailyReportOut(
        date_str=report.date_str,
        executive_summary=report.executive_summary,
        key_decisions=json.loads(report.key_decisions_json or "[]"),
        top_topics=json.loads(report.top_topics_json or "[]"),
        avg_mood_score=round(report.avg_mood_score, 2),
        avg_my_speaking_ratio=round(report.avg_my_speaking_ratio, 2),
        communication_strengths=json.loads(
            report.communication_strengths_json or "[]"
        ),
        improvement_suggestions=json.loads(
            report.improvement_suggestions_json or "[]"
        ),
        segment_count=report.segment_count,
        mood_timeline=_build_mood_timeline(segments),
        updated_at=report.updated_at,
    )


async def generate_or_refresh_daily_report(
    db: Session, date_str: str
) -> Optional[DailyReportOut]:
    segments = (
        db.query(ConversationSegment)
        .filter(ConversationSegment.date_str == date_str)
        .order_by(ConversationSegment.started_at.asc())
        .all()
    )
    if not segments:
        return None

    avg_mood = sum(s.mood_score for s in segments) / len(segments)
    avg_ratio = sum(s.my_speaking_ratio for s in segments) / len(segments)

    summaries_payload = [
        {
            "time": _to_local_hhmm(s.started_at),
            "duration_sec": round(s.duration_sec, 1),
            "summary": s.summary,
            "mood_label": s.mood_label,
            "mood_score": s.mood_score,
            "my_speaking_ratio": s.my_speaking_ratio,
            "topics": json.loads(s.topics_json or "[]"),
            "communication_note": s.communication_note,
        }
        for s in segments
    ]

    provider = get_provider()
    ai_review = await provider.generate_daily_review(date_str, summaries_payload)

    existing = (
        db.query(DailyReport).filter(DailyReport.date_str == date_str).first()
    )
    if existing:
        existing.executive_summary = ai_review.executive_summary
        existing.key_decisions_json = json.dumps(
            ai_review.key_decisions, ensure_ascii=False
        )
        existing.top_topics_json = json.dumps(ai_review.top_topics, ensure_ascii=False)
        existing.avg_mood_score = avg_mood
        existing.avg_my_speaking_ratio = avg_ratio
        existing.communication_strengths_json = json.dumps(
            ai_review.communication_strengths, ensure_ascii=False
        )
        existing.improvement_suggestions_json = json.dumps(
            ai_review.improvement_suggestions, ensure_ascii=False
        )
        existing.segment_count = len(segments)
        existing.updated_at = datetime.now(timezone.utc)
        report = existing
    else:
        report = DailyReport(
            date_str=date_str,
            executive_summary=ai_review.executive_summary,
            key_decisions_json=json.dumps(ai_review.key_decisions, ensure_ascii=False),
            top_topics_json=json.dumps(ai_review.top_topics, ensure_ascii=False),
            avg_mood_score=avg_mood,
            avg_my_speaking_ratio=avg_ratio,
            communication_strengths_json=json.dumps(
                ai_review.communication_strengths, ensure_ascii=False
            ),
            improvement_suggestions_json=json.dumps(
                ai_review.improvement_suggestions, ensure_ascii=False
            ),
            segment_count=len(segments),
        )
        db.add(report)

    db.commit()
    db.refresh(report)
    report_out = serialize_daily_report(report, segments)
    await ws_manager.broadcast(
        {
            "type": "daily_report_updated",
            "report": report_out.model_dump(mode="json"),
        }
    )
    return report_out
