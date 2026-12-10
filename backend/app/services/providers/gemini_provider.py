import asyncio
import base64
import json
from pathlib import Path
from typing import List, Optional

from google import genai

from ...config import settings
from ...schemas import (
    DailyReviewAIResult,
    SegmentAnalysisResult,
    TranslationAIResult,
)
from .base import BaseAudioProvider


SEGMENT_SYSTEM_PROMPT = """你是一位隐私优先的个人全天候对话分析 Agent（EchoDaily）。
请直接听取录音音频，完成以下分析并严格按 JSON Schema 输出：
1. 判断是否包含有意义的人声对话（如果是纯环境噪音、咳嗽、风声或无意义碎片，将 has_meaningful_speech 设为 false）。
2. 结合可能提供的【用户本人参考声纹】音频，精准区分说话人：与参考声纹一致的标为 "我"，其他人标为 "对方1"、"对方2" 等。如果未提供参考声纹，请根据对话视角和语气合理区分 "我" 与 "对方"。
3. 直接根据说话的语气、语速、停顿和用词，判断用户本人（"我"）的情绪标签（mood_label）与情绪分值（mood_score，-1.0 到 1.0）。
4. 估算用户本人的发言占比（my_speaking_ratio，0.0 到 1.0）。
5. 提炼 1~3 句简明纪要（summary）、1~3 个核心话题（topics）、一句针对 "我" 的即时沟通观察（communication_note），以及所有明确或隐含的待办/承诺事项（todos）。
全部使用简洁自然的简体中文输出。"""


DAILY_REVIEW_PROMPT = """你是一位资深的个人效率与沟通教练 Agent（EchoDaily）。
请基于用户今天全天的对话片段纪要、情绪分值与发言占比数据，生成一份有洞察力的每日复盘报告：
1. executive_summary：3~5 句话总结今天的主线进展、关键互动与整体状态。
2. key_decisions：列出今天达成的重要决策或共识。
3. top_topics：归纳今天最耗精力的 3~5 个核心话题。
4. communication_strengths：结合发言占比与情绪表现，指出今天沟通中做得好的 2~3 点。
5. improvement_suggestions：给出明天可落地的 2~3 条沟通或精力管理建议。
全部使用简体中文，客观、具体、不空泛。"""


class GeminiAudioProvider(BaseAudioProvider):
    name = "gemini"

    def __init__(self) -> None:
        if not settings.gemini_api_key:
            raise ValueError("GEMINI_API_KEY is not configured in .env")
        self.client = genai.Client(api_key=settings.gemini_api_key)
        self.model = settings.gemini_model

    def _run_segment_sync(
        self,
        audio_path: Path,
        mime_type: str,
        voiceprint_path: Optional[Path],
        voiceprint_mime_type: Optional[str],
    ) -> SegmentAnalysisResult:
        inputs: list = []

        if voiceprint_path and voiceprint_path.exists():
            vp_b64 = base64.b64encode(voiceprint_path.read_bytes()).decode("ascii")
            inputs.append(
                {
                    "type": "text",
                    "text": "以下是【用户本人（'我'）的参考声纹样本】，请记住这个声音特征，用于在下一段对话录音中识别出哪些话是'我'说的：",
                }
            )
            inputs.append(
                {
                    "type": "audio",
                    "data": vp_b64,
                    "mime_type": voiceprint_mime_type or "audio/m4a",
                }
            )

        audio_b64 = base64.b64encode(audio_path.read_bytes()).decode("ascii")
        inputs.append(
            {
                "type": "text",
                "text": "以下是需要分析的【对话录音片段】，请完成转写、说话人区分、情绪语气分析和待办提取：",
            }
        )
        inputs.append(
            {
                "type": "audio",
                "data": audio_b64,
                "mime_type": mime_type or "audio/m4a",
            }
        )

        # store=False ensures Gemini does not retain the audio interaction on server
        interaction = self.client.interactions.create(
            model=self.model,
            system_instruction=SEGMENT_SYSTEM_PROMPT,
            input=inputs,
            store=False,
            response_format={
                "type": "text",
                "mime_type": "application/json",
                "schema": SegmentAnalysisResult.model_json_schema(),
            },
        )
        if not interaction.output_text:
            raise RuntimeError("Gemini returned empty output_text for audio segment")
        return SegmentAnalysisResult.model_validate_json(interaction.output_text)

    async def analyze_audio_segment(
        self,
        audio_path: Path,
        mime_type: str,
        voiceprint_path: Optional[Path] = None,
        voiceprint_mime_type: Optional[str] = None,
    ) -> SegmentAnalysisResult:
        return await asyncio.to_thread(
            self._run_segment_sync,
            audio_path,
            mime_type,
            voiceprint_path,
            voiceprint_mime_type,
        )

    def _run_daily_sync(
        self,
        date_str: str,
        segment_summaries: List[dict],
    ) -> DailyReviewAIResult:
        payload = json.dumps(segment_summaries, ensure_ascii=False, indent=2)
        interaction = self.client.interactions.create(
            model=self.model,
            system_instruction=DAILY_REVIEW_PROMPT,
            input=f"日期：{date_str}\n\n今日全部对话片段数据如下：\n{payload}",
            store=False,
            response_format={
                "type": "text",
                "mime_type": "application/json",
                "schema": DailyReviewAIResult.model_json_schema(),
            },
        )
        if not interaction.output_text:
            raise RuntimeError("Gemini returned empty output_text for daily review")
        return DailyReviewAIResult.model_validate_json(interaction.output_text)

    async def generate_daily_review(
        self,
        date_str: str,
        segment_summaries: List[dict],
    ) -> DailyReviewAIResult:
        return await asyncio.to_thread(self._run_daily_sync, date_str, segment_summaries)

    def _lang_instruction(self, target_lang: str) -> str:
        mapping = {
            "auto": "如果源语言是中文则翻译成自然地道的英文；如果是英文或其他外语则翻译成自然流畅的简体中文。",
            "zh": "翻译成自然流畅的简体中文。",
            "en": "翻译成自然地道的英文。",
            "ja": "翻译成自然地道的日语。",
            "ko": "翻译成自然地道的韩语。",
        }
        return mapping.get(target_lang, mapping["auto"])

    def _run_translate_text_sync(
        self, text: str, target_lang: str
    ) -> TranslationAIResult:
        prompt = (
            "你是专业同声传译助手。请将用户输入精准翻译，"
            f"{self._lang_instruction(target_lang)}"
            "严格按 JSON Schema 返回原文、译文、源/目标语言名称和一句简短的语气/用法说明。"
        )
        interaction = self.client.interactions.create(
            model=self.model,
            system_instruction=prompt,
            input=text,
            store=False,
            response_format={
                "type": "text",
                "mime_type": "application/json",
                "schema": TranslationAIResult.model_json_schema(),
            },
        )
        if not interaction.output_text:
            raise RuntimeError("Gemini returned empty translation")
        return TranslationAIResult.model_validate_json(interaction.output_text)

    async def translate_text(
        self, text: str, target_lang: str = "auto"
    ) -> TranslationAIResult:
        return await asyncio.to_thread(self._run_translate_text_sync, text, target_lang)

    def _run_translate_audio_sync(
        self, audio_path: Path, mime_type: str, target_lang: str
    ) -> TranslationAIResult:
        audio_b64 = base64.b64encode(audio_path.read_bytes()).decode("ascii")
        prompt = (
            "你是专业语音同声传译助手。请直接听取音频，先准确转写为 source_text，"
            f"再完成翻译：{self._lang_instruction(target_lang)}"
            "严格按 JSON Schema 返回。"
        )
        interaction = self.client.interactions.create(
            model=self.model,
            system_instruction=prompt,
            input=[
                {"type": "text", "text": "请听取下面这段语音并完成转写与翻译："},
                {
                    "type": "audio",
                    "data": audio_b64,
                    "mime_type": mime_type or "audio/mp4",
                },
            ],
            store=False,
            response_format={
                "type": "text",
                "mime_type": "application/json",
                "schema": TranslationAIResult.model_json_schema(),
            },
        )
        if not interaction.output_text:
            raise RuntimeError("Gemini returned empty audio translation")
        return TranslationAIResult.model_validate_json(interaction.output_text)

    async def translate_audio(
        self,
        audio_path: Path,
        mime_type: str,
        target_lang: str = "auto",
    ) -> TranslationAIResult:
        return await asyncio.to_thread(
            self._run_translate_audio_sync, audio_path, mime_type, target_lang
        )

    def _run_chat_sync(
        self, system_prompt: str, history: List[dict], user_message: str
    ) -> str:
        transcript = "\n".join(
            f"{'用户' if m['role'] == 'user' else '助手'}：{m['content']}"
            for m in history[-10:]
        )
        prompt = (
            f"历史对话：\n{transcript}\n\n用户最新提问：{user_message}"
            if transcript
            else user_message
        )
        interaction = self.client.interactions.create(
            model=self.model,
            system_instruction=system_prompt,
            input=prompt,
            store=False,
        )
        return (interaction.output_text or "").strip()

    async def chat_with_memory(
        self,
        system_prompt: str,
        history: List[dict],
        user_message: str,
    ) -> str:
        return await asyncio.to_thread(
            self._run_chat_sync, system_prompt, history, user_message
        )
