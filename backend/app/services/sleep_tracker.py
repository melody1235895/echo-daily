import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Optional

from sqlalchemy.orm import Session

from ..database import SleepSession
from ..schemas import SleepSessionOut, SleepSoundEvent
from .analyzer import _ensure_utc
from .providers import get_provider


def _compute_sleep_metrics(
    duration_minutes: float,
    snore_count: int,
    sleep_talk_count: int,
    avg_ambient_db: float,
) -> tuple[int, float, str, str]:
    hours = duration_minutes / 60.0

    # Base score around optimal 7~8.5h sleep window
    if hours >= 7.0 and hours <= 9.0:
        score = 92
    elif hours >= 6.0:
        score = 80
    elif hours >= 4.5:
        score = 66
    elif hours >= 1.0:
        score = 52
    else:
        score = 60  # Short nap / quick test

    # Penalize frequent loud interruptions / snoring
    score -= min(22, snore_count * 2 + sleep_talk_count * 3)
    if avg_ambient_db > -38:
        score -= 8
    score = max(35, min(98, score))

    # Estimated quiet/deep sleep ratio
    disturbance = min(0.45, (snore_count * 0.025) + (sleep_talk_count * 0.03))
    deep_ratio = round(max(0.2, min(0.88, 0.78 - disturbance)), 2)

    if hours < 1.0:
        summary = (
            f"本次记录睡眠 {round(duration_minutes, 1)} 分钟，环境平均音量 {round(avg_ambient_db)} dB，"
            f"捕捉到鼾声 {snore_count} 次、梦话/声响 {sleep_talk_count} 次。"
        )
    else:
        summary = (
            f"本次共睡 {hours:.1f} 小时，睡眠评分 {score} 分，安静深睡占比约 {int(deep_ratio * 100)}%。"
            f"夜间检测到鼾声 {snore_count} 次、梦话 {sleep_talk_count} 次。"
        )

    if snore_count >= 5:
        advice = "夜间鼾声较频繁，建议尝试侧卧睡姿、睡前避免饮酒或过饱，保持卧室空气湿润。"
    elif hours < 6.5 and hours >= 1.0:
        advice = "睡眠时长偏短，建议今晚提前 30~45 分钟放下手机入睡，中午可安排 20 分钟小憩补眠。"
    elif avg_ambient_db > -40:
        advice = "卧室夜间环境噪音偏高，建议使用白噪音或耳塞提升深睡连续性。"
    else:
        advice = "整体睡眠节律与环境安静度表现良好，继续保持规律作息！"

    return score, deep_ratio, summary, advice


def serialize_sleep_session(row: SleepSession) -> SleepSessionOut:
    raw_events = json.loads(row.events_json or "[]")
    events = [SleepSoundEvent(**e) for e in raw_events]
    return SleepSessionOut(
        id=row.id,
        date_str=row.date_str,
        started_at=_ensure_utc(row.started_at),
        ended_at=_ensure_utc(row.ended_at) if row.ended_at else None,
        duration_minutes=round(row.duration_minutes, 1),
        status=row.status,
        snore_count=row.snore_count,
        sleep_talk_count=row.sleep_talk_count,
        avg_ambient_db=round(row.avg_ambient_db, 1),
        events=events,
        sleep_score=row.sleep_score,
        deep_ratio=round(row.deep_ratio, 2),
        ai_summary=row.ai_summary,
        ai_advice=row.ai_advice,
    )


def start_sleep_session(db: Session) -> SleepSessionOut:
    # Auto-close any stale open session first
    active = (
        db.query(SleepSession)
        .filter(SleepSession.status == "sleeping")
        .order_by(SleepSession.id.desc())
        .first()
    )
    if active:
        return serialize_sleep_session(active)

    now = datetime.now(timezone.utc)
    row = SleepSession(
        date_str=now.astimezone().strftime("%Y-%m-%d"),
        started_at=now,
        status="sleeping",
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return serialize_sleep_session(row)


async def record_sleep_sound_event(
    db: Session,
    session_id: int,
    event_type: str,
    peak_db: float,
    transcript: str = "",
    temp_audio_path: Optional[Path] = None,
    mime_type: str = "audio/mp4",
) -> SleepSessionOut:
    row = db.query(SleepSession).filter(SleepSession.id == session_id).first()
    if not row:
        raise ValueError("Sleep session not found")

    final_transcript = transcript
    if temp_audio_path and temp_audio_path.exists():
        provider = get_provider()
        try:
            detected = await provider.transcribe_short_clip(temp_audio_path, mime_type)
            if detected:
                final_transcript = detected
                if len(detected) >= 2:
                    event_type = "梦话"
        except Exception:
            pass
        finally:
            try:
                temp_audio_path.unlink(missing_ok=True)
            except OSError:
                pass

    events = json.loads(row.events_json or "[]")
    now_local = datetime.now(timezone.utc).astimezone().strftime("%H:%M")
    events.append(
        {
            "time": now_local,
            "event_type": event_type,
            "peak_db": round(peak_db, 1),
            "transcript": final_transcript[:200],
        }
    )
    row.events_json = json.dumps(events[-50:], ensure_ascii=False)
    if event_type == "鼾声":
        row.snore_count += 1
    elif event_type == "梦话":
        row.sleep_talk_count += 1

    db.commit()
    db.refresh(row)
    return serialize_sleep_session(row)


def end_sleep_session(
    db: Session,
    session_id: int,
    avg_ambient_db: float = -55.0,
    snore_count: Optional[int] = None,
    sleep_talk_count: Optional[int] = None,
) -> SleepSessionOut:
    row = db.query(SleepSession).filter(SleepSession.id == session_id).first()
    if not row:
        raise ValueError("Sleep session not found")

    now = datetime.now(timezone.utc)
    started = _ensure_utc(row.started_at)
    duration_min = max(0.5, (now - started).total_seconds() / 60.0)

    if snore_count is not None:
        row.snore_count = max(row.snore_count, snore_count)
    if sleep_talk_count is not None:
        row.sleep_talk_count = max(row.sleep_talk_count, sleep_talk_count)

    score, deep_ratio, summary, advice = _compute_sleep_metrics(
        duration_min, row.snore_count, row.sleep_talk_count, avg_ambient_db
    )

    row.ended_at = now
    row.duration_minutes = duration_min
    row.avg_ambient_db = avg_ambient_db
    row.status = "completed"
    row.sleep_score = score
    row.deep_ratio = deep_ratio
    row.ai_summary = summary
    row.ai_advice = advice

    db.commit()
    db.refresh(row)
    return serialize_sleep_session(row)


def log_manual_sleep_session(
    db: Session,
    duration_minutes: float,
    snore_count: int = 0,
    sleep_talk_count: int = 0,
    note: str = "",
) -> SleepSessionOut:
    now = datetime.now(timezone.utc)
    started = now - timedelta(minutes=duration_minutes)
    score, deep_ratio, summary, advice = _compute_sleep_metrics(
        duration_minutes, snore_count, sleep_talk_count, -55.0
    )
    if note:
        summary = f"{summary} 备注：{note}"

    row = SleepSession(
        date_str=now.astimezone().strftime("%Y-%m-%d"),
        started_at=started,
        ended_at=now,
        duration_minutes=duration_minutes,
        status="completed",
        snore_count=snore_count,
        sleep_talk_count=sleep_talk_count,
        avg_ambient_db=-55.0,
        events_json="[]",
        sleep_score=score,
        deep_ratio=deep_ratio,
        ai_summary=summary,
        ai_advice=advice,
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return serialize_sleep_session(row)
