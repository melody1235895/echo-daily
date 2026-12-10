import asyncio
import json
import logging
from pathlib import Path
from typing import Any, List, Optional

import httpx

from ...config import settings
from ...schemas import (
    DailyReviewAIResult,
    ExtractedExpense,
    SegmentAnalysisResult,
    TranslationAIResult,
)
from .base import BaseAudioProvider

logger = logging.getLogger("echodaily.domestic")

EXT_MIME_MAP = {
    ".m4a": "audio/mp4",
    ".mp4": "audio/mp4",
    ".wav": "audio/wav",
    ".mp3": "audio/mpeg",
    ".aac": "audio/aac",
    ".ogg": "audio/ogg",
    ".webm": "audio/webm",
}


def _canonical_mime(audio_path: Path, raw_mime: str) -> str:
    ext = audio_path.suffix.lower()
    if ext in EXT_MIME_MAP:
        return EXT_MIME_MAP[ext]
    if raw_mime and raw_mime.startswith("audio/"):
        return raw_mime
    return "audio/mp4"


def _clamp_float(val: Any, lo: float, hi: float, default: float) -> float:
    try:
        num = float(val)
        return max(lo, min(hi, num))
    except (TypeError, ValueError):
        return default


def _normalize_priority(val: Any) -> str:
    s = str(val or "").strip().lower()
    if s in ("high", "高", "高优", "紧急", "urgent", "p0", "p1"):
        return "high"
    if s in ("low", "低", "低优", "p3"):
        return "low"
    return "medium"


VALID_EXPENSE_CATEGORIES = {
    "餐饮",
    "交通",
    "购物",
    "日用",
    "娱乐",
    "人情",
    "医疗",
    "办公",
    "其他",
}
VALID_ROLES = {"客户", "同事", "领导", "合作伙伴", "朋友", "家人"}
IGNORED_PERSON_NAMES = {"我", "本人", "自己", "对方", "对方1", "对方2", "路人", "未知", "某人", ""}


def _sanitize_expenses(raw_expenses: Any) -> list[dict]:
    clean = []
    if not isinstance(raw_expenses, list):
        return clean
    for e in raw_expenses:
        if not isinstance(e, dict) or not e.get("item"):
            continue
        try:
            amt = round(float(e.get("amount")), 2)
        except (TypeError, ValueError):
            continue
        if amt <= 0 or amt > 1_000_000:
            continue
        cat = str(e.get("category") or "其他").strip()
        if cat not in VALID_EXPENSE_CATEGORIES:
            cat = "其他"
        rec_type = "income" if str(e.get("record_type") or "").lower() in ("income", "收入") else "expense"
        clean.append(
            {
                "item": str(e.get("item"))[:120],
                "amount": amt,
                "category": cat,
                "merchant": str(e.get("merchant") or "")[:60],
                "record_type": rec_type,
                "note": str(e.get("note") or "")[:200],
            }
        )
    return clean


def _sanitize_people(raw_people: Any) -> list[dict]:
    clean = []
    if not isinstance(raw_people, list):
        return clean
    for p in raw_people:
        if not isinstance(p, dict):
            continue
        name = str(p.get("name") or "").strip()[:60]
        if not name or name in IGNORED_PERSON_NAMES:
            continue
        role = str(p.get("relation_role") or "朋友").strip()
        if role not in VALID_ROLES:
            role = "朋友"
        facts = p.get("facts")
        clean_facts = [str(x).strip()[:80] for x in facts if x][:5] if isinstance(facts, list) else []
        commits = p.get("commitments")
        clean_commits = [str(x).strip()[:120] for x in commits if x][:5] if isinstance(commits, list) else []
        clean.append(
            {
                "name": name,
                "relation_role": role,
                "facts": clean_facts,
                "commitments": clean_commits,
                "interaction_summary": str(p.get("interaction_summary") or "")[:250],
                "interaction_mood": _clamp_float(p.get("interaction_mood"), -1.0, 1.0, 0.0),
            }
        )
    return clean


def _sanitize_segment_dict(data: dict) -> dict:
    raw_utterances = data.get("utterances") or []
    clean_utterances = []
    if isinstance(raw_utterances, list):
        for u in raw_utterances:
            if isinstance(u, dict) and u.get("text"):
                clean_utterances.append(
                    {
                        "speaker": str(u.get("speaker") or "我"),
                        "text": str(u.get("text") or ""),
                        "emotion": str(u.get("emotion") or "平和"),
                    }
                )

    raw_todos = data.get("todos") or []
    clean_todos = []
    if isinstance(raw_todos, list):
        for t in raw_todos:
            if isinstance(t, dict) and t.get("title"):
                clean_todos.append(
                    {
                        "title": str(t.get("title"))[:250],
                        "owner": str(t.get("owner") or "我")[:32],
                        "due_hint": str(t.get("due_hint") or "")[:64],
                        "priority": _normalize_priority(t.get("priority")),
                    }
                )

    raw_topics = data.get("topics") or []
    clean_topics = (
        [str(x) for x in raw_topics if x] if isinstance(raw_topics, list) else []
    )

    return {
        "has_meaningful_speech": bool(data.get("has_meaningful_speech", True)),
        "summary": str(data.get("summary") or "已完成对话记录"),
        "utterances": clean_utterances,
        "mood_label": str(data.get("mood_label") or "平和")[:32],
        "mood_score": _clamp_float(data.get("mood_score"), -1.0, 1.0, 0.0),
        "my_speaking_ratio": _clamp_float(
            data.get("my_speaking_ratio"), 0.0, 1.0, 0.5
        ),
        "topics": clean_topics[:5],
        "communication_note": str(data.get("communication_note") or ""),
        "todos": clean_todos,
        "expenses": _sanitize_expenses(data.get("expenses")),
        "people_mentions": _sanitize_people(data.get("people_mentions")),
    }


def _sanitize_daily_dict(data: dict) -> dict:
    def _str_list(key: str) -> list[str]:
        v = data.get(key)
        if not isinstance(v, list):
            return []
        return [str(x) for x in v if x]

    return {
        "executive_summary": str(data.get("executive_summary") or "今日对话已汇总。"),
        "key_decisions": _str_list("key_decisions"),
        "top_topics": _str_list("top_topics"),
        "communication_strengths": _str_list("communication_strengths"),
        "improvement_suggestions": _str_list("improvement_suggestions"),
    }


class DomesticAudioProvider(BaseAudioProvider):
    """
    国内直连栈：
    1) ASR：调用 OpenAI Whisper 兼容接口（如 SiliconFlow SenseVoiceSmall / 阿里云百炼 / 自建 Faster-Whisper）
    2) LLM：调用 OpenAI Chat Completions 兼容接口（如 DeepSeek / 通义千问 Qwen / 豆包）输出严格 JSON
    """

    name = "domestic"

    def __init__(self) -> None:
        if not settings.domestic_asr_api_key:
            raise ValueError("DOMESTIC_ASR_API_KEY is not configured in .env")
        if not settings.domestic_llm_api_key:
            raise ValueError("DOMESTIC_LLM_API_KEY is not configured in .env")

    async def _transcribe(self, audio_path: Path, mime_type: str) -> str:
        url = f"{settings.domestic_asr_base_url.rstrip('/')}/audio/transcriptions"
        headers = {"Authorization": f"Bearer {settings.domestic_asr_api_key}"}
        canonical = _canonical_mime(audio_path, mime_type)

        last_err: Optional[Exception] = None
        for attempt in range(1, 4):
            try:
                async with httpx.AsyncClient(timeout=90.0) as client:
                    audio_bytes = audio_path.read_bytes()
                    files = {"file": (audio_path.name, audio_bytes, canonical)}
                    data = {"model": settings.domestic_asr_model}
                    resp = await client.post(
                        url, headers=headers, files=files, data=data
                    )
                    if resp.status_code >= 500 or resp.status_code == 429:
                        raise httpx.HTTPStatusError(
                            f"ASR HTTP {resp.status_code}: {resp.text[:200]}",
                            request=resp.request,
                            response=resp,
                        )
                    resp.raise_for_status()
                    body = resp.json()
                    return (body.get("text") or "").strip()
            except Exception as exc:
                last_err = exc
                logger.warning(
                    "ASR attempt %s/3 failed (%s): %s", attempt, canonical, exc
                )
                if attempt < 3:
                    await asyncio.sleep(1.2 * attempt)
        raise RuntimeError(f"语音转写服务失败: {last_err}")

    async def _chat_json(self, system_prompt: str, user_prompt: str) -> str:
        url = f"{settings.domestic_llm_base_url.rstrip('/')}/chat/completions"
        headers = {
            "Authorization": f"Bearer {settings.domestic_llm_api_key}",
            "Content-Type": "application/json",
        }
        payload = {
            "model": settings.domestic_llm_model,
            "temperature": 0.2,
            "response_format": {"type": "json_object"},
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
        }
        last_err: Optional[Exception] = None
        for attempt in range(1, 4):
            try:
                async with httpx.AsyncClient(timeout=90.0) as client:
                    resp = await client.post(url, headers=headers, json=payload)
                    if resp.status_code >= 500 or resp.status_code == 429:
                        raise httpx.HTTPStatusError(
                            f"LLM HTTP {resp.status_code}: {resp.text[:200]}",
                            request=resp.request,
                            response=resp,
                        )
                    resp.raise_for_status()
                    data = resp.json()
                    return data["choices"][0]["message"]["content"]
            except Exception as exc:
                last_err = exc
                logger.warning("LLM attempt %s/3 failed: %s", attempt, exc)
                if attempt < 3:
                    await asyncio.sleep(1.2 * attempt)
        raise RuntimeError(f"大模型分析服务失败: {last_err}")

    async def analyze_audio_segment(
        self,
        audio_path: Path,
        mime_type: str,
        voiceprint_path: Optional[Path] = None,
        voiceprint_mime_type: Optional[str] = None,
    ) -> SegmentAnalysisResult:
        transcript = await self._transcribe(audio_path, mime_type)
        if not transcript or len(transcript) < 2:
            return SegmentAnalysisResult(
                has_meaningful_speech=False,
                summary="未检测到有效人声对话",
                utterances=[],
                mood_label="平和",
                mood_score=0.0,
                my_speaking_ratio=0.0,
                topics=[],
                communication_note="",
                todos=[],
            )

        system_prompt = (
            "你是 EchoDaily 个人全天候对话分析 Agent。"
            "请根据语音转写文本分析说话人（尽量区分'我'和'对方1'）、情绪、发言占比、纪要、待办事项、"
            "用户本人真实发生的消费记账以及对话中提到的具名人物档案，"
            "严格返回一个 JSON 对象，包含字段："
            "has_meaningful_speech(bool), summary(string), "
            "utterances([{speaker, text, emotion}]), mood_label(string), "
            "mood_score(-1.0到1.0浮点数), my_speaking_ratio(0.0到1.0浮点数), "
            "topics(string数组), communication_note(string), "
            "todos([{title, owner, due_hint, priority: high|medium|low}]), "
            "expenses([{item, amount, category(餐饮|交通|购物|日用|娱乐|人情|医疗|办公|其他), merchant, record_type(expense|income), note}])"
            "（注意：仅当用户本人明确发生真实个人消费/收支时提取，严禁把工作报价或别人花钱计入！没有就返回空数组[]）, "
            "people_mentions([{name(具体姓名或称呼，绝不填'我'/'对方'), relation_role(客户|同事|领导|合作伙伴|朋友|家人), facts(偏好/雷区短语数组), commitments(承诺数组), interaction_summary, interaction_mood(-1到1)}])。"
        )
        raw_json = await self._chat_json(
            system_prompt,
            f"以下是刚录制的对话转写文本：\n{transcript}",
        )
        parsed = json.loads(raw_json)
        return SegmentAnalysisResult.model_validate(_sanitize_segment_dict(parsed))

    async def generate_daily_review(
        self,
        date_str: str,
        segment_summaries: List[dict],
    ) -> DailyReviewAIResult:
        system_prompt = (
            "你是 EchoDaily 个人效率与沟通教练 Agent。"
            "请根据今日全部对话片段数据，生成每日复盘和沟通分析报告，"
            "严格返回一个 JSON 对象，包含字段："
            "executive_summary(string), key_decisions(string数组), "
            "top_topics(string数组), communication_strengths(string数组), "
            "improvement_suggestions(string数组)。"
        )
        raw_json = await self._chat_json(
            system_prompt,
            f"日期：{date_str}\n数据：\n{json.dumps(segment_summaries, ensure_ascii=False)}",
        )
        parsed = json.loads(raw_json)
        return DailyReviewAIResult.model_validate(_sanitize_daily_dict(parsed))

    def _lang_rule(self, target_lang: str) -> str:
        rules = {
            "auto": "如果输入主要是中文，则翻译为自然地道的英文；如果是英文或其他外语，则翻译为自然流畅的简体中文。",
            "zh": "翻译为自然流畅的简体中文。",
            "en": "翻译为自然地道的英文。",
            "ja": "翻译为自然地道的日语。",
            "ko": "翻译为自然地道的韩语。",
        }
        return rules.get(target_lang, rules["auto"])

    async def translate_text(
        self, text: str, target_lang: str = "auto"
    ) -> TranslationAIResult:
        system_prompt = (
            "你是 EchoDaily 随身同声传译专家。"
            f"{self._lang_rule(target_lang)}"
            "严格返回一个 JSON 对象，包含字段："
            "detected_source_lang(源语言中文名), target_lang(目标语言中文名), "
            "source_text(原文), translated_text(地道译文), notes(一句简短用法或语气提示，无则留空)。"
        )
        raw_json = await self._chat_json(system_prompt, text)
        parsed = json.loads(raw_json)
        return TranslationAIResult(
            detected_source_lang=str(parsed.get("detected_source_lang") or "自动检测"),
            target_lang=str(parsed.get("target_lang") or target_lang),
            source_text=str(parsed.get("source_text") or text),
            translated_text=str(parsed.get("translated_text") or ""),
            notes=str(parsed.get("notes") or ""),
        )

    async def translate_audio(
        self,
        audio_path: Path,
        mime_type: str,
        target_lang: str = "auto",
    ) -> TranslationAIResult:
        transcript = await self._transcribe(audio_path, mime_type)
        if not transcript:
            return TranslationAIResult(
                detected_source_lang="未知",
                target_lang=target_lang,
                source_text="",
                translated_text="未识别到清晰语音，请靠近麦克风重试。",
                notes="",
            )
        return await self.translate_text(transcript, target_lang=target_lang)

    async def transcribe_short_clip(
        self,
        audio_path: Path,
        mime_type: str,
    ) -> str:
        return await self._transcribe(audio_path, mime_type)

    async def chat_with_memory(
        self,
        system_prompt: str,
        history: List[dict],
        user_message: str,
    ) -> str:
        url = f"{settings.domestic_llm_base_url.rstrip('/')}/chat/completions"
        headers = {
            "Authorization": f"Bearer {settings.domestic_llm_api_key}",
            "Content-Type": "application/json",
        }
        messages = [{"role": "system", "content": system_prompt}]
        for m in history[-10:]:
            messages.append({"role": m["role"], "content": m["content"]})
        messages.append({"role": "user", "content": user_message})

        payload = {
            "model": settings.domestic_llm_model,
            "temperature": 0.4,
            "messages": messages,
        }
        last_err: Optional[Exception] = None
        for attempt in range(1, 4):
            try:
                async with httpx.AsyncClient(timeout=90.0) as client:
                    resp = await client.post(url, headers=headers, json=payload)
                    if resp.status_code >= 500 or resp.status_code == 429:
                        raise httpx.HTTPStatusError(
                            f"Chat HTTP {resp.status_code}: {resp.text[:200]}",
                            request=resp.request,
                            response=resp,
                        )
                    resp.raise_for_status()
                    data = resp.json()
                    return (data["choices"][0]["message"]["content"] or "").strip()
            except Exception as exc:
                last_err = exc
                logger.warning("Chat attempt %s/3 failed: %s", attempt, exc)
                if attempt < 3:
                    await asyncio.sleep(1.2 * attempt)
        raise RuntimeError(f"AI 对话服务失败: {last_err}")

    async def parse_quick_expense(self, text: str) -> List[ExtractedExpense]:
        system_prompt = (
            "你是精准的语音记账助手。请把用户的一句话解析为 1 条或多条消费/收入记录。"
            "严格返回 JSON 对象：{\"expenses\": [{item, amount(正数), "
            "category(餐饮|交通|购物|日用|娱乐|人情|医疗|办公|其他), "
            "merchant, record_type(expense|income), note}]}。"
            "如果用户没有提到明确金额，返回 {\"expenses\": []}。"
        )
        raw_json = await self._chat_json(system_prompt, text)
        parsed = json.loads(raw_json)
        clean = _sanitize_expenses(parsed.get("expenses"))
        return [ExtractedExpense(**e) for e in clean]
