import json
from datetime import datetime, timezone
from typing import List, Optional

from sqlalchemy.orm import Session

from ..database import PersonInteraction, PersonProfile
from ..schemas import (
    ExtractedPersonMention,
    PersonCreateOrUpdateRequest,
    PersonInteractionOut,
    PersonProfileOut,
)
from .analyzer import _ensure_utc


def _merge_unique_str(existing: list[str], incoming: list[str], limit: int = 12) -> list[str]:
    seen = set()
    result = []
    for item in incoming + existing:
        clean = str(item or "").strip()
        if clean and clean not in seen:
            seen.add(clean)
            result.append(clean)
        if len(result) >= limit:
            break
    return result


def serialize_person(db: Session, row: PersonProfile) -> PersonProfileOut:
    interactions = (
        db.query(PersonInteraction)
        .filter(PersonInteraction.person_id == row.id)
        .order_by(PersonInteraction.id.desc())
        .limit(8)
        .all()
    )
    return PersonProfileOut(
        id=row.id,
        name=row.name,
        relation_role=row.relation_role,
        facts=json.loads(row.facts_json or "[]"),
        commitments=json.loads(row.commitments_json or "[]"),
        interaction_count=row.interaction_count,
        avg_mood_score=round(row.avg_mood_score, 2),
        last_summary=row.last_summary,
        last_interaction_at=_ensure_utc(row.last_interaction_at),
        recent_interactions=[
            PersonInteractionOut(
                id=i.id,
                date_str=i.date_str,
                summary=i.summary,
                mood_score=round(i.mood_score, 2),
                created_at=_ensure_utc(i.created_at),
            )
            for i in interactions
        ],
    )


def upsert_people_mentions(
    db: Session,
    mentions: List[ExtractedPersonMention],
    date_str: str,
    segment_id: Optional[int] = None,
    fallback_summary: str = "",
) -> List[PersonProfile]:
    updated: List[PersonProfile] = []
    now = datetime.now(timezone.utc)

    for m in mentions:
        name = m.name.strip()[:64]
        if not name:
            continue
        existing = db.query(PersonProfile).filter(PersonProfile.name == name).first()
        summary = (m.interaction_summary or fallback_summary or "").strip()[:300]

        if existing:
            prev_count = max(1, existing.interaction_count)
            new_count = prev_count + 1
            existing.avg_mood_score = (
                existing.avg_mood_score * prev_count + m.interaction_mood
            ) / new_count
            existing.interaction_count = new_count
            if m.relation_role and existing.relation_role == "朋友":
                existing.relation_role = m.relation_role
            existing.facts_json = json.dumps(
                _merge_unique_str(json.loads(existing.facts_json or "[]"), m.facts, 12),
                ensure_ascii=False,
            )
            existing.commitments_json = json.dumps(
                _merge_unique_str(
                    json.loads(existing.commitments_json or "[]"), m.commitments, 10
                ),
                ensure_ascii=False,
            )
            if summary:
                existing.last_summary = summary
            existing.last_interaction_at = now
            profile = existing
        else:
            profile = PersonProfile(
                name=name,
                relation_role=m.relation_role or "朋友",
                facts_json=json.dumps(_merge_unique_str([], m.facts, 12), ensure_ascii=False),
                commitments_json=json.dumps(
                    _merge_unique_str([], m.commitments, 10), ensure_ascii=False
                ),
                interaction_count=1,
                avg_mood_score=m.interaction_mood,
                last_summary=summary,
                last_interaction_at=now,
            )
            db.add(profile)
            db.flush()

        if summary:
            db.add(
                PersonInteraction(
                    person_id=profile.id,
                    segment_id=segment_id,
                    date_str=date_str,
                    summary=summary,
                    mood_score=m.interaction_mood,
                )
            )
        updated.append(profile)
    return updated


def create_or_update_person(
    db: Session, payload: PersonCreateOrUpdateRequest
) -> PersonProfileOut:
    name = payload.name.strip()[:64]
    existing = db.query(PersonProfile).filter(PersonProfile.name == name).first()
    if existing:
        existing.relation_role = payload.relation_role or existing.relation_role
        if payload.facts is not None:
            existing.facts_json = json.dumps(
                _merge_unique_str([], payload.facts, 12), ensure_ascii=False
            )
        if payload.commitments is not None:
            existing.commitments_json = json.dumps(
                _merge_unique_str([], payload.commitments, 10), ensure_ascii=False
            )
        db.commit()
        db.refresh(existing)
        return serialize_person(db, existing)

    profile = PersonProfile(
        name=name,
        relation_role=payload.relation_role or "朋友",
        facts_json=json.dumps(payload.facts or [], ensure_ascii=False),
        commitments_json=json.dumps(payload.commitments or [], ensure_ascii=False),
        interaction_count=1,
        avg_mood_score=0.0,
        last_summary="手动添加的人物档案",
    )
    db.add(profile)
    db.commit()
    db.refresh(profile)
    return serialize_person(db, profile)


def merge_people(db: Session, source_id: int, target_id: int) -> PersonProfileOut:
    if source_id == target_id:
        raise ValueError("不能将同一个人合并给自己")
    src = db.query(PersonProfile).filter(PersonProfile.id == source_id).first()
    dst = db.query(PersonProfile).filter(PersonProfile.id == target_id).first()
    if not src or not dst:
        raise ValueError("未找到要合并的人物档案")

    total_count = src.interaction_count + dst.interaction_count
    dst.avg_mood_score = (
        src.avg_mood_score * src.interaction_count
        + dst.avg_mood_score * dst.interaction_count
    ) / max(1, total_count)
    dst.interaction_count = total_count
    dst.facts_json = json.dumps(
        _merge_unique_str(
            json.loads(dst.facts_json or "[]"),
            json.loads(src.facts_json or "[]"),
            15,
        ),
        ensure_ascii=False,
    )
    dst.commitments_json = json.dumps(
        _merge_unique_str(
            json.loads(dst.commitments_json or "[]"),
            json.loads(src.commitments_json or "[]"),
            12,
        ),
        ensure_ascii=False,
    )
    db.query(PersonInteraction).filter(
        PersonInteraction.person_id == source_id
    ).update({PersonInteraction.person_id: target_id}, synchronize_session=False)
    db.delete(src)
    db.commit()
    db.refresh(dst)
    return serialize_person(db, dst)
