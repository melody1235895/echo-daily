from abc import ABC, abstractmethod
from pathlib import Path
from typing import List, Optional

from ...schemas import (
    DailyReviewAIResult,
    ExtractedExpense,
    SegmentAnalysisResult,
    TranslationAIResult,
)


class BaseAudioProvider(ABC):
    name: str = "base"

    @abstractmethod
    async def analyze_audio_segment(
        self,
        audio_path: Path,
        mime_type: str,
        voiceprint_path: Optional[Path] = None,
        voiceprint_mime_type: Optional[str] = None,
    ) -> SegmentAnalysisResult:
        """Transcribe, diarize (with optional user voiceprint), and analyze a segment."""

    @abstractmethod
    async def generate_daily_review(
        self,
        date_str: str,
        segment_summaries: List[dict],
    ) -> DailyReviewAIResult:
        """Synthesize all segments of a day into an executive review and coaching report."""

    @abstractmethod
    async def translate_text(
        self,
        text: str,
        target_lang: str = "auto",
    ) -> TranslationAIResult:
        """Translate text naturally into target_lang (auto = CN <-> EN)."""

    @abstractmethod
    async def translate_audio(
        self,
        audio_path: Path,
        mime_type: str,
        target_lang: str = "auto",
    ) -> TranslationAIResult:
        """Transcribe and translate speech audio in one pass."""

    async def transcribe_short_clip(
        self,
        audio_path: Path,
        mime_type: str,
    ) -> str:
        """Optional lightweight transcription (used for sleep-talk capture)."""
        res = await self.translate_audio(audio_path, mime_type, target_lang="zh")
        return res.source_text

    @abstractmethod
    async def chat_with_memory(
        self,
        system_prompt: str,
        history: List[dict],
        user_message: str,
    ) -> str:
        """Multi-turn chat grounded in user's personal recorded conversations."""

    async def parse_quick_expense(self, text: str) -> List[ExtractedExpense]:
        """Parse a quick spoken/typed expense note like '买咖啡18块' into structured expenses."""
        return []
