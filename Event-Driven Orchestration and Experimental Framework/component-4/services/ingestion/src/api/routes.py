"""FastAPI routes for specification ingestion and normalized endpoint retrieval."""

import logging
import math
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, File, HTTPException, Query, Response, UploadFile, status

from ..config import settings
from ..core.normalizer import EndpointNormalizer
from ..core.parser import (
    DocumentParser,
    SpecificationParseError,
    SpecificationValidationError,
    UnsupportedSpecificationError,
)
from ..core.security import SecurityValidationError
from ..models.schemas import (
    DocumentMetadata,
    IngestionResponse,
    NormalizedEndpoint,
    RetrievalRequest,
    RetrievalResponse,
    EventAnalysisRequest,
    EventAnalysisResponse,
    EventFeatureGenerationRequest,
    EventFeatureVector,
)
from ..core.retrieval import RetrievalPipeline
from ..core.llm_provider import (
    BaseLLMProvider,
    get_llm_provider,
    LLMProviderError,
    LLMTimeoutError,
    LLMRateLimitError,
)
from ..core.event_intelligence import EventIntelligenceService
from ..core.feature_engineering import FeatureEngineeringService
from ..persistence.repository import BaseDocumentRepository
from .dependencies import get_repository, get_feature_engineering_service

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1", tags=["Ingestion & Knowledge Repository"])


@router.post(
    "/ingest",
    response_model=IngestionResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Ingest and normalize OpenAPI or Swagger specification",
)
async def ingest_specification(
    file: UploadFile = File(...),
    replace_existing: bool = Query(
        False,
        description="If true, replaces any existing specification record and endpoints for the same service name",
    ),
    repo: BaseDocumentRepository = Depends(get_repository),
) -> IngestionResponse:
    """Uploads an OpenAPI 3.x or Swagger 2.0 JSON or YAML document.

    Validates specification syntax and structural security, checks for duplicate content,
    extracts normalized microservice endpoints, and stores the records for event intelligence.
    """
    filename = file.filename or "uploaded_spec"

    try:
        raw_content = await file.read()
    except Exception as err:
        logger.error(f"Failed to read uploaded file: {err}")
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Failed to read file stream: {str(err)}",
        )

    # 1. Enforce file size limit
    if len(raw_content) > settings.MAX_UPLOAD_SIZE_BYTES:
        max_mb = settings.MAX_UPLOAD_SIZE_BYTES / (1024 * 1024)
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=f"File exceeds maximum allowable upload size of {max_mb:.1f} MB (uploaded {len(raw_content)} bytes).",
        )

    # 2. Parse file content (JSON or YAML)
    try:
        spec_dict = DocumentParser.parse_raw_content(raw_content, filename=filename)
    except SpecificationParseError as parse_err:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(parse_err),
        )

    # 3. Security and structural validation
    try:
        metadata, validated_spec = DocumentParser.identify_and_validate_spec(
            spec=spec_dict, raw_content=raw_content, filename=filename
        )
    except SecurityValidationError as sec_err:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Security Validation Failed: {str(sec_err)}",
        )
    except UnsupportedSpecificationError as unsupp_err:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(unsupp_err),
        )
    except SpecificationValidationError as val_err:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(val_err),
        )

    # 4. Content Deduplication Check
    # If exact content hash already exists and replace_existing is False, return existing record
    if not replace_existing:
        existing_doc = repo.get_document_by_content_hash(metadata.document_id)
        if existing_doc:
            existing_endpoints = repo.get_endpoints_by_document(existing_doc.document_id)
            return IngestionResponse(
                success=True,
                message=(
                    f"Specification '{existing_doc.title}' with identical content was already ingested "
                    f"(documentId: {existing_doc.document_id[:16]}...). Existing record returned without duplication."
                ),
                document=existing_doc,
                endpoints_count=len(existing_endpoints),
                endpoints=existing_endpoints,
                warnings=["Unchanged document content detected; returned existing knowledge repository record."],
                errors=[],
                is_duplicate=True,
            )

    # 5. Extract and normalize endpoints
    endpoints = EndpointNormalizer.normalize_specification(
        metadata=metadata, spec_dict=validated_spec
    )

    # 6. Persist to repository with atomic/compensating guarantees
    try:
        saved_doc, _ = repo.save_document_and_endpoints(
            document=metadata,
            endpoints=endpoints,
            replace_old=replace_existing,
        )
    except Exception as persist_err:
        import re
        err_msg = re.sub(r"://([^:@\s]+):([^@\s]+)@", r"://\1:****@", str(persist_err))
        logger.error(f"Persistence error: {err_msg}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to persist ingested endpoints: {err_msg}",
        )

    warnings: List[str] = []
    if len(endpoints) == 0:
        warnings.append("Document parsed successfully, but zero HTTP operations were identified.")

    return IngestionResponse(
        success=True,
        message=f"Successfully ingested {saved_doc.spec_format.upper()} specification '{saved_doc.title}' with {len(endpoints)} endpoint(s).",
        document=saved_doc,
        endpoints_count=len(endpoints),
        endpoints=endpoints,
        warnings=warnings,
        errors=[],
        is_duplicate=False,
    )


@router.get(
    "/documents",
    response_model=List[DocumentMetadata],
    summary="List all ingested API documentation specifications",
)
def list_documents(
    response: Response,
    page: int = Query(1, ge=1, description="Page number (1-indexed)"),
    limit: int = Query(50, ge=1, le=100, description="Page limit (max 100)"),
    service_name: Optional[str] = Query(None, description="Optional service name filter"),
    repo: BaseDocumentRepository = Depends(get_repository),
) -> List[DocumentMetadata]:
    """Retrieves all ingested specification records with bounded pagination."""
    total = repo.count_documents(service_name=service_name)
    docs = repo.list_documents(page=page, limit=limit, service_name=service_name)

    total_pages = math.ceil(total / limit) if total > 0 else 1
    response.headers["X-Total-Count"] = str(total)
    response.headers["X-Page"] = str(page)
    response.headers["X-Limit"] = str(limit)
    response.headers["X-Total-Pages"] = str(total_pages)

    return docs


@router.get(
    "/documents/{document_id}",
    response_model=DocumentMetadata,
    summary="Get document metadata by ID",
)
def get_document(
    document_id: str,
    repo: BaseDocumentRepository = Depends(get_repository),
) -> DocumentMetadata:
    """Retrieves document metadata by its deterministic hash ID."""
    doc = repo.get_document(document_id)
    if not doc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Document with ID '{document_id}' not found.",
        )
    return doc


@router.delete(
    "/documents/{document_id}",
    summary="Delete a document and its associated normalized endpoints",
)
def delete_document(
    document_id: str,
    repo: BaseDocumentRepository = Depends(get_repository),
) -> Dict[str, Any]:
    """Deletes a document and cascades deletion to all its associated endpoint records."""
    doc = repo.get_document(document_id)
    if not doc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Document with ID '{document_id}' not found.",
        )

    deleted, deleted_eps = repo.delete_document(document_id)
    return {
        "success": True,
        "message": f"Document '{document_id}' and {deleted_eps} associated endpoint(s) deleted.",
        "deleted_document_id": document_id,
        "deleted_endpoints_count": deleted_eps,
    }


@router.get(
    "/documents/{document_id}/endpoints",
    response_model=List[NormalizedEndpoint],
    summary="Get normalized endpoints for a document",
)
def get_document_endpoints(
    document_id: str,
    response: Response,
    method: Optional[str] = Query(None, description="Optional HTTP method filter (GET, POST, etc.)"),
    tag: Optional[str] = Query(None, description="Optional tag filter"),
    page: int = Query(1, ge=1, description="Page number (1-indexed)"),
    limit: int = Query(50, ge=1, le=100, description="Page limit (max 100)"),
    repo: BaseDocumentRepository = Depends(get_repository),
) -> List[NormalizedEndpoint]:
    """Retrieves normalized endpoints extracted from a specific document with pagination and filtering."""
    doc = repo.get_document(document_id)
    if not doc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Document with ID '{document_id}' not found.",
        )

    total = repo.count_endpoints_by_document(document_id, method=method, tag=tag)
    endpoints = repo.get_endpoints_by_document(
        document_id=document_id,
        method=method,
        tag=tag,
        page=page,
        limit=limit,
    )

    total_pages = math.ceil(total / limit) if total > 0 else 1
    response.headers["X-Total-Count"] = str(total)
    response.headers["X-Page"] = str(page)
    response.headers["X-Limit"] = str(limit)
    response.headers["X-Total-Pages"] = str(total_pages)

    return endpoints


@router.get(
    "/endpoints",
    response_model=List[NormalizedEndpoint],
    summary="List normalized endpoints across services",
)
def list_endpoints(
    response: Response,
    service_name: Optional[str] = Query(None, description="Filter by microservice name"),
    method: Optional[str] = Query(None, description="Filter by HTTP method (GET, POST, etc.)"),
    path: Optional[str] = Query(None, description="Filter by exact endpoint path"),
    tag: Optional[str] = Query(None, description="Filter by endpoint tag"),
    page: int = Query(1, ge=1, description="Page number (1-indexed)"),
    limit: int = Query(50, ge=1, le=100, description="Page limit (max 100)"),
    repo: BaseDocumentRepository = Depends(get_repository),
) -> List[NormalizedEndpoint]:
    """Retrieves all normalized endpoints, with multi-parameter filtering and bounded pagination."""
    total = repo.count_endpoints(service_name=service_name, method=method, path=path, tag=tag)
    endpoints = repo.list_endpoints(
        service_name=service_name,
        method=method,
        path=path,
        tag=tag,
        page=page,
        limit=limit,
    )

    total_pages = math.ceil(total / limit) if total > 0 else 1
    response.headers["X-Total-Count"] = str(total)
    response.headers["X-Page"] = str(page)
    response.headers["X-Limit"] = str(limit)
    response.headers["X-Total-Pages"] = str(total_pages)

    return endpoints


@router.get(
    "/endpoints/{endpoint_id}",
    response_model=NormalizedEndpoint,
    summary="Get single normalized endpoint by ID",
)
def get_endpoint_by_id(
    endpoint_id: str,
    repo: BaseDocumentRepository = Depends(get_repository),
) -> NormalizedEndpoint:
    """Retrieves a single normalized endpoint record by its unique deterministic ID."""
    ep = repo.get_endpoint_by_id(endpoint_id)
    if not ep:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Endpoint with ID '{endpoint_id}' not found.",
        )
    return ep


# ── Part 4.3: Event-Aware Endpoint Retrieval ─────────────────────────────────


@router.post(
    "/endpoints/retrieve",
    response_model=RetrievalResponse,
    summary="Retrieve and rank candidate endpoints for scheduled event context",
)
@router.post(
    "/retrieve",
    response_model=RetrievalResponse,
    include_in_schema=True,
    summary="Alias: Retrieve and rank candidate endpoints for scheduled event context",
)
def retrieve_candidate_endpoints(
    request: RetrievalRequest,
    repo: BaseDocumentRepository = Depends(get_repository),
) -> RetrievalResponse:
    """Accepts business event context, queries candidate endpoints from the Knowledge Repository,
    ranks them using a transparent keyword-weighted baseline strategy, and returns evidence-backed results.
    """
    try:
        pipeline = RetrievalPipeline(repository=repo)
        return pipeline.execute(request)
    except Exception as err:
        import re
        err_msg = re.sub(r"://([^:@\s]+):([^@\s]+)@", r"://\1:****@", str(err))
        logger.error(f"Retrieval error: {err_msg}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to execute endpoint retrieval: {err_msg}",
        )


# ── Part 4.4: RAG-Based Event Intelligence ───────────────────────────────────


@router.post(
    "/event-intelligence/analyze",
    response_model=EventAnalysisResponse,
    summary="Analyze scheduled business event to identify impacted API endpoints and services",
)
@router.post(
    "/analyze-event",
    response_model=EventAnalysisResponse,
    include_in_schema=True,
    summary="Alias: Analyze scheduled business event to identify impacted API endpoints",
)
def analyze_event_impact(
    request: EventAnalysisRequest,
    repo: BaseDocumentRepository = Depends(get_repository),
    llm_provider: BaseLLMProvider = Depends(get_llm_provider),
) -> EventAnalysisResponse:
    """Accepts scheduled event context (or eventId), executes Part 4.3 retrieval pipeline,
    conducts bounded evidence packaging, queries LLM provider for impact analysis,
    enforces strict output verification, and returns a validated assessment.
    """
    try:
        service = EventIntelligenceService(repository=repo, llm_provider=llm_provider)
        return service.analyze_event(request)
    except ValueError as val_err:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND if "not found" in str(val_err).lower() else status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(val_err),
        )
    except LLMTimeoutError as timeout_err:
        logger.error(f"LLM request timed out: {timeout_err}")
        raise HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail=f"LLM provider request timed out: {str(timeout_err)}",
        )
    except LLMRateLimitError as rate_err:
        logger.error(f"LLM provider rate limit: {rate_err}")
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"LLM provider rate limit exceeded: {str(rate_err)}",
        )
    except LLMProviderError as prov_err:
        logger.error(f"LLM provider error: {prov_err}")
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"LLM provider service failure: {str(prov_err)}",
        )
    except Exception as err:
        import re
        err_msg = re.sub(r"://([^:@\s]+):([^@\s]+)@", r"://\1:****@", str(err))
        logger.error(f"Event intelligence error: {err_msg}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to execute event impact analysis: {err_msg}",
        )


# ── Part 4.5: Event Context Generation and Feature Engineering ────────────────


@router.post(
    "/event-context/features",
    response_model=EventFeatureVector,
    summary="Generate validated event context feature vector for downstream Component 3 consumption",
)
@router.post(
    "/features/generate",
    response_model=EventFeatureVector,
    include_in_schema=True,
    summary="Alias: Generate validated event context feature vector",
)
def generate_event_features(
    request: EventFeatureGenerationRequest,
    feature_service: FeatureEngineeringService = Depends(get_feature_engineering_service),
) -> EventFeatureVector:
    """Accepts event context and Part 4.4 analysis result (or resolves them via identifiers),
    normalizes categories, computes temporal windows with injectable clock references,
    aggregates affected microservices and endpoints, and returns a versioned EventFeatureVector.
    """
    try:
        return feature_service.generate_features(request)
    except ValueError as val_err:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND if "not found" in str(val_err).lower() else status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(val_err),
        )
    except LLMTimeoutError as timeout_err:
        logger.error(f"LLM request timed out during feature extraction: {timeout_err}")
        raise HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail=f"LLM provider request timed out: {str(timeout_err)}",
        )
    except LLMRateLimitError as rate_err:
        logger.error(f"LLM provider rate limit during feature extraction: {rate_err}")
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"LLM provider rate limit exceeded: {str(rate_err)}",
        )
    except LLMProviderError as prov_err:
        logger.error(f"LLM provider error during feature extraction: {prov_err}")
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"LLM provider service failure: {str(prov_err)}",
        )
    except Exception as err:
        import re
        err_msg = re.sub(r"://([^:@\s]+):([^@\s]+)@", r"://\1:****@", str(err))
        logger.error(f"Feature engineering error: {err_msg}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to generate event features: {err_msg}",
        )

