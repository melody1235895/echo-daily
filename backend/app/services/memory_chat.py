import json
from datetime import datetime, timedelta, timezone

from sqlalchemy.orm import Session

from ..database import (
    ChatMessage,
    ConversationSegment,
    DailyReport,
    ExpenseRecord,
    PersonProfile,
    SleepSession,
    TodoItem,
)
from ..schemas import ChatMessageOut, ChatTurnOut
from .analyzer import _ensure_utc
from .providers import get_provider


def serialize_chat_message(msg: ChatMessage) -> ChatMessageOut:
    return ChatMessageOut(
        id=msg.id,
        role="user" if msg.role == "user" else "assistant",
        content=msg.content,
        cited_count=msg.cited_count,
        created_at=_ensure_utc(msg.created_at),
    )


def _build_memory_context(db: Session, days: int = 7) -> tuple[str, int]:
    cutoff = datetime.now(timezone.utc) - timedelta(days=days)
    segments = (
        db.query(ConversationSegment)
        .filter(ConversationSegment.started_at >= cutoff)
        .order_by(ConversationSegment.started_at.desc())
        .limit(25)
        .all()
    )
    todos = (
        db.query(TodoItem)
        .order_by(TodoItem.completed.asc(), TodoItem.id.desc())
        .limit(20)
        .all()
    )
    latest_report = (
        db.query(DailyReport).order_by(DailyReport.date_str.desc()).first()
    )
    latest_sleep = (
        db.query(SleepSession)
        .filter(SleepSession.status == "completed")
        .order_by(SleepSession.id.desc())
        .first()
    )
    month_str = datetime.now().astimezone().strftime("%Y-%m")
    recent_expenses = (
        db.query(ExpenseRecord)
        .filter(ExpenseRecord.month_str == month_str)
        .order_by(ExpenseRecord.id.desc())
        .limit(25)
        .all()
    )
    people = (
        db.query(PersonProfile)
        .order_by(PersonProfile.interaction_count.desc(), PersonProfile.last_interaction_at.desc())
        .limit(15)
        .all()
    )

    lines: list[str] = [
        f"当前本地时间：{datetime.now().astimezone().strftime('%Y-%m-%d %H:%M')}",
    ]

    if segments:
        lines.append(f"\n【用户最近 {days} 天的真实录音对话记忆（共 {len(segments)} 段，按最新倒序）】")
        for seg in segments:
            local_t = _ensure_utc(seg.started_at).astimezone().strftime("%m-%d %H:%M")
            topics = ", ".join(json.loads(seg.topics_json or "[]"))
            lines.append(
                f"- [{local_t}] 情绪:{seg.mood_label}({seg.mood_score:+.2f}) | "
                f"我发言占比:{int(seg.my_speaking_ratio * 100)}% | 话题:{topics}\n"
                f"  纪要：{seg.summary}"
            )
            utterances = json.loads(seg.utterances_json or "[]")
            if utterances:
                snippet = " / ".join(
                    f"{u.get('speaker', '')}: {u.get('text', '')}"
                    for u in utterances[:6]
                )
                lines.append(f"  原话片段：{snippet[:420]}")
    else:
        lines.append("\n【用户近期尚无对话录音记录】")

    if todos:
        lines.append("\n【提取的待办与承诺事项】")
        for t in todos:
            state = "已完成" if t.completed else "待完成"
            due = f"（截止：{t.due_hint}）" if t.due_hint else ""
            lines.append(f"- [{state}][{t.priority}][责任人:{t.owner}] {t.title}{due}")

    if latest_report:
        lines.append(
            f"\n【最近一次每日复盘 ({latest_report.date_str})】\n{latest_report.executive_summary}"
        )

    if latest_sleep:
        lines.append(
            f"\n【最近一次睡眠记录 ({latest_sleep.date_str})】\n"
            f"时长 {round(latest_sleep.duration_minutes / 60, 1)} 小时，评分 {latest_sleep.sleep_score} 分，"
            f"鼾声 {latest_sleep.snore_count} 次，梦话 {latest_sleep.sleep_talk_count} 次。{latest_sleep.ai_summary}"
        )

    if recent_expenses:
        total_out = sum(e.amount for e in recent_expenses if e.record_type == "expense")
        lines.append(f"\n【本月消费账单 ({month_str}，共 {len(recent_expenses)} 笔，累计支出 ¥{total_out:.2f})】")
        for e in recent_expenses[:15]:
            sign = "+" if e.record_type == "income" else "-"
            mood_tag = f" [当时情绪:{e.mood_context}]" if e.mood_context else ""
            lines.append(f"- [{e.date_str}] {e.category} · {e.item} {sign}¥{e.amount:.2f}{mood_tag}")

    if people:
        lines.append("\n【人物关系图谱档案】")
        for p in people:
            facts = "、".join(json.loads(p.facts_json or "[]")[:4])
            commits = "；".join(json.loads(p.commitments_json or "[]")[:3])
            lines.append(
                f"- {p.name}（{p.relation_role}，互动 {p.interaction_count} 次，平均氛围 {p.avg_mood_score:+.2f}）"
                + (f" | 画像：{facts}" if facts else "")
                + (f" | 承诺：{commits}" if commits else "")
                + (f" | 最近互动：{p.last_summary}" if p.last_summary else "")
            )

    return "\n".join(lines), len(segments)


async def send_memory_chat_message(
    db: Session, user_text: str, days: int = 7
) -> ChatTurnOut:
    # Load recent chat history before saving current user turn
    prev_msgs = (
        db.query(ChatMessage)
        .order_by(ChatMessage.id.desc())
        .limit(10)
        .all()
    )
    history = [
        {"role": m.role, "content": m.content} for m in reversed(prev_msgs)
    ]

    memory_context, cited_count = _build_memory_context(db, days=days)
    system_prompt = (
        "你是 EchoDaily 用户的私人 AI 记忆伙伴（由 DeepSeek 驱动）。"
        "你可以直接看到用户全天候录音整理出的真实对话记忆、待办承诺、每日复盘和睡眠记录。\n"
        "回答原则：\n"
        "1. 优先依据下方真实对话记忆作答，引用具体时间、原话或待办事项，绝不胡编用户没说过的话。\n"
        "2. 如果记忆里没有提到某件事，直接坦诚说明没录到，再给出通用建议。\n"
        "3. 语气自然、真诚、条理清晰，像懂他的私人参谋和朋友一样对话。\n\n"
        f"{memory_context}"
    )

    user_row = ChatMessage(role="user", content=user_text, cited_count=0)
    db.add(user_row)
    db.flush()

    provider = get_provider()
    reply_text = await provider.chat_with_memory(
        system_prompt=system_prompt,
        history=history,
        user_message=user_text,
    )

    assistant_row = ChatMessage(
        role="assistant",
        content=reply_text or "我暂时没有生成回复，请再试一次。",
        cited_count=cited_count,
    )
    db.add(assistant_row)
    db.commit()
    db.refresh(user_row)
    db.refresh(assistant_row)

    return ChatTurnOut(
        user_message=serialize_chat_message(user_row),
        assistant_message=serialize_chat_message(assistant_row),
    )
