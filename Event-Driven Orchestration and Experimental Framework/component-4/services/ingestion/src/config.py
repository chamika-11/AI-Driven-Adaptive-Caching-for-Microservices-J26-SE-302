"""Configuration module for the API Documentation Ingestion service."""

import os
from typing import Optional
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Application settings read from environment variables or .env file."""

    SERVICE_NAME: str = "api-docs-ingestion"
    PORT: int = 8001
    HOST: str = "0.0.0.0"
    MAX_UPLOAD_SIZE_BYTES: int = 5 * 1024 * 1024  # 5 MB default limit
    LOG_LEVEL: str = "INFO"
    MONGODB_URI: Optional[str] = None
    MONGODB_TEST_URI: Optional[str] = None
    DATABASE_NAME: str = "component4"
    DB_SERVER_SELECTION_TIMEOUT_MS: int = 5000
    DB_CONNECT_TIMEOUT_MS: int = 10000
    DB_MAX_POOL_SIZE: int = 10
    ENV: str = "development"
    TEST_LIVE_ATLAS: bool = False

    # LLM Provider Configuration for Part 4.4 RAG Event Intelligence
    LLM_PROVIDER: str = "mock"  # Options: "mock", "openai", "gemini", "generic_http"
    LLM_API_KEY: Optional[str] = None
    LLM_BASE_URL: Optional[str] = None  # e.g., "https://api.openai.com/v1"
    LLM_MODEL: str = "gpt-4o-mini"
    LLM_TIMEOUT_SECONDS: float = 15.0
    LLM_MAX_RETRIES: int = 1

    # Event Management Integration
    EVENT_MANAGEMENT_API_URL: str = "http://localhost:4004/api/events"
    MAX_EVIDENCE_ENDPOINTS: int = 10

    model_config = SettingsConfigDict(
        env_file=(".env", "../../.env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )


settings = Settings()
