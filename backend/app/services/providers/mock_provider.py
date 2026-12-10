from pathlib import Path
from typing import List, Optional

from ...schemas import (
    DailyReviewAIResult,
    ExtractedExpense,
    ExtractedPersonMention,
    ExtractedTodo,
    SegmentAnalysisResult,
    TranslationAIResult,
    Utterance,
)
from .base import BaseAudioProvider


class MockAudioProvider(BaseAudioProvider):
    """零 API Key 离线模拟 Provider，用于首次本地联调与真机 UI 测试。"""

    name = "mock"

    async def analyze_audio_segment(
        self,
        audio_path: Path,
        mime_type: str,
        voiceprint_path: Optional[Path] = None,
        voiceprint_mime_type: Optional[str] = None,
    ) -> SegmentAnalysisResult:
        size_kb = round(audio_path.stat().st_size / 1024, 1) if audio_path.exists() else 0
        vp_note = "（已加载本人声纹参考）" if voiceprint_path and voiceprint_path.exists() else "（未录入声纹）"

        return SegmentAnalysisResult(
            has_meaningful_speech=True,
            summary=f"[Mock 模式] 收到 {size_kb} KB 音频片段{vp_note}：讨论了本周项目排期，确认明天下午前发出新版原型并同步客户。",
            utterances=[
                Utterance(
                    speaker="我",
                    text="这个方案的核心逻辑已经跑通了，我明天下午三点前把可演示版本发出来。",
                    emotion="专注",
                ),
                Utterance(
                    speaker="对方1",
                    text="太好了，那我同步去和客户约周四上午的复盘会，你记得把报价表也带上。",
                    emotion="积极",
                ),
            ],
            mood_label="专注积极",
            mood_score=0.65,
            my_speaking_ratio=0.54,
            topics=["项目排期", "客户演示", "报价准备"],
            communication_note="表达清晰有节奏，主动给出了明确交付时间点；建议会后立刻把报价表确认列入高优待办。",
            todos=[
                ExtractedTodo(
                    title="发送新版可演示原型给团队",
                    owner="我",
                    due_hint="明天下午 15:00 前",
                    priority="high",
                ),
                ExtractedTodo(
                    title="准备周四客户复盘会用的报价表",
                    owner="我",
                    due_hint="周四上午前",
                    priority="medium",
                ),
            ],
            expenses=[
                ExtractedExpense(
                    item="瑞幸生椰拿铁",
                    amount=18.0,
                    category="餐饮",
                    merchant="瑞幸咖啡",
                    record_type="expense",
                    note="下午提神",
                )
            ],
            people_mentions=[
                ExtractedPersonMention(
                    name="王总",
                    relation_role="客户",
                    facts=["看重项目交付节点", "偏好简洁报价单"],
                    commitments=["周四上午和王总做方案复盘"],
                    interaction_summary="敲定了周四上午的客户方案复盘会",
                    interaction_mood=0.6,
                )
            ],
        )

    async def generate_daily_review(
        self,
        date_str: str,
        segment_summaries: List[dict],
    ) -> DailyReviewAIResult:
        count = len(segment_summaries)
        return DailyReviewAIResult(
            executive_summary=f"[Mock 每日复盘 {date_str}] 今天共记录并分析了 {count} 段有效对话，整体沟通状态积极高效，重点围绕项目推进与客户交付展开，已自动提取所有承诺事项。",
            key_decisions=[
                "确定优先跑通 MVP 核心闭环，再迭代高级功能",
                "约定周四上午与客户进行方案复盘",
            ],
            top_topics=["项目排期", "客户演示", "个人效率"],
            communication_strengths=[
                "发言占比均衡（约 50%），既能清晰表达观点也给足对方倾听空间",
                "情绪整体保持专注平稳，面对紧迫节点没有出现明显焦虑语气",
            ],
            improvement_suggestions=[
                "下午 16:00 后连续沟通密集，建议在两场对话之间预留 10 分钟缓冲",
                "对口头答应的交付时间，可在对话结束时复述一遍以降低预期偏差",
            ],
        )

    async def translate_text(
        self, text: str, target_lang: str = "auto"
    ) -> TranslationAIResult:
        has_cjk = any("\u4e00" <= ch <= "\u9fff" for ch in text)
        if target_lang == "en" or (target_lang == "auto" and has_cjk):
            return TranslationAIResult(
                detected_source_lang="中文",
                target_lang="英语",
                source_text=text,
                translated_text=f"[Mock EN] {text}",
                notes="Mock 模式演示译文",
            )
        return TranslationAIResult(
            detected_source_lang="英语",
            target_lang="中文",
            source_text=text,
            translated_text=f"[Mock 中文] {text}",
            notes="Mock 模式演示译文",
        )

    async def translate_audio(
        self,
        audio_path: Path,
        mime_type: str,
        target_lang: str = "auto",
    ) -> TranslationAIResult:
        return await self.translate_text("你好，请问这个会议几点开始？", target_lang)

    async def transcribe_short_clip(
        self,
        audio_path: Path,
        mime_type: str,
    ) -> str:
        return "（轻微翻身或梦话声）"

    async def chat_with_memory(
        self,
        system_prompt: str,
        history: List[dict],
        user_message: str,
    ) -> str:
        return f"[Mock 记忆对话] 已结合你最近的对话记录与待办收到你的问题：「{user_message}」。建议优先完成今天的高优待办。"

    async def parse_quick_expense(self, text: str) -> List[ExtractedExpense]:
        import re

        m = re.search(r"(\d+(?:\.\d+)?)", text)
        amt = float(m.group(1)) if m else 25.0
        return [
            ExtractedExpense(
                item=text[:30],
                amount=amt,
                category="餐饮",
                merchant="",
                record_type="expense",
                note="Mock 快捷记账",
            )
        ]
