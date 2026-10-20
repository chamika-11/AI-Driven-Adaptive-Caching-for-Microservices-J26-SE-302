"""Pydantic schemas and models for OpenAPI ingestion and endpoint normalization."""

from enum import Enum
from typing import List, Optional, Dict, Any
from pydantic import BaseModel, Field, ConfigDict, model_validator


class ParameterMetadata(BaseModel):
    """Metadata for an API parameter (path, query, header, cookie)."""

    name: str
    location: str = Field(description="Parameter location: path, query, header, or cookie")
    required: bool = False
    description: Optional[str] = None
    schema_type: Optional[str] = None


class RequestBodyMetadata(BaseModel):
    """Metadata for an operation request body."""

    required: bool = False
    description: Optional[str] = None
    content_types: List[str] = Field(default_factory=list)
    schema_ref: Optional[str] = None


class ResponseMetadata(BaseModel):
    """Metadata for an operation response."""

    status_code: str
    description: Optional[str] = None
    content_types: List[str] = Field(default_factory=list)
    schema_ref: Optional[str] = None


class NormalizedEndpoint(BaseModel):
    """Normalized endpoint representation for event intelligence and downstream caching."""

    id: str = Field(description="Deterministic endpoint identifier (hash of doc + method + path)")
    document_id: str = Field(description="SHA-256 provenance hash of the source specification")
    service_name: str
    path: str
    method: str = Field(description="Uppercase HTTP method (GET, POST, PUT, DELETE, etc.)")
    operation_id: Optional[str] = None
    summary: Optional[str] = None
    description: Optional[str] = None
    tags: List[str] = Field(default_factory=list)
    parameters: List[ParameterMetadata] = Field(default_factory=list)
    request_body: Optional[RequestBodyMetadata] = None
    responses: List[ResponseMetadata] = Field(default_factory=list)
    source_file: Optional[str] = None
    extracted_at: str
    created_at: Optional[str] = Field(default=None, description="Record creation timestamp (ISO 8601)")
    updated_at: Optional[str] = Field(default=None, description="Record update timestamp (ISO 8601)")


class DocumentMetadata(BaseModel):
    """Normalized metadata for the ingested API specification."""

    document_id: str = Field(description="Deterministic SHA-256 hash of document content")
    title: str
    version: str
    description: Optional[str] = None
    service_name: str
    spec_format: str = Field(description="Spec format: openapi_3 or swagger_2")
    spec_version: str
    base_urls: List[str] = Field(default_factory=list)
    filename: Optional[str] = None
    file_size_bytes: int = 0
    document_name: Optional[str] = Field(default=None, description="Original or normalized document name")
    endpoint_count: int = Field(default=0, description="Count of normalized endpoints associated with document")
    content_hash: Optional[str] = Field(default=None, description="Deterministic SHA-256 hash of document content")
    created_at: Optional[str] = Field(default=None, description="Creation timestamp (ISO 8601)")
    updated_at: Optional[str] = Field(default=None, description="Last update timestamp (ISO 8601)")


class IngestionResponse(BaseModel):
    """Standardized response schema for API specification ingestion."""

    success: bool
    message: str
    document: Optional[DocumentMetadata] = None
    endpoints_count: int = 0
    endpoints: List[NormalizedEndpoint] = Field(default_factory=list)
    warnings: List[str] = Field(default_factory=list)
    errors: List[str] = Field(default_factory=list)
    is_duplicate: bool = Field(default=False, description="True if identical specification content was previously ingested")


class IngestionSummaryResponse(BaseModel):
    """Lightweight response summarizing the ingestion without returning entire endpoint array."""

    success: bool
    message: str
    document: Optional[DocumentMetadata] = None
    endpoints_count: int = 0
    warnings: List[str] = Field(default_factory=list)
    errors: List[str] = Field(default_factory=list)


class HealthResponse(BaseModel):
    """Health check response schema."""

    status: str = "healthy"
    service: str
    version: str
    uptime_seconds: float
    mongodb_connected: bool = False


# ── Part 4.3: Retrieval Pipeline Schemas ─────────────────────────────────────


class RetrievalRequest(BaseModel):
    """Input payload for retrieving candidate endpoints relevant to a business event."""

    event_id: Optional[str] = Field(default=None, alias="eventId", description="Optional unique identifier of the scheduled event")
    event_name: str = Field(min_length=1, max_length=300, alias="eventName", description="Human-readable event name (e.g. 'Semester 1 Result Release')")
    event_type: Optional[str] = Field(default=None, alias="eventType", description="Category of event (e.g. 'RESULT_RELEASE', 'REGISTRATION')")
    description: Optional[str] = Field(default=None, description="Free-text event description")
    expected_load: Optional[str] = Field(default=None, alias="expectedLoad", description="Anticipated load level ('LOW', 'MEDIUM', 'HIGH', 'VERY_HIGH', 'UNKNOWN')")
    affected_services: List[str] = Field(default_factory=list, alias="affectedServices", description="Optional microservice name hints if known")
    keywords: List[str] = Field(default_factory=list, description="Explicit search keywords or domain terms")

    # Retrieval configuration / filters
    limit: int = Field(default=10, ge=1, le=50, description="Maximum number of ranked endpoints to return (1-50)")
    min_score: float = Field(default=0.01, ge=0.0, alias="minScore", description="Minimum relevance score threshold for candidate inclusion")
    service_filter: Optional[str] = Field(default=None, alias="serviceFilter", description="Hard filter by microservice name")
    http_methods: List[str] = Field(default_factory=list, alias="httpMethods", description="Optional filter by HTTP methods (e.g. ['GET', 'POST'])")

    model_config = ConfigDict(populate_by_name=True)


class MatchedTermEvidence(BaseModel):
    """Evidence record for a single matched token or domain term."""

    term: str = Field(description="The matched keyword or token")
    field: str = Field(description="Field where match occurred ('service_name', 'path', 'operation_id', 'tags', 'summary', 'description')")
    weight: float = Field(description="Contribution score of this field match")


class RankedEndpointResult(BaseModel):
    """Ranked endpoint candidate with relevance score and deterministic match evidence."""

    endpoint_id: str = Field(description="Unique endpoint identifier")
    document_id: str = Field(description="Provenance source document identifier")
    service_name: str = Field(description="Target microservice name")
    path: str = Field(description="Endpoint path")
    method: str = Field(description="HTTP method (uppercase)")
    operation_id: Optional[str] = Field(default=None, description="OpenAPI operationId if available")
    summary: Optional[str] = Field(default=None, description="Endpoint summary")
    description: Optional[str] = Field(default=None, description="Endpoint description")
    tags: List[str] = Field(default_factory=list, description="Endpoint tags")
    relevance_score: float = Field(description="Calculated deterministic relevance score (higher is more relevant)")
    matched_terms: List[MatchedTermEvidence] = Field(default_factory=list, description="Evidence list of matched terms and weights")
    explanation: str = Field(description="Human-readable explanation of why this endpoint was selected")


class RetrievalResponse(BaseModel):
    """Structured response containing ranked endpoint candidates and retrieval audit metadata."""

    query_id: str = Field(description="Deterministic query execution identifier")
    strategy: str = Field(description="Retrieval strategy name")
    event_context: Dict[str, Any] = Field(description="Summary of the validated event context used for retrieval")
    candidates_considered: int = Field(description="Total candidate endpoints evaluated from knowledge repository")
    results_count: int = Field(description="Number of ranked endpoints returned matching criteria")
    results: List[RankedEndpointResult] = Field(default_factory=list, description="Ranked endpoint candidates in descending score order")


# ── Part 4.4: RAG Event Intelligence Schemas ─────────────────────────────────


class ImpactRelevance(str, Enum):
    """Categorical impact relevance for an endpoint assessed by RAG Event Intelligence."""

    HIGH = "HIGH"
    MEDIUM = "MEDIUM"
    LOW = "LOW"


class AnalysisStatus(str, Enum):
    """Execution status of the event impact analysis."""

    SUCCESS = "SUCCESS"
    INSUFFICIENT_EVIDENCE = "INSUFFICIENT_EVIDENCE"
    PARTIAL_EVIDENCE = "PARTIAL_EVIDENCE"
    FAILED = "FAILED"


class AffectedEndpointAssessment(BaseModel):
    """Assessment of a single microservice endpoint potentially affected by a scheduled event."""

    endpoint_id: str = Field(alias="endpointId", description="Unique endpoint identifier verified against retrieved evidence")
    document_id: str = Field(alias="documentId", description="Source document identifier verified against retrieved evidence")
    service_name: str = Field(alias="serviceName", description="Target microservice name")
    path: str = Field(description="Endpoint route path")
    method: str = Field(alias="httpMethod", description="HTTP method (uppercase)")
    relevance: ImpactRelevance = Field(description="Categorical qualitative assessment of event impact (HIGH, MEDIUM, LOW)")
    reason: str = Field(description="Evidence-grounded explanation of relationship between event and endpoint")
    evidence: List[str] = Field(default_factory=list, description="Specific terms, tags, or operational metadata grounding the assessment")
    retrieval_score: Optional[float] = Field(default=None, alias="retrievalScore", description="Deterministic numerical score from Part 4.3 retrieval pipeline")

    model_config = ConfigDict(populate_by_name=True)


class EventAnalysisRequest(BaseModel):
    """Request payload for RAG-based event impact analysis."""

    event_id: Optional[str] = Field(default=None, alias="eventId", description="Optional identifier of the scheduled event (used to fetch from event management API if eventName is omitted)")
    event_name: Optional[str] = Field(default=None, alias="eventName", max_length=300, description="Human-readable event name (required if eventId is not provided)")
    event_type: Optional[str] = Field(default=None, alias="eventType", description="Category of event (e.g., RESULT_RELEASE, REGISTRATION, FLASH_SALE)")
    description: Optional[str] = Field(default=None, description="Free-text event description")
    expected_load: Optional[str] = Field(default=None, alias="expectedLoad", description="Anticipated load level ('LOW', 'MEDIUM', 'HIGH', 'VERY_HIGH', 'UNKNOWN')")
    start_time: Optional[str] = Field(default=None, alias="startTime", description="ISO 8601 start timestamp of the event window")
    end_time: Optional[str] = Field(default=None, alias="endTime", description="ISO 8601 end timestamp of the event window")
    prewarm_window_minutes: Optional[int] = Field(default=None, alias="prewarmWindowMinutes", description="Prewarm window in minutes")
    affected_services: List[str] = Field(default_factory=list, alias="affectedServices", description="Optional microservice name hints if known")
    keywords: List[str] = Field(default_factory=list, description="Explicit search keywords or domain terms")

    # Retrieval tuning bounds
    limit: int = Field(default=10, ge=1, le=50, description="Maximum number of candidate endpoints to retrieve (1-50)")
    min_score: float = Field(default=0.01, ge=0.0, alias="minScore", description="Minimum relevance score threshold for candidate inclusion")
    service_filter: Optional[str] = Field(default=None, alias="serviceFilter", description="Hard filter by microservice name")
    http_methods: List[str] = Field(default_factory=list, alias="httpMethods", description="Optional filter by HTTP methods (e.g. ['GET', 'POST'])")

    model_config = ConfigDict(populate_by_name=True)

    @model_validator(mode="after")
    def validate_identifier_or_name(self) -> "EventAnalysisRequest":
        """Ensures at least event_name or event_id is supplied and non-empty."""
        has_name = bool(self.event_name and self.event_name.strip())
        has_id = bool(self.event_id and self.event_id.strip())
        if not has_name and not has_id:
            raise ValueError("Either 'eventName' (non-empty) or 'eventId' must be provided.")
        return self


class EventAnalysisResponse(BaseModel):
    """Structured response containing verified RAG event impact assessment."""

    analysis_id: str = Field(alias="analysisId", description="Unique execution identifier for this analysis")
    event_id: Optional[str] = Field(default=None, alias="eventId", description="Event identifier if available")
    status: AnalysisStatus = Field(description="Assessment status (SUCCESS, INSUFFICIENT_EVIDENCE, PARTIAL_EVIDENCE, FAILED)")
    event_summary: str = Field(alias="eventSummary", description="Concise summary of the analyzed event context")
    retrieval_strategy: str = Field(alias="retrievalStrategy", description="Name of the retrieval strategy used to fetch evidence")
    retrieved_endpoint_count: int = Field(alias="retrievedEndpointCount", description="Number of candidate endpoints evaluated as evidence")
    affected_services: List[str] = Field(default_factory=list, alias="affectedServices", description="Distinct microservices represented by selected endpoints")
    affected_endpoints: List[AffectedEndpointAssessment] = Field(default_factory=list, alias="affectedEndpoints", description="List of verified affected endpoint assessments")
    overall_explanation: str = Field(alias="overallExplanation", description="Synthesized explanation of findings and event impact")
    limitations: List[str] = Field(default_factory=list, description="Known uncertainties, missing evidence, or domain limitations")
    created_at: str = Field(alias="createdAt", description="Timestamp when the analysis was generated (ISO 8601)")

    model_config = ConfigDict(populate_by_name=True)


# ── Part 4.5: Event Context Generation and Feature Engineering Schemas ─────────

FEATURE_SCHEMA_VERSION = "1.0.0"


class TemporalEventStatus(str, Enum):
    """Temporal relationship of an event relative to a reference timestamp."""

    UPCOMING = "UPCOMING"
    ONGOING = "ONGOING"
    COMPLETED = "COMPLETED"
    UNSPECIFIED = "UNSPECIFIED"


class EventFeatures(BaseModel):
    """Categorical and temporal features derived from the scheduled event context."""

    event_id: Optional[str] = Field(default=None, alias="eventId", description="Event identifier or null for ad hoc analysis")
    event_name: Optional[str] = Field(default=None, alias="eventName", description="Human-readable event name")
    event_type: str = Field(alias="eventType", description="Normalized event type (e.g., RESULT_RELEASE, REGISTRATION)")
    temporal_status: TemporalEventStatus = Field(alias="temporalStatus", description="Timing state relative to reference clock (UPCOMING, ONGOING, COMPLETED, UNSPECIFIED)")
    time_until_event_seconds: Optional[float] = Field(default=None, alias="timeUntilEventSeconds", ge=0.0, description="Non-negative seconds until event start (0.0 if ongoing or completed)")
    raw_time_delta_seconds: Optional[float] = Field(default=None, alias="rawTimeDeltaSeconds", description="Signed seconds until event start (negative if event has started)")
    event_duration_seconds: Optional[float] = Field(default=None, alias="eventDurationSeconds", ge=0.0, description="Event duration derived from start and end timestamps")
    expected_load: Optional[str] = Field(default=None, alias="expectedLoad", description="Normalized expected load level ('LOW', 'MEDIUM', 'HIGH', 'VERY_HIGH', 'UNKNOWN')")
    priority: Optional[str] = Field(default=None, description="Normalized event priority ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')")
    prewarm_window_minutes: Optional[int] = Field(default=None, alias="prewarmWindowMinutes", ge=0, description="Configured prewarm window in minutes")
    event_context_complete: bool = Field(alias="eventContextComplete", description="True if essential event metadata (type, start, end) was available")
    generated_at: str = Field(alias="generatedAt", description="UTC timestamp when features were generated (ISO 8601)")

    model_config = ConfigDict(populate_by_name=True)


class AffectedServiceFeatures(BaseModel):
    """Aggregated structural and operational features of microservices and endpoints affected by the event."""

    affected_service_count: int = Field(alias="affectedServiceCount", ge=0, description="Number of distinct microservices impacted")
    affected_endpoint_count: int = Field(alias="affectedEndpointCount", ge=0, description="Total count of endpoints selected as affected by Part 4.4")
    affected_http_method_counts: Dict[str, int] = Field(default_factory=dict, alias="affectedHttpMethodCounts", description="Counts of affected endpoints grouped by HTTP method (GET, POST, etc.)")
    affected_endpoint_relevance_counts: Dict[str, int] = Field(default_factory=dict, alias="affectedEndpointRelevanceCounts", description="Counts of affected endpoints grouped by relevance (HIGH, MEDIUM, LOW)")
    distinct_affected_paths_count: int = Field(alias="distinctAffectedPathsCount", ge=0, description="Number of unique route paths among affected endpoints")
    affected_endpoint_evidence_complete: bool = Field(alias="affectedEndpointEvidenceComplete", description="True if every selected endpoint contains non-empty evidence citations")

    model_config = ConfigDict(populate_by_name=True)


class RetrievalEvidenceFeatures(BaseModel):
    """Statistical and provenance features derived from the Part 4.3 retrieval and Part 4.4 evidence evaluation."""

    retrieved_endpoint_count: int = Field(alias="retrievedEndpointCount", ge=0, description="Number of candidate endpoints evaluated during retrieval")
    selected_endpoint_count: int = Field(alias="selectedEndpointCount", ge=0, description="Number of endpoints verified and selected as affected")
    retrieval_strategy: str = Field(alias="retrievalStrategy", description="Name of the retrieval strategy used")
    retrieval_evidence_available: bool = Field(alias="retrievalEvidenceAvailable", description="True if candidate endpoints were retrieved as evidence")
    mean_selected_endpoint_relevance_score: Optional[float] = Field(default=None, alias="meanSelectedEndpointRelevanceScore", description="Mean numeric Part 4.3 score of selected endpoints (null if no scores available)")
    max_selected_endpoint_relevance_score: Optional[float] = Field(default=None, alias="maxSelectedEndpointRelevanceScore", description="Maximum numeric Part 4.3 score of selected endpoints (null if no scores available)")
    analysis_status: str = Field(alias="analysisStatus", description="Part 4.4 analysis execution status")
    analysis_limitations_count: int = Field(alias="analysisLimitationsCount", ge=0, description="Count of identified uncertainties or limitations")

    model_config = ConfigDict(populate_by_name=True)


class FeatureProvenance(BaseModel):
    """Provenance audit metadata tracing feature values back to their source event and analysis."""

    source_event_id: Optional[str] = Field(default=None, alias="sourceEventId", description="Source event identifier if available")
    source_analysis_id: Optional[str] = Field(default=None, alias="sourceAnalysisId", description="Source Part 4.4 analysis execution identifier")
    feature_schema_version: str = Field(default=FEATURE_SCHEMA_VERSION, alias="featureSchemaVersion", description="Semantic version of the feature contract")
    generated_at: str = Field(alias="generatedAt", description="UTC timestamp of generation (ISO 8601)")
    reference_time: str = Field(alias="referenceTime", description="UTC reference clock timestamp used for timing calculations (ISO 8601)")
    missing_fields: List[str] = Field(default_factory=list, alias="missingFields", description="List of expected fields that were missing or null")
    limitations: List[str] = Field(default_factory=list, description="Limitations and caveats associated with the feature vector")

    model_config = ConfigDict(populate_by_name=True)


class EventFeatureVector(BaseModel):
    """Complete, validated, versioned event feature context for downstream Component 3 consumption."""

    feature_id: str = Field(alias="featureId", description="Unique deterministic identifier for this feature context")
    event_features: EventFeatures = Field(alias="eventFeatures", description="Categorical and temporal features of the scheduled event")
    service_features: AffectedServiceFeatures = Field(alias="serviceFeatures", description="Aggregated structural features of affected services and endpoints")
    retrieval_features: RetrievalEvidenceFeatures = Field(alias="retrievalFeatures", description="Retrieval statistics and evidence metrics")
    provenance: FeatureProvenance = Field(description="Audit and lineage metadata")

    model_config = ConfigDict(populate_by_name=True)


class EventFeatureGenerationRequest(BaseModel):
    """Request payload for event context generation and feature engineering."""

    event: Optional[EventAnalysisRequest] = Field(default=None, description="Event context definition (optional if eventId is provided or analysis contains event context)")
    event_id: Optional[str] = Field(default=None, alias="eventId", description="Event identifier to resolve from event management API")
    analysis: Optional[EventAnalysisResponse] = Field(default=None, description="Pre-computed Part 4.4 analysis result (if omitted, triggered on-the-fly)")
    reference_time: Optional[str] = Field(default=None, alias="referenceTime", description="Optional ISO 8601 reference time for deterministic time calculation (defaults to UTC now)")

    model_config = ConfigDict(populate_by_name=True)

    @model_validator(mode="after")
    def validate_request_inputs(self) -> "EventFeatureGenerationRequest":
        if not self.event and not self.event_id and not self.analysis:
            raise ValueError("At least one of 'event', 'eventId', or 'analysis' must be provided.")
        return self

