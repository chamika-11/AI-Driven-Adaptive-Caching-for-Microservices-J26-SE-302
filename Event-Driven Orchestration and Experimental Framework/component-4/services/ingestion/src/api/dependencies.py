"""FastAPI route dependencies."""

import logging
from typing import Optional
from fastapi import Depends
from ..config import settings
from ..persistence.repository import (
    BaseDocumentRepository,
    InMemoryDocumentRepository,
    MongoDocumentRepository,
)

logger = logging.getLogger(__name__)

# Global singleton repository instance
_repo_instance: Optional[BaseDocumentRepository] = None


def get_repository() -> BaseDocumentRepository:
    """Dependency provider for document and endpoint persistence repository."""
    global _repo_instance
    if _repo_instance is None:
        if settings.MONGODB_URI:
            try:
                # Sanitize URI for logging to prevent credential leakage
                safe_uri = settings.MONGODB_URI.split("@")[-1] if "@" in settings.MONGODB_URI else settings.MONGODB_URI[:25]
                logger.info(f"Connecting MongoDocumentRepository to host: {safe_uri}...")
                _repo_instance = MongoDocumentRepository(
                    uri=settings.MONGODB_URI,
                    database_name=settings.DATABASE_NAME,
                    server_selection_timeout_ms=settings.DB_SERVER_SELECTION_TIMEOUT_MS,
                    connect_timeout_ms=settings.DB_CONNECT_TIMEOUT_MS,
                    max_pool_size=settings.DB_MAX_POOL_SIZE,
                )
            except Exception as err:
                logger.warning(f"Could not connect to MongoDB ({err}). Falling back to InMemoryDocumentRepository.")
                _repo_instance = InMemoryDocumentRepository()
        else:
            logger.info("Using InMemoryDocumentRepository (MONGODB_URI not configured).")
            _repo_instance = InMemoryDocumentRepository()
    return _repo_instance


def set_repository(repo: BaseDocumentRepository):
    """Sets or overrides repository instance (used for testing)."""
    global _repo_instance
    _repo_instance = repo


def get_feature_engineering_service(
    repo: BaseDocumentRepository = Depends(get_repository),
) -> "FeatureEngineeringService":
    """Dependency provider for FeatureEngineeringService."""
    from ..core.event_intelligence import EventIntelligenceService
    from ..core.feature_engineering import FeatureEngineeringService
    from ..core.llm_provider import get_llm_provider

    llm_provider = get_llm_provider()
    event_intel = EventIntelligenceService(repository=repo, llm_provider=llm_provider)
    return FeatureEngineeringService(repository=repo, event_intelligence_service=event_intel)
