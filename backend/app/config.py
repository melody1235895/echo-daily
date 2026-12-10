from pathlib import Path
from typing import Literal
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    ai_provider: Literal["gemini", "domestic", "mock"] = "mock"

    # Gemini provider
    gemini_api_key: str = ""
    gemini_model: str = "gemini-4-hydrogen"

    # Domestic stack (OpenAI-compatible ASR + LLM)
    domestic_asr_base_url: str = "https://api.siliconflow.cn/v1"
    domestic_asr_api_key: str = ""
    domestic_asr_model: str = "FunAudioLLM/SenseVoiceSmall"

    domestic_llm_base_url: str = "https://api.deepseek.com/v1"
    domestic_llm_api_key: str = ""
    domestic_llm_model: str = "deepseek-chat"

    # Security & storage
    app_api_token: str = ""
    auto_review_interval_hours: float = 3.0
    database_url: str = "sqlite:///./data/echo_daily.db"
    temp_audio_dir: str = "./data/tmp_audio"
    voiceprint_dir: str = "./data/voiceprints"

    def ensure_dirs(self) -> None:
        Path(self.temp_audio_dir).mkdir(parents=True, exist_ok=True)
        Path(self.voiceprint_dir).mkdir(parents=True, exist_ok=True)
        if self.database_url.startswith("sqlite:///"):
            db_path = Path(self.database_url.replace("sqlite:///", ""))
            db_path.parent.mkdir(parents=True, exist_ok=True)


settings = Settings()
settings.ensure_dirs()
