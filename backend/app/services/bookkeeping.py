from collections import defaultdict
from datetime import datetime
from pathlib import Path
from typing import List, Optional

from sqlalchemy.orm import Session

from ..database import ExpenseRecord
from ..schemas import (
    BookkeepingSummaryOut,
    CategoryTotal,
    ExpenseManualCreate,
    ExpenseOut,
    ExtractedExpense,
)
from .analyzer import _ensure_utc
from .providers import get_provider


def serialize_expense(row: ExpenseRecord) -> ExpenseOut:
    return ExpenseOut(
        id=row.id,
        segment_id=row.segment_id,
        date_str=row.date_str,
        month_str=row.month_str,
        item=row.item,
        amount=round(row.amount, 2),
        category=row.category,
        merchant=row.merchant,
        record_type=row.record_type,
        source=row.source,
        note=row.note,
        mood_context=row.mood_context,
        created_at=_ensure_utc(row.created_at),
    )


def save_extracted_expenses(
    db: Session,
    items: List[ExtractedExpense],
    date_str: str,
    segment_id: Optional[int] = None,
    source: str = "auto",
    mood_context: str = "",
) -> List[ExpenseRecord]:
    created: List[ExpenseRecord] = []
    month_str = date_str[:7]
    for e in items:
        row = ExpenseRecord(
            segment_id=segment_id,
            date_str=date_str,
            month_str=month_str,
            item=e.item[:128],
            amount=round(float(e.amount), 2),
            category=e.category[:32] or "其他",
            merchant=e.merchant[:64],
            record_type=e.record_type,
            source=source,
            note=e.note,
            mood_context=mood_context[:32],
        )
        db.add(row)
        created.append(row)
    return created


def create_manual_expense(
    db: Session, payload: ExpenseManualCreate
) -> ExpenseOut:
    now_local = datetime.now().astimezone()
    date_str = now_local.strftime("%Y-%m-%d")
    row = ExpenseRecord(
        date_str=date_str,
        month_str=date_str[:7],
        item=payload.item.strip()[:128],
        amount=round(float(payload.amount), 2),
        category=payload.category.strip()[:32] or "其他",
        merchant=payload.merchant.strip()[:64],
        record_type=payload.record_type,
        source="manual",
        note=payload.note.strip(),
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return serialize_expense(row)


async def quick_expense_from_text(db: Session, text: str) -> List[ExpenseOut]:
    provider = get_provider()
    parsed = await provider.parse_quick_expense(text)
    if not parsed:
        return []
    date_str = datetime.now().astimezone().strftime("%Y-%m-%d")
    rows = save_extracted_expenses(db, parsed, date_str=date_str, source="manual")
    db.commit()
    for r in rows:
        db.refresh(r)
    return [serialize_expense(r) for r in rows]


async def quick_expense_from_audio(
    db: Session, temp_audio_path: Path, mime_type: str
) -> tuple[str, List[ExpenseOut]]:
    provider = get_provider()
    try:
        transcript = await provider.transcribe_short_clip(temp_audio_path, mime_type)
    finally:
        try:
            temp_audio_path.unlink(missing_ok=True)
        except OSError:
            pass

    if not transcript:
        return "", []

    parsed = await provider.parse_quick_expense(transcript)
    if not parsed:
        return transcript, []

    date_str = datetime.now().astimezone().strftime("%Y-%m-%d")
    rows = save_extracted_expenses(db, parsed, date_str=date_str, source="voice")
    db.commit()
    for r in rows:
        db.refresh(r)
    return transcript, [serialize_expense(r) for r in rows]


def get_bookkeeping_summary(
    db: Session, month_str: Optional[str] = None
) -> BookkeepingSummaryOut:
    now_local = datetime.now().astimezone()
    today_str = now_local.strftime("%Y-%m-%d")
    target_month = month_str or today_str[:7]

    rows = (
        db.query(ExpenseRecord)
        .filter(ExpenseRecord.month_str == target_month)
        .order_by(ExpenseRecord.id.desc())
        .all()
    )

    month_expense = 0.0
    month_income = 0.0
    today_expense = 0.0
    by_cat: dict[str, float] = defaultdict(float)

    for r in rows:
        if r.record_type == "income":
            month_income += r.amount
        else:
            month_expense += r.amount
            by_cat[r.category] += r.amount
            if r.date_str == today_str:
                today_expense += r.amount

    categories = [
        CategoryTotal(
            category=cat,
            total=round(total, 2),
            ratio=round(total / month_expense, 3) if month_expense > 0 else 0.0,
        )
        for cat, total in sorted(by_cat.items(), key=lambda kv: kv[1], reverse=True)
    ]

    return BookkeepingSummaryOut(
        month_str=target_month,
        month_expense=round(month_expense, 2),
        month_income=round(month_income, 2),
        today_expense=round(today_expense, 2),
        categories=categories,
        records=[serialize_expense(r) for r in rows],
    )
