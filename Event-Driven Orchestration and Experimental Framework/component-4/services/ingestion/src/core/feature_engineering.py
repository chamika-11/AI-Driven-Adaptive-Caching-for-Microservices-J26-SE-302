"""Event Context Generation and Feature Engineering Engine for Part 4.5.

Transforms scheduled business event metadata and Part 4.4 RAG Event Intelligence analysis
into a consistent, strictly validated, versioned feature representation (EventFeatureVector)
for downstream consumption by Component 3 (Adaptive Caching Decision Engine).
"""

from datetime import datetime, timezone
import hashlib
import logging
from typing import Any, Dict, List, Optional, Set, Tuple

from pydantic import ValidationError

from ..config import settings
from ..models.schemas import (
    AffectedEndpointAssessment,
    AffectedServiceFeatures,
    AnalysisStatus,
    EventAnalysisRequest,
    EventAnalysisResponse,
    EventFeatureGenerationRequest,
    EventFeatures,
    EventFeatureVector,
    FEATURE_SCHEMA_VERSION,
    FeatureProvenance,
    ImpactRelevance,
    RetrievalEvidenceFeatures,
    TemporalEventStatus,
)
from ..persistence.repository import BaseDocumentRepository
from .event_intelligence import EventIntelligenceService

logger = logging.getLogger(__name__)


def parse_iso_datetime(dt_str: Optional[str]) -> Optional[datetime]:
    """Parses an ISO 8601 datetime string and normalizes it to UTC timezone-aware datetime."""
    if not dt_str or not str(dt_str).strip():
        return None

    cleaned = str(dt_str).strip()
    try:
        # Handles 'Z' suffix or explicit offsets
        if cleaned.endswith("Z"):
            cleaned = cleaned[:-1] + "+00:00"
        dt = datetime.fromisoformat(cleaned)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except Exception as err:
        raise ValueError(f"Invalid ISO 8601 datetime format for '{dt_str}': {err}")


class FeatureEngineeringService:
    """Extracts, aggregates, and validates event context features and evidence provenance."""

    def __init__(
        self,
        repository: BaseDocumentRepository,
        event_intelligence_service: Optional[EventIntelligenceService] = None,
    ):
        self.repository = repository
        self.event_intelligence_service = event_intelligence_service or EventIntelligenceService(
            repository=repository
        )

    def extract_features(
        self,
        event_req: EventAnalysisRequest,
        analysis_resp: EventAnalysisResponse,
        reference_time: Optional[datetime] = None,
    ) -> EventFeatureVector:
        """Extracts and validates a deterministic EventFeatureVector from event context and Part 4.4 analysis."""
        ref_dt = reference_time or datetime.now(timezone.utc)
        if ref_dt.tzinfo is None:
            ref_dt = ref_dt.replace(tzinfo=timezone.utc)
        else:
            ref_dt = ref_dt.astimezone(timezone.utc)

        missing_fields: List[str] = []
        feature_limitations: List[str] = list(analysis_resp.limitations)

        # ── 1. Event Timing and Temporal Features ─────────────────────────────
        start_dt = parse_iso_datetime(event_req.start_time)
        end_dt = parse_iso_datetime(event_req.end_time)

        if not event_req.start_time:
            missing_fields.append("startTime")
        if not event_req.end_time:
            missing_fields.append("endTime")
        if not event_req.expected_load:
            missing_fields.append("expectedLoad")
        if not event_req.prewarm_window_minutes and event_req.prewarm_window_minutes != 0:
            missing_fields.append("prewarmWindowMinutes")
        if not event_req.description:
            missing_fields.append("description")

        # Invariant check: end time cannot precede start time
        if start_dt and end_dt and end_dt < start_dt:
            raise ValueError(
                f"Invalid event window: endTime '{event_req.end_time}' cannot be earlier than startTime '{event_req.start_time}'."
            )

        event_duration_sec: Optional[float] = None
        if start_dt and end_dt:
            event_duration_sec = round((end_dt - start_dt).total_seconds(), 2)

        temporal_status = TemporalEventStatus.UNSPECIFIED
        time_until_event_sec: Optional[float] = None
        raw_delta_sec: Optional[float] = None

        if start_dt:
            raw_delta = (start_dt - ref_dt).total_seconds()
            raw_delta_sec = round(raw_delta, 2)

            if ref_dt < start_dt:
                temporal_status = TemporalEventStatus.UPCOMING
                time_until_event_sec = round(max(0.0, raw_delta), 2)
            else:
                # Event has reached or passed startTime
                if end_dt and ref_dt >= end_dt:
                    temporal_status = TemporalEventStatus.COMPLETED
                else:
                    temporal_status = TemporalEventStatus.ONGOING
                time_until_event_sec = 0.0
        else:
            feature_limitations.append("Event timing unspecified; timeUntilEventSeconds cannot be calculated.")

        event_context_complete = bool(
            (event_req.event_name or event_req.event_id)
            and event_req.event_type
            and event_req.start_time
            and event_req.end_time
        )

        event_features = EventFeatures(
            eventId=event_req.event_id or analysis_resp.event_id,
            eventName=event_req.event_name,
            eventType=(event_req.event_type or "OTHER").upper().strip(),
            temporalStatus=temporal_status,
            timeUntilEventSeconds=time_until_event_sec,
            rawTimeDeltaSeconds=raw_delta_sec,
            eventDurationSeconds=event_duration_sec,
            expectedLoad=str(event_req.expected_load).upper().strip() if event_req.expected_load else None,
            priority=None,  # EventAnalysisRequest does not pass priority, captured via event context if present
            prewarmWindowMinutes=event_req.prewarm_window_minutes,
            eventContextComplete=event_context_complete,
            generatedAt=ref_dt.isoformat(),
        )

        # ── 2. Affected-Service and Endpoint Features ─────────────────────────
        affected_eps = analysis_resp.affected_endpoints

        # Method counts initialization with standard verbs
        method_counts: Dict[str, int] = {"GET": 0, "POST": 0, "PUT": 0, "DELETE": 0, "PATCH": 0}
        relevance_counts: Dict[str, int] = {"HIGH": 0, "MEDIUM": 0, "LOW": 0}
        distinct_paths: Set[str] = set()
        evidence_complete = True if affected_eps else False

        for ep in affected_eps:
            method_normalized = (ep.method or "GET").upper().strip()
            method_counts[method_normalized] = method_counts.get(method_normalized, 0) + 1

            rel_str = ep.relevance.value if isinstance(ep.relevance, ImpactRelevance) else str(ep.relevance).upper()
            relevance_counts[rel_str] = relevance_counts.get(rel_str, 0) + 1

            if ep.path:
                distinct_paths.add(ep.path.strip().lower())

            if not ep.evidence:
                evidence_complete = False

        affected_services_count = len(set(ep.service_name for ep in affected_eps))

        service_features = AffectedServiceFeatures(
            affectedServiceCount=affected_services_count,
            affectedEndpointCount=len(affected_eps),
            affectedHttpMethodCounts=method_counts,
            affectedEndpointRelevanceCounts=relevance_counts,
            distinctAffectedPathsCount=len(distinct_paths),
            affectedEndpointEvidenceComplete=evidence_complete,
        )

        # ── 3. Retrieval and Evidence Features ────────────────────────────────
        retrieval_evidence_avail = analysis_resp.retrieved_endpoint_count > 0

        # Calculate numerical scores exclusively from verified selected endpoints
        valid_scores = [ep.retrieval_score for ep in affected_eps if ep.retrieval_score is not None]
        mean_score: Optional[float] = None
        max_score: Optional[float] = None

        if valid_scores:
            mean_score = round(sum(valid_scores) / len(valid_scores), 2)
            max_score = round(max(valid_scores), 2)

        retrieval_features = RetrievalEvidenceFeatures(
            retrievedEndpointCount=analysis_resp.retrieved_endpoint_count,
            selectedEndpointCount=len(affected_eps),
            retrievalStrategy=analysis_resp.retrieval_strategy,
            retrievalEvidenceAvailable=retrieval_evidence_avail,
            meanSelectedEndpointRelevanceScore=mean_score,
            maxSelectedEndpointRelevanceScore=max_score,
            analysisStatus=analysis_resp.status.value if isinstance(analysis_resp.status, AnalysisStatus) else str(analysis_resp.status),
            analysisLimitationsCount=len(analysis_resp.limitations),
        )

        # ── 4. Provenance and Lineage ─────────────────────────────────────────
        now_utc = datetime.now(timezone.utc).isoformat()
        ref_iso = ref_dt.isoformat()

        # Deterministic feature_id seed
        hash_seed = f"{analysis_resp.analysis_id}:{event_req.event_id or ''}:{event_features.event_type}:{ref_iso}"
        feature_id = f"feat-{hashlib.sha256(hash_seed.encode('utf-8')).hexdigest()[:16]}"

        provenance = FeatureProvenance(
            sourceEventId=event_req.event_id or analysis_resp.event_id,
            sourceAnalysisId=analysis_resp.analysis_id,
            featureSchemaVersion=FEATURE_SCHEMA_VERSION,
            generatedAt=now_utc,
            referenceTime=ref_iso,
            missingFields=missing_fields,
            limitations=feature_limitations,
        )

        return EventFeatureVector(
            featureId=feature_id,
            eventFeatures=event_features,
            serviceFeatures=service_features,
            retrievalFeatures=retrieval_features,
            provenance=provenance,
        )

    def generate_features(self, request: EventFeatureGenerationRequest) -> EventFeatureVector:
        """Processes request payload, resolves dependencies, and returns validated EventFeatureVector."""
        ref_dt = parse_iso_datetime(request.reference_time) if request.reference_time else datetime.now(timezone.utc)

        # Case 1: Pre-computed Part 4.4 analysis and event context both provided
        if request.analysis and request.event:
            return self.extract_features(request.event, request.analysis, reference_time=ref_dt)

        # Case 2: Pre-computed analysis provided, build event context from it
        if request.analysis and not request.event:
            # Reconstruct EventAnalysisRequest from analysis fields
            reconstructed_event = EventAnalysisRequest(
                eventId=request.analysis.event_id or request.event_id,
                eventName=request.analysis.event_summary,
                eventType="OTHER",
            )
            return self.extract_features(reconstructed_event, request.analysis, reference_time=ref_dt)

        # Case 3: Event provided (or eventId provided), run Part 4.4 analysis dynamically
        event_req: EventAnalysisRequest
        if request.event:
            event_req = request.event
        elif request.event_id:
            event_req = EventAnalysisRequest(eventId=request.event_id)
        else:
            raise ValueError("Unable to generate features: insufficient event context.")

        resolved_event = self.event_intelligence_service.resolve_event_context(event_req)
        analysis_resp = self.event_intelligence_service.analyze_event(resolved_event)

        return self.extract_features(resolved_event, analysis_resp, reference_time=ref_dt)
