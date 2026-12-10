from pathlib import Path

from sqlalchemy.orm import Session

from ..database import TranslationRecord
from ..schemas import TranslationOut
from .analyzer import _ensure_utc
from .providers import get_provider


def serialize_translation(rec: TranslationRecord) -> TranslationOut:
    return TranslationOut(
        id=rec.id,
        source_lang=rec.source_lang,
        target_lang=rec.target_lang,
        source_text=rec.source_text,
        translated_text=rec.translated_text,
        notes=rec.notes,
        input_mode=rec.input_mode,
        created_at=_ensure_utc(rec.created_at),
    )


async def run_text_translation(
    db: Session, text: str, target_lang: str = "auto"
) -> TranslationOut:
    provider = get_provider()
    res = await provider.translate_text(text=text, target_lang=target_lang)
    rec = TranslationRecord(
        source_lang=res.detected_source_lang,
        target_lang=res.target_lang,
        source_text=res.source_text or text,
        translated_text=res.translated_text,
        notes=res.notes,
        input_mode="text",
    )
    db.add(rec)
    db.commit()
    db.refresh(rec)
    return serialize_translation(rec)


async def run_audio_translation(
    db: Session,
    temp_audio_path: Path,
    mime_type: str,
    target_lang: str = "auto",
) -> TranslationOut:
    provider = get_provider()
    try:
        res = await provider.translate_audio(
            audio_path=temp_audio_path,
            mime_type=mime_type,
            target_lang=target_lang,
        )
    finally:
        # Burn-after-reading for translation audio too
        try:
            if temp_audio_path.exists():
                temp_audio_path.unlink()
        except OSError:
            pass

    rec = TranslationRecord(
        source_lang=res.detected_source_lang,
        target_lang=res.target_lang,
        source_text=res.source_text or "（未识别到清晰语音）",
        translated_text=res.translated_text,
        notes=res.notes,
        input_mode="voice",
    )
    db.add(rec)
    db.commit()
    db.refresh(rec)
    return serialize_translation(rec)
