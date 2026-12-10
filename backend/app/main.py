import asyncio
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import List, Optional

from fastapi import (
    Depends,
    FastAPI,
    File,
    Form,
    Header,
    HTTPException,
    Query,
    UploadFile,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy.orm import Session

from .config import settings
from .database import (
    ChatMessage,
    ConversationSegment,
    DailyReport,
    ExpenseRecord,
    PersonProfile,
    SessionLocal,
    SleepSession,
    TodoItem,
    TranslationRecord,
    Voiceprint,
    get_db,
    init_db,
)
from .schemas import (
    BookkeepingSummaryOut,
    ChatMessageOut,
    ChatSendRequest,
    ChatTurnOut,
    DailyReportOut,
    ExpenseManualCreate,
    ExpenseOut,
    ExpenseQuickTextRequest,
    PersonCreateOrUpdateRequest,
    PersonMergeRequest,
    PersonProfileOut,
    SegmentOut,
    SleepEndRequest,
    SleepEventRequest,
    SleepManualRequest,
    SleepSessionOut,
    TodoOut,
    TodoUpdateRequest,
    TranslateTextRequest,
    TranslationOut,
    UndoResultOut,
    VoiceprintStatusOut,
)
from .services.analyzer import (
    process_audio_chunk,
    serialize_segment,
    serialize_todo,
    undo_recent_minutes,
    ws_manager,
)
from .services.bookkeeping import (
    create_manual_expense,
    get_bookkeeping_summary,
    quick_expense_from_audio,
    quick_expense_from_text,
)
from .services.daily_report import (
    generate_or_refresh_daily_report,
    serialize_daily_report,
)
from .services.memory_chat import (
    send_memory_chat_message,
    serialize_chat_message,
)
from .services.people_crm import (
    create_or_update_person,
    merge_people,
    serialize_person,
)
from .services.sleep_tracker import (
    end_sleep_session,
    log_manual_sleep_session,
    record_sleep_sound_event,
    serialize_sleep_session,
    start_sleep_session,
)
from .services.translator import (
    run_audio_translation,
    run_text_translation,
    serialize_translation,
)


async def _auto_review_scheduler_loop() -> None:
    """Periodically checks every 5 minutes if a 3-hour content review is due."""
    while True:
        await asyncio.sleep(300)
        interval_hours = max(0.25, settings.auto_review_interval_hours)
        db = SessionLocal()
        try:
            today = _today_str()
            seg_count = (
                db.query(ConversationSegment)
                .filter(ConversationSegment.date_str == today)
                .count()
            )
            if seg_count == 0:
                continue

            report = (
                db.query(DailyReport).filter(DailyReport.date_str == today).first()
            )
            now_utc = datetime.now(timezone.utc)

            should_generate = False
            if report is None:
                earliest = (
                    db.query(ConversationSegment)
                    .filter(ConversationSegment.date_str == today)
                    .order_by(ConversationSegment.created_at.asc())
                    .first()
                )
                if earliest and earliest.created_at:
                    created = (
                        earliest.created_at.replace(tzinfo=timezone.utc)
                        if earliest.created_at.tzinfo is None
                        else earliest.created_at
                    )
                    if now_utc - created >= timedelta(hours=interval_hours):
                        should_generate = True
            else:
                updated = (
                    report.updated_at.replace(tzinfo=timezone.utc)
                    if report.updated_at.tzinfo is None
                    else report.updated_at
                )
                has_new_segments = seg_count > report.segment_count
                if has_new_segments and (now_utc - updated) >= timedelta(
                    hours=interval_hours
                ):
                    should_generate = True

            if should_generate:
                await generate_or_refresh_daily_report(db, today)
        except Exception:
            # Never crash background scheduler loop
            pass
        finally:
            db.close()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    settings.ensure_dirs()
    init_db()
    scheduler_task = asyncio.create_task(_auto_review_scheduler_loop())
    try:
        yield
    finally:
        scheduler_task.cancel()


app = FastAPI(
    title="EchoDaily Backend",
    description="全天候录音 + 个人对话分析 Agent 后端（支持 Gemini / 国内直连 / Mock 可插拔 Provider）",
    version="0.1.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def verify_token(x_api_token: Optional[str] = Header(default=None)) -> None:
    if settings.app_api_token and x_api_token != settings.app_api_token:
        raise HTTPException(status_code=401, detail="Invalid X-API-Token")


def _today_str() -> str:
    return datetime.now().astimezone().strftime("%Y-%m-%d")


@app.get("/api/health")
def health_check():
    return {
        "status": "ok",
        "provider": settings.ai_provider,
        "burn_after_reading": True,
        "server_time": datetime.now(timezone.utc).isoformat(),
    }


# --- Voiceprint Enrollment ---


@app.get(
    "/api/voiceprint",
    response_model=VoiceprintStatusOut,
    dependencies=[Depends(verify_token)],
)
def get_voiceprint_status(db: Session = Depends(get_db)):
    vp = db.query(Voiceprint).order_by(Voiceprint.id.desc()).first()
    if not vp or not Path(vp.audio_path).exists():
        return VoiceprintStatusOut(enrolled=False)
    return VoiceprintStatusOut(
        enrolled=True,
        user_label=vp.user_label,
        duration_sec=vp.duration_sec,
        updated_at=vp.updated_at,
    )


@app.post(
    "/api/voiceprint",
    response_model=VoiceprintStatusOut,
    dependencies=[Depends(verify_token)],
)
async def enroll_voiceprint(
    file: UploadFile = File(...),
    duration_sec: float = Form(default=15.0),
    user_label: str = Form(default="我"),
    db: Session = Depends(get_db),
):
    ext = Path(file.filename or "voiceprint.m4a").suffix or ".m4a"
    target = Path(settings.voiceprint_dir) / f"user_voiceprint{ext}"
    content = await file.read()
    target.write_bytes(content)

    # Keep only the latest voiceprint record
    db.query(Voiceprint).delete()
    vp = Voiceprint(
        user_label=user_label,
        audio_path=str(target),
        mime_type=file.content_type or "audio/m4a",
        duration_sec=duration_sec,
    )
    db.add(vp)
    db.commit()
    db.refresh(vp)

    return VoiceprintStatusOut(
        enrolled=True,
        user_label=vp.user_label,
        duration_sec=vp.duration_sec,
        updated_at=vp.updated_at,
    )


# --- Audio Chunk Ingestion (Burn-After-Reading) ---


@app.post(
    "/api/audio/chunk",
    response_model=Optional[SegmentOut],
    dependencies=[Depends(verify_token)],
)
async def upload_audio_chunk(
    file: UploadFile = File(...),
    started_at: Optional[str] = Form(default=None),
    ended_at: Optional[str] = Form(default=None),
    duration_sec: float = Form(default=120.0),
    db: Session = Depends(get_db),
):
    ext = Path(file.filename or "chunk.m4a").suffix or ".m4a"
    temp_path = Path(settings.temp_audio_dir) / f"{uuid.uuid4().hex}{ext}"
    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="Empty audio file")
    temp_path.write_bytes(content)

    now = datetime.now(timezone.utc)
    try:
        dt_start = datetime.fromisoformat(started_at) if started_at else now
        dt_end = datetime.fromisoformat(ended_at) if ended_at else now
    except ValueError:
        dt_start, dt_end = now, now

    try:
        segment = await process_audio_chunk(
            db=db,
            temp_audio_path=temp_path,
            mime_type=file.content_type or "audio/mp4",
            started_at=dt_start,
            ended_at=dt_end,
            duration_sec=duration_sec,
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"AI分析失败: {exc}") from exc
    return segment


@app.post(
    "/api/privacy/undo-recent",
    response_model=UndoResultOut,
    dependencies=[Depends(verify_token)],
)
def undo_recent(
    minutes: int = Query(default=5, ge=1, le=60),
    db: Session = Depends(get_db),
):
    del_seg, del_todo = undo_recent_minutes(db, minutes=minutes)
    return UndoResultOut(
        deleted_segments=del_seg,
        deleted_todos=del_todo,
        window_minutes=minutes,
    )


# --- Timeline & Todos ---


@app.get(
    "/api/segments",
    response_model=List[SegmentOut],
    dependencies=[Depends(verify_token)],
)
def list_segments(
    date_str: Optional[str] = Query(default=None),
    db: Session = Depends(get_db),
):
    target_date = date_str or _today_str()
    rows = (
        db.query(ConversationSegment)
        .filter(ConversationSegment.date_str == target_date)
        .order_by(ConversationSegment.started_at.desc())
        .all()
    )
    return [serialize_segment(db, r) for r in rows]


@app.delete(
    "/api/segments/{segment_id}",
    dependencies=[Depends(verify_token)],
)
def delete_segment(segment_id: int, db: Session = Depends(get_db)):
    seg = db.query(ConversationSegment).filter(ConversationSegment.id == segment_id).first()
    if not seg:
        raise HTTPException(status_code=404, detail="Segment not found")
    db.query(TodoItem).filter(TodoItem.segment_id == segment_id).delete()
    db.delete(seg)
    db.commit()
    return {"deleted": True, "id": segment_id}


@app.get(
    "/api/todos",
    response_model=List[TodoOut],
    dependencies=[Depends(verify_token)],
)
def list_todos(
    date_str: Optional[str] = Query(default=None),
    include_completed: bool = Query(default=True),
    db: Session = Depends(get_db),
):
    query = db.query(TodoItem)
    if date_str:
        query = query.filter(TodoItem.date_str == date_str)
    if not include_completed:
        query = query.filter(TodoItem.completed.is_(False))
    rows = query.order_by(TodoItem.completed.asc(), TodoItem.id.desc()).all()
    return [serialize_todo(r) for r in rows]


@app.patch(
    "/api/todos/{todo_id}",
    response_model=TodoOut,
    dependencies=[Depends(verify_token)],
)
def update_todo(
    todo_id: int,
    payload: TodoUpdateRequest,
    db: Session = Depends(get_db),
):
    item = db.query(TodoItem).filter(TodoItem.id == todo_id).first()
    if not item:
        raise HTTPException(status_code=404, detail="Todo not found")
    if payload.completed is not None:
        item.completed = payload.completed
    if payload.title is not None:
        item.title = payload.title
    if payload.priority is not None:
        item.priority = payload.priority
    db.commit()
    db.refresh(item)
    return serialize_todo(item)


# --- Daily Review & Communication Analytics ---


@app.get(
    "/api/reports/daily",
    response_model=Optional[DailyReportOut],
    dependencies=[Depends(verify_token)],
)
def get_daily_report(
    date_str: Optional[str] = Query(default=None),
    db: Session = Depends(get_db),
):
    target_date = date_str or _today_str()
    report = (
        db.query(DailyReport).filter(DailyReport.date_str == target_date).first()
    )
    if not report:
        return None
    segments = (
        db.query(ConversationSegment)
        .filter(ConversationSegment.date_str == target_date)
        .order_by(ConversationSegment.started_at.asc())
        .all()
    )
    return serialize_daily_report(report, segments)


@app.post(
    "/api/reports/daily/generate",
    response_model=DailyReportOut,
    dependencies=[Depends(verify_token)],
)
async def trigger_daily_report(
    date_str: Optional[str] = Query(default=None),
    db: Session = Depends(get_db),
):
    target_date = date_str or _today_str()
    report = await generate_or_refresh_daily_report(db, target_date)
    if not report:
        raise HTTPException(
            status_code=404,
            detail=f"No conversation segments found for {target_date}",
        )
    return report


# --- Translation (Voice & Text) ---


@app.get(
    "/api/translations",
    response_model=List[TranslationOut],
    dependencies=[Depends(verify_token)],
)
def list_translations(limit: int = Query(default=30, ge=1, le=100), db: Session = Depends(get_db)):
    rows = (
        db.query(TranslationRecord)
        .order_by(TranslationRecord.id.desc())
        .limit(limit)
        .all()
    )
    return [serialize_translation(r) for r in rows]


@app.post(
    "/api/translate/text",
    response_model=TranslationOut,
    dependencies=[Depends(verify_token)],
)
async def translate_text_endpoint(
    payload: TranslateTextRequest, db: Session = Depends(get_db)
):
    try:
        return await run_text_translation(db, payload.text, payload.target_lang)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"文本翻译失败: {exc}") from exc


@app.post(
    "/api/translate/audio",
    response_model=TranslationOut,
    dependencies=[Depends(verify_token)],
)
async def translate_audio_endpoint(
    file: UploadFile = File(...),
    target_lang: str = Form(default="auto"),
    db: Session = Depends(get_db),
):
    ext = Path(file.filename or "translate.m4a").suffix or ".m4a"
    temp_path = Path(settings.temp_audio_dir) / f"tr_{uuid.uuid4().hex}{ext}"
    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="Empty audio file")
    temp_path.write_bytes(content)

    try:
        return await run_audio_translation(
            db=db,
            temp_audio_path=temp_path,
            mime_type=file.content_type or "audio/mp4",
            target_lang=target_lang,
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"语音翻译失败: {exc}") from exc


@app.delete(
    "/api/translations/{record_id}",
    dependencies=[Depends(verify_token)],
)
def delete_translation(record_id: int, db: Session = Depends(get_db)):
    rec = db.query(TranslationRecord).filter(TranslationRecord.id == record_id).first()
    if not rec:
        raise HTTPException(status_code=404, detail="Translation not found")
    db.delete(rec)
    db.commit()
    return {"deleted": True, "id": record_id}


# --- Sleep Tracking & Nocturnal Sound Monitoring ---


@app.get(
    "/api/sleep/sessions",
    response_model=List[SleepSessionOut],
    dependencies=[Depends(verify_token)],
)
def list_sleep_sessions(
    limit: int = Query(default=14, ge=1, le=60), db: Session = Depends(get_db)
):
    rows = (
        db.query(SleepSession)
        .order_by(SleepSession.id.desc())
        .limit(limit)
        .all()
    )
    return [serialize_sleep_session(r) for r in rows]


@app.post(
    "/api/sleep/start",
    response_model=SleepSessionOut,
    dependencies=[Depends(verify_token)],
)
def start_sleep_endpoint(db: Session = Depends(get_db)):
    return start_sleep_session(db)


@app.post(
    "/api/sleep/{session_id}/event",
    response_model=SleepSessionOut,
    dependencies=[Depends(verify_token)],
)
async def add_sleep_event_endpoint(
    session_id: int,
    payload: SleepEventRequest,
    db: Session = Depends(get_db),
):
    try:
        return await record_sleep_sound_event(
            db=db,
            session_id=session_id,
            event_type=payload.event_type,
            peak_db=payload.peak_db,
            transcript=payload.transcript,
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.post(
    "/api/sleep/{session_id}/sound-clip",
    response_model=SleepSessionOut,
    dependencies=[Depends(verify_token)],
)
async def upload_sleep_sound_clip(
    session_id: int,
    file: UploadFile = File(...),
    event_type: str = Form(default="梦话"),
    peak_db: float = Form(default=-30.0),
    db: Session = Depends(get_db),
):
    ext = Path(file.filename or "sleep.m4a").suffix or ".m4a"
    temp_path = Path(settings.temp_audio_dir) / f"slp_{uuid.uuid4().hex}{ext}"
    content = await file.read()
    if content:
        temp_path.write_bytes(content)
    try:
        return await record_sleep_sound_event(
            db=db,
            session_id=session_id,
            event_type=event_type,
            peak_db=peak_db,
            temp_audio_path=temp_path if content else None,
            mime_type=file.content_type or "audio/mp4",
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.post(
    "/api/sleep/{session_id}/end",
    response_model=SleepSessionOut,
    dependencies=[Depends(verify_token)],
)
def end_sleep_endpoint(
    session_id: int,
    payload: SleepEndRequest,
    db: Session = Depends(get_db),
):
    try:
        return end_sleep_session(
            db=db,
            session_id=session_id,
            avg_ambient_db=payload.avg_ambient_db,
            snore_count=payload.snore_count,
            sleep_talk_count=payload.sleep_talk_count,
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.post(
    "/api/sleep/manual",
    response_model=SleepSessionOut,
    dependencies=[Depends(verify_token)],
)
def manual_sleep_endpoint(
    payload: SleepManualRequest,
    db: Session = Depends(get_db),
):
    return log_manual_sleep_session(
        db=db,
        duration_minutes=payload.duration_minutes,
        snore_count=payload.snore_count,
        sleep_talk_count=payload.sleep_talk_count,
        note=payload.note,
    )


# --- Personal Memory AI Chat (DeepSeek / Gemini grounded in recorded conversations) ---


@app.get(
    "/api/chat/messages",
    response_model=List[ChatMessageOut],
    dependencies=[Depends(verify_token)],
)
def list_chat_messages(
    limit: int = Query(default=50, ge=1, le=200), db: Session = Depends(get_db)
):
    rows = (
        db.query(ChatMessage)
        .order_by(ChatMessage.id.desc())
        .limit(limit)
        .all()
    )
    return [serialize_chat_message(r) for r in reversed(rows)]


@app.post(
    "/api/chat/send",
    response_model=ChatTurnOut,
    dependencies=[Depends(verify_token)],
)
async def send_chat_message_endpoint(
    payload: ChatSendRequest, db: Session = Depends(get_db)
):
    try:
        return await send_memory_chat_message(db, payload.message, days=payload.days)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"AI 对话失败: {exc}") from exc


@app.delete(
    "/api/chat/messages",
    dependencies=[Depends(verify_token)],
)
def clear_chat_messages(db: Session = Depends(get_db)):
    deleted = db.query(ChatMessage).delete()
    db.commit()
    return {"cleared": deleted}


# --- Smart Bookkeeping / Expenses ---


@app.get(
    "/api/expenses/summary",
    response_model=BookkeepingSummaryOut,
    dependencies=[Depends(verify_token)],
)
def bookkeeping_summary_endpoint(
    month_str: Optional[str] = Query(default=None),
    db: Session = Depends(get_db),
):
    return get_bookkeeping_summary(db, month_str=month_str)


@app.post(
    "/api/expenses/manual",
    response_model=ExpenseOut,
    dependencies=[Depends(verify_token)],
)
def create_expense_manual_endpoint(
    payload: ExpenseManualCreate, db: Session = Depends(get_db)
):
    return create_manual_expense(db, payload)


@app.post(
    "/api/expenses/quick-text",
    response_model=List[ExpenseOut],
    dependencies=[Depends(verify_token)],
)
async def quick_expense_text_endpoint(
    payload: ExpenseQuickTextRequest, db: Session = Depends(get_db)
):
    try:
        return await quick_expense_from_text(db, payload.text)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"解析账单失败: {exc}") from exc


@app.post(
    "/api/expenses/quick-audio",
    dependencies=[Depends(verify_token)],
)
async def quick_expense_audio_endpoint(
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
):
    ext = Path(file.filename or "expense.m4a").suffix or ".m4a"
    temp_path = Path(settings.temp_audio_dir) / f"exp_{uuid.uuid4().hex}{ext}"
    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="Empty audio file")
    temp_path.write_bytes(content)

    try:
        transcript, created = await quick_expense_from_audio(
            db, temp_path, file.content_type or "audio/mp4"
        )
        return {
            "transcript": transcript,
            "records": [r.model_dump(mode="json") for r in created],
        }
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"语音记账失败: {exc}") from exc


@app.delete(
    "/api/expenses/{expense_id}",
    dependencies=[Depends(verify_token)],
)
def delete_expense_endpoint(expense_id: int, db: Session = Depends(get_db)):
    row = db.query(ExpenseRecord).filter(ExpenseRecord.id == expense_id).first()
    if not row:
        raise HTTPException(status_code=404, detail="Expense not found")
    db.delete(row)
    db.commit()
    return {"deleted": True, "id": expense_id}


# --- People & Relationship Graph (Personal CRM) ---


@app.get(
    "/api/people",
    response_model=List[PersonProfileOut],
    dependencies=[Depends(verify_token)],
)
def list_people_endpoint(db: Session = Depends(get_db)):
    rows = (
        db.query(PersonProfile)
        .order_by(
            PersonProfile.interaction_count.desc(),
            PersonProfile.last_interaction_at.desc(),
        )
        .all()
    )
    return [serialize_person(db, r) for r in rows]


@app.post(
    "/api/people",
    response_model=PersonProfileOut,
    dependencies=[Depends(verify_token)],
)
def create_or_update_person_endpoint(
    payload: PersonCreateOrUpdateRequest, db: Session = Depends(get_db)
):
    return create_or_update_person(db, payload)


@app.post(
    "/api/people/merge",
    response_model=PersonProfileOut,
    dependencies=[Depends(verify_token)],
)
def merge_people_endpoint(
    payload: PersonMergeRequest, db: Session = Depends(get_db)
):
    try:
        return merge_people(db, payload.source_person_id, payload.target_person_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.delete(
    "/api/people/{person_id}",
    dependencies=[Depends(verify_token)],
)
def delete_person_endpoint(person_id: int, db: Session = Depends(get_db)):
    row = db.query(PersonProfile).filter(PersonProfile.id == person_id).first()
    if not row:
        raise HTTPException(status_code=404, detail="Person not found")
    db.delete(row)
    db.commit()
    return {"deleted": True, "id": person_id}


# --- WebSocket for Near-Real-Time Notifications ---


@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    await ws_manager.connect(ws)
    try:
        while True:
            # Keep connection alive; client may send ping frames/text
            await ws.receive_text()
    except WebSocketDisconnect:
        ws_manager.disconnect(ws)
