from .base import BaseAudioProvider
from .domestic_provider import DomesticAudioProvider
from .gemini_provider import GeminiAudioProvider
from .mock_provider import MockAudioProvider
from ...config import settings


def get_provider() -> BaseAudioProvider:
    if settings.ai_provider == "gemini":
        return GeminiAudioProvider()
    if settings.ai_provider == "domestic":
        return DomesticAudioProvider()
    return MockAudioProvider()


__all__ = [
    "BaseAudioProvider",
    "GeminiAudioProvider",
    "DomesticAudioProvider",
    "MockAudioProvider",
    "get_provider",
]
