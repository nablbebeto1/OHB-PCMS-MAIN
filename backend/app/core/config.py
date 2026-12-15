import os
import secrets
from functools import lru_cache
from pathlib import Path
from typing import List
from pydantic_settings import BaseSettings, SettingsConfigDict

_ROOT_ENV = Path(__file__).resolve().parents[3] / ".env"
_LOCAL_ENV = Path(__file__).resolve().parents[2] / ".env"


class Settings(BaseSettings):
    APP_NAME: str = "OHB-PCMS"
    APP_ENV: str = "development"
    ENVIRONMENT: str = "development"
    DEBUG: bool = True
    API_V1_PREFIX: str = "/api/v1"
    API_ALIAS_PREFIX: str = "/api"

    DATABASE_URL: str = os.getenv(
        "DATABASE_URL",
        "postgresql+psycopg://ohb_user:CHANGE_ME@localhost:5432/ohb_pcms",
    )

    SECRET_KEY: str = os.getenv("SECRET_KEY", "")
    JWT_SECRET: str = os.getenv("JWT_SECRET", "")
    JWT_ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 60
    REFRESH_TOKEN_EXPIRE_DAYS: int = 7

    BACKEND_HOST: str = "127.0.0.1"
    BACKEND_PORT: int = 4949
    FRONTEND_HOST: str = "127.0.0.1"
    FRONTEND_PORT: int = 1119

    CORS_ORIGINS: str = "http://localhost:1119,http://127.0.0.1:1119"
    APP_URL: str = os.getenv("APP_URL", "http://127.0.0.1:1119")

    UPLOAD_DIR: str = "./uploads"
    MAX_UPLOAD_SIZE_MB: int = 25

    DEFAULT_LANGUAGE: str = "en"
    SUPPORTED_LANGUAGES: str = "en,om,am"
    TIMEZONE: str = "Africa/Addis_Ababa"

    ENABLE_AUDIT_LOG: bool = True
    ENABLE_BACKUP: bool = True

    OHB_BOOTSTRAP_ADMIN_PASSWORD: str | None = os.getenv("OHB_BOOTSTRAP_ADMIN_PASSWORD")
    OHB_BOOTSTRAP_ADMIN_EMAIL: str = os.getenv("OHB_BOOTSTRAP_ADMIN_EMAIL", "admin@ohb.gov.et")
    OHB_BASELINE_CSV_PATH: str = os.getenv(
        "OHB_BASELINE_CSV_PATH",
        "../public/assets/aistudio/Oromia_Polio_Campaign_All_Sheets_Combined_c6b1b254.csv",
    )

    model_config = SettingsConfigDict(
        env_file=[str(_ROOT_ENV), str(_LOCAL_ENV)],
        case_sensitive=True,
        extra="ignore",
    )

    @property
    def is_production(self) -> bool:
        return self.APP_ENV.lower() == "production" or self.ENVIRONMENT.lower() == "production"

    @property
    def effective_secret_key(self) -> str:
        candidate = (self.SECRET_KEY or self.JWT_SECRET or "").strip()
        if (
            len(candidate) >= 16
            and "GENERATE_A_SECURE" not in candidate
            and "CHANGE_ME" not in candidate
            and "REPLACE_WITH" not in candidate
        ):
            return candidate
        return self._ephemeral_secret

    @property
    def cors_origins_list(self) -> List[str]:
        raw = self.CORS_ORIGINS.strip()
        if raw.startswith("["):
            import json
            try:
                parsed = json.loads(raw)
                if isinstance(parsed, list):
                    return [str(o).strip() for o in parsed if str(o).strip()]
            except Exception:
                pass
        return [o.strip() for o in raw.split(",") if o.strip()]

    _ephemeral_secret: str = ""


@lru_cache
def get_settings() -> Settings:
    settings = Settings()
    settings._ephemeral_secret = secrets.token_hex(32)
    return settings
