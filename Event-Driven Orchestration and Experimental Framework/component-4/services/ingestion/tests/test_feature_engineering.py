"""Automated test suite for Part 4.5 — Event Context Generation and Feature Engineering."""

import copy
from datetime import datetime, timezone
from typing import Tuple
import pytest
from starlette.testclient import TestClient

from src.main import app
from src.core.feature_engineering import FeatureEngineeringService, parse_iso_datetime
from src.core.llm_provider import MockLLMProvider
from src.models.schemas import (
    AffectedEndpointAssessment,
    AnalysisStatus,
    EventAnalysisRequest,
    EventAnalysisResponse,
    EventFeatureGenerationRequest,
    EventFeatureVector,
    FEATURE_SCHEMA_VERSION,
    ImpactRelevance,
    TemporalEventStatus,
)
from src.persistence.repository import InMemoryDocumentRepository


@pytest.fixture
def feature_service(populated_repository, mock_llm):
    """Instantiates FeatureEngineeringService with in-memory repository and mock LLM."""
    return FeatureEngineeringService(repository=populated_repository)


def build_scenario_a_analysis() -> Tuple[EventAnalysisRequest, EventAnalysisResponse]:
    """Constructs the representative examination-results analysis:
    - 3 candidate endpoints retrieved (results-get, results-detail, courses-get)
    - 2 endpoints selected as affected (results-get, results-detail)
    """
    event = EventAnalysisRequest(
        eventId="evt-result-release-001",
        eventName="Semester 1 Final Examination Results Release",
        eventType="RESULT_RELEASE",
        description="Official publication of undergraduate semester 1 examination results and transcripts.",
        expectedLoad="HIGH",
        startTime="2026-11-20T09:00:00+00:00",
        endTime="2026-11-20T17:00:00+00:00",
        prewarmWindowMinutes=30,
        affectedServices=["academic-portal"],
        keywords=["results", "exam", "gpa"],
    )

    affected_eps = [
        AffectedEndpointAssessment(
            endpointId="ep-acad-results-detail",
            documentId="doc-academic-portal",
            serviceName="academic-portal",
            path="/api/results/{studentId}",
            httpMethod="GET",
            relevance=ImpactRelevance.HIGH,
            reason="Delivers individual student semester grades and GPA summary.",
            evidence=["Path: /api/results/{studentId}", "Tag: Examination"],
            retrievalScore=77.58,
        ),
        AffectedEndpointAssessment(
            endpointId="ep-acad-results-all",
            documentId="doc-academic-portal",
            serviceName="academic-portal",
            path="/api/results",
            httpMethod="GET",
            relevance=ImpactRelevance.HIGH,
            reason="Lists batch result release summaries.",
            evidence=["Path: /api/results", "Service: academic-portal"],
            retrievalScore=58.67,
        ),
    ]

    analysis = EventAnalysisResponse(
        analysisId="anlz-results-001",
        eventId="evt-result-release-001",
        status=AnalysisStatus.SUCCESS,
        eventSummary="Semester 1 Final Examination Results Release (RESULT_RELEASE)",
        retrievalStrategy="keyword_weighted_baseline_v1",
        retrievedEndpointCount=3,  # 3 candidate endpoints retrieved
        affectedServices=["academic-portal"],
        affectedEndpoints=affected_eps,  # 2 selected endpoints
        overallExplanation="Assessment grounded in 2 verified examination endpoints out of 3 candidates.",
        limitations=["Third candidate GET /api/courses was determined unrelated."],
        createdAt="2026-10-20T12:00:00+00:00",
    )

    return event, analysis


# ── Test 1 & 2 & 3: Scenario A — Result Release with 3 retrieved vs 2 selected ─


def test_01_scenario_a_examination_results_release(feature_service):
    """Verifies feature generation for Scenario A:
    - 3 retrieved candidate endpoints vs 2 selected endpoints
    - Correct affected service and endpoint counts
    - Mean and max retrieval scores
    """
    event, analysis = build_scenario_a_analysis()
    ref_time = datetime(2026, 11, 20, 8, 0, 0, tzinfo=timezone.utc)  # 1 hour before start

    vector = feature_service.extract_features(event, analysis, reference_time=ref_time)

    assert isinstance(vector, EventFeatureVector)
    assert vector.provenance.feature_schema_version == FEATURE_SCHEMA_VERSION

    # Step 2 verification: distinction between 3 retrieved and 2 selected
    assert vector.retrieval_features.retrieved_endpoint_count == 3
    assert vector.retrieval_features.selected_endpoint_count == 2
    assert vector.service_features.affected_endpoint_count == 2

    # Step 3 verification: affected service count
    assert vector.service_features.affected_service_count == 1
    assert vector.service_features.distinct_affected_paths_count == 2

    # Retrieval scores
    expected_mean = round((77.58 + 58.67) / 2, 2)
    assert vector.retrieval_features.mean_selected_endpoint_relevance_score == expected_mean
    assert vector.retrieval_features.max_selected_endpoint_relevance_score == 77.58


def test_02_http_method_and_relevance_counts(feature_service):
    """Verifies that HTTP methods and qualitative relevance counts are grouped accurately."""
    event, analysis = build_scenario_a_analysis()
    vector = feature_service.extract_features(event, analysis)

    method_counts = vector.service_features.affected_http_method_counts
    assert method_counts.get("GET") == 2
    assert method_counts.get("POST") == 0
    assert method_counts.get("PUT") == 0

    rel_counts = vector.service_features.affected_endpoint_relevance_counts
    assert rel_counts.get("HIGH") == 2
    assert rel_counts.get("MEDIUM") == 0
    assert rel_counts.get("LOW") == 0


def test_03_timing_calculations_with_fixed_reference_clock(feature_service):
    """Verifies deterministic timing calculations with an injectable clock:
    Event starts at 2026-11-20T09:00:00Z and ends at 2026-11-20T17:00:00Z (duration = 28800s).
    Clock: 2026-11-20T07:30:00Z -> exactly 5400 seconds until start.
    """
    event, analysis = build_scenario_a_analysis()
    clock = datetime(2026, 11, 20, 7, 30, 0, tzinfo=timezone.utc)

    vector = feature_service.extract_features(event, analysis, reference_time=clock)

    assert vector.event_features.temporal_status == TemporalEventStatus.UPCOMING
    assert vector.event_features.time_until_event_seconds == 5400.0
    assert vector.event_features.raw_time_delta_seconds == 5400.0
    assert vector.event_features.event_duration_seconds == 28800.0


def test_04_temporal_states_upcoming_ongoing_completed(feature_service):
    """Tests temporal status transitions across upcoming, ongoing, and completed event windows."""
    event, analysis = build_scenario_a_analysis()

    # 1. Upcoming (1 minute before start)
    upcoming_clock = datetime(2026, 11, 20, 8, 59, 0, tzinfo=timezone.utc)
    v_upcoming = feature_service.extract_features(event, analysis, reference_time=upcoming_clock)
    assert v_upcoming.event_features.temporal_status == TemporalEventStatus.UPCOMING
    assert v_upcoming.event_features.time_until_event_seconds == 60.0
    assert v_upcoming.event_features.raw_time_delta_seconds == 60.0

    # 2. Ongoing (midway through event: 12:00:00Z)
    ongoing_clock = datetime(2026, 11, 20, 12, 0, 0, tzinfo=timezone.utc)
    v_ongoing = feature_service.extract_features(event, analysis, reference_time=ongoing_clock)
    assert v_ongoing.event_features.temporal_status == TemporalEventStatus.ONGOING
    assert v_ongoing.event_features.time_until_event_seconds == 0.0
    assert v_ongoing.event_features.raw_time_delta_seconds == -10800.0  # 3 hours past start

    # 3. Completed (after end time: 18:00:00Z)
    completed_clock = datetime(2026, 11, 20, 18, 0, 0, tzinfo=timezone.utc)
    v_completed = feature_service.extract_features(event, analysis, reference_time=completed_clock)
    assert v_completed.event_features.temporal_status == TemporalEventStatus.COMPLETED
    assert v_completed.event_features.time_until_event_seconds == 0.0
    assert v_completed.event_features.raw_time_delta_seconds == -32400.0


def test_05_missing_optional_fields_and_provenance_tracking(feature_service):
    """Verifies that missing optional fields (description, expectedLoad, prewarmWindowMinutes)
    are captured cleanly without fabrication, and tracked in provenance.missingFields.
    """
    event = EventAnalysisRequest(
        eventName="Minimal Ad-hoc Test Event",
        eventType="OTHER",
    )
    analysis = EventAnalysisResponse(
        analysisId="anlz-min-001",
        status=AnalysisStatus.INSUFFICIENT_EVIDENCE,
        eventSummary="Minimal Ad-hoc Test Event",
        retrievalStrategy="keyword_weighted_baseline_v1",
        retrievedEndpointCount=0,
        affectedServices=[],
        affectedEndpoints=[],
        overallExplanation="No endpoints available.",
        limitations=["No retrieved endpoint records."],
        createdAt="2026-10-20T12:00:00+00:00",
    )

    vector = feature_service.extract_features(event, analysis)

    assert vector.event_features.expected_load is None
    assert vector.event_features.prewarm_window_minutes is None
    assert vector.event_features.time_until_event_seconds is None
    assert vector.event_features.event_duration_seconds is None
    assert vector.event_features.temporal_status == TemporalEventStatus.UNSPECIFIED
    assert vector.event_features.event_context_complete is False

    # Check provenance missingFields
    missing = vector.provenance.missing_fields
    assert "startTime" in missing
    assert "endTime" in missing
    assert "expectedLoad" in missing


def test_06_invalid_event_timestamps_raises_value_error(feature_service):
    """Verifies that inconsistent start and end times (endTime < startTime) trigger a clear error."""
    event = EventAnalysisRequest(
        eventName="Inverted Time Event",
        eventType="REGISTRATION",
        startTime="2026-12-05T12:00:00+00:00",
        endTime="2026-12-05T08:00:00+00:00",  # 4 hours earlier than start!
    )
    analysis = EventAnalysisResponse(
        analysisId="anlz-inv-001",
        status=AnalysisStatus.SUCCESS,
        eventSummary="Inverted Time Event",
        retrievalStrategy="keyword_weighted_baseline_v1",
        retrievedEndpointCount=1,
        affectedServices=["service-a"],
        affectedEndpoints=[],
        overallExplanation="Testing invalid window.",
        limitations=[],
        createdAt="2026-10-20T12:00:00+00:00",
    )

    with pytest.raises(ValueError, match="Invalid event window"):
        feature_service.extract_features(event, analysis)


def test_07_empty_affected_endpoints_and_insufficient_evidence(feature_service):
    """Verifies that analyses with status INSUFFICIENT_EVIDENCE and 0 affected endpoints
    produce consistent zero counts and null scores.
    """
    event, _ = build_scenario_a_analysis()
    analysis = EventAnalysisResponse(
        analysisId="anlz-empty-001",
        status=AnalysisStatus.INSUFFICIENT_EVIDENCE,
        eventSummary="Unrelated Event",
        retrievalStrategy="keyword_weighted_baseline_v1",
        retrievedEndpointCount=5,
        affectedServices=[],
        affectedEndpoints=[],
        overallExplanation="No endpoints matched the domain of this event.",
        limitations=["Zero relevant endpoints found in knowledge repository."],
        createdAt="2026-10-20T12:00:00+00:00",
    )

    vector = feature_service.extract_features(event, analysis)

    assert vector.service_features.affected_service_count == 0
    assert vector.service_features.affected_endpoint_count == 0
    assert vector.service_features.distinct_affected_paths_count == 0
    assert vector.service_features.affected_endpoint_evidence_complete is False

    assert vector.retrieval_features.retrieved_endpoint_count == 5
    assert vector.retrieval_features.selected_endpoint_count == 0
    assert vector.retrieval_features.mean_selected_endpoint_relevance_score is None
    assert vector.retrieval_features.max_selected_endpoint_relevance_score is None
    assert vector.retrieval_features.analysis_status == "INSUFFICIENT_EVIDENCE"


def test_08_missing_relevance_scores_and_missing_evidence(feature_service):
    """Verifies that when affected endpoints lack numeric retrieval scores or evidence citations,
    they are handled cleanly without exceptions.
    """
    event, analysis = build_scenario_a_analysis()
    # Mutate affected endpoints to have None retrieval score and empty evidence
    analysis.affected_endpoints[0].retrieval_score = None
    analysis.affected_endpoints[0].evidence = []
    analysis.affected_endpoints[1].retrieval_score = None
    analysis.affected_endpoints[1].evidence = ["Some evidence"]

    vector = feature_service.extract_features(event, analysis)

    assert vector.service_features.affected_endpoint_evidence_complete is False
    assert vector.retrieval_features.mean_selected_endpoint_relevance_score is None
    assert vector.retrieval_features.max_selected_endpoint_relevance_score is None


def test_09_duplicate_endpoint_paths_handled_safely(feature_service):
    """Verifies that multiple HTTP operations on the same path (e.g. GET and POST /api/courses)
    are counted accurately in httpMethodCounts while distinctAffectedPathsCount remains 1.
    """
    event, _ = build_scenario_a_analysis()
    multi_op_endpoints = [
        AffectedEndpointAssessment(
            endpointId="ep-courses-get",
            documentId="doc-courses",
            serviceName="course-service",
            path="/api/courses",
            httpMethod="GET",
            relevance=ImpactRelevance.HIGH,
            reason="Read course catalog",
            evidence=["Path: /api/courses"],
            retrievalScore=80.0,
        ),
        AffectedEndpointAssessment(
            endpointId="ep-courses-post",
            documentId="doc-courses",
            serviceName="course-service",
            path="/api/courses",
            httpMethod="POST",
            relevance=ImpactRelevance.MEDIUM,
            reason="Create course entry",
            evidence=["Path: /api/courses"],
            retrievalScore=60.0,
        ),
    ]

    analysis = EventAnalysisResponse(
        analysisId="anlz-multi-op-001",
        status=AnalysisStatus.SUCCESS,
        eventSummary="Course Registration",
        retrievalStrategy="keyword_weighted_baseline_v1",
        retrievedEndpointCount=2,
        affectedServices=["course-service"],
        affectedEndpoints=multi_op_endpoints,
        overallExplanation="2 operations on course endpoint.",
        limitations=[],
        createdAt="2026-10-20T12:00:00+00:00",
    )

    vector = feature_service.extract_features(event, analysis)

    assert vector.service_features.affected_endpoint_count == 2
    assert vector.service_features.distinct_affected_paths_count == 1  # 1 distinct route path
    assert vector.service_features.affected_http_method_counts["GET"] == 1
    assert vector.service_features.affected_http_method_counts["POST"] == 1


def test_10_unknown_event_types_and_relevance_labels_normalized(feature_service):
    """Verifies that non-standard event types (e.g. 'custom_hackathon') are normalized gracefully."""
    event = EventAnalysisRequest(
        eventName="Annual Hackathon",
        eventType="custom_hackathon_2026",
    )
    analysis = EventAnalysisResponse(
        analysisId="anlz-hack-001",
        status=AnalysisStatus.SUCCESS,
        eventSummary="Hackathon Event",
        retrievalStrategy="keyword_weighted_baseline_v1",
        retrievedEndpointCount=0,
        affectedServices=[],
        affectedEndpoints=[],
        overallExplanation="Hackathon analysis",
        limitations=[],
        createdAt="2026-10-20T12:00:00+00:00",
    )

    vector = feature_service.extract_features(event, analysis)
    assert vector.event_features.event_type == "CUSTOM_HACKATHON_2026"


def test_11_feature_schema_validation_and_versioning(feature_service):
    """Verifies strict feature vector schema compliance and semantic versioning."""
    event, analysis = build_scenario_a_analysis()
    vector = feature_service.extract_features(event, analysis)

    # Validate serializability and schema fields
    dumped = vector.model_dump(by_alias=True)
    assert dumped["provenance"]["featureSchemaVersion"] == "1.0.0"
    assert "featureId" in dumped
    assert "eventFeatures" in dumped
    assert "serviceFeatures" in dumped
    assert "retrievalFeatures" in dumped
    assert "provenance" in dumped


# ── API Route Integration Tests ──────────────────────────────────────────────


def test_12_api_post_event_context_features_success(client, populated_repository):
    """Verifies HTTP POST /api/v1/event-context/features with complete payload."""
    event, analysis = build_scenario_a_analysis()
    payload = {
        "event": event.model_dump(by_alias=True),
        "analysis": analysis.model_dump(by_alias=True),
        "referenceTime": "2026-11-20T08:00:00+00:00",
    }

    resp = client.post("/api/v1/event-context/features", json=payload)
    assert resp.status_code == 200
    data = resp.json()

    assert data["provenance"]["featureSchemaVersion"] == "1.0.0"
    assert data["eventFeatures"]["temporalStatus"] == "UPCOMING"
    assert data["eventFeatures"]["timeUntilEventSeconds"] == 3600.0
    assert data["retrievalFeatures"]["retrievedEndpointCount"] == 3
    assert data["retrievalFeatures"]["selectedEndpointCount"] == 2
    assert data["serviceFeatures"]["affectedEndpointCount"] == 2
    assert data["serviceFeatures"]["affectedHttpMethodCounts"]["GET"] == 2


def test_13_api_alias_route_features_generate(client, populated_repository):
    """Verifies that the alias route /api/v1/features/generate returns identical structure."""
    event, analysis = build_scenario_a_analysis()
    payload = {
        "event": event.model_dump(by_alias=True),
        "analysis": analysis.model_dump(by_alias=True),
    }

    resp = client.post("/api/v1/features/generate", json=payload)
    assert resp.status_code == 200
    data = resp.json()
    assert "featureId" in data
    assert data["provenance"]["featureSchemaVersion"] == "1.0.0"


def test_14_api_empty_request_raises_422(client):
    """Verifies that an empty POST body without event, eventId, or analysis raises 422 Unprocessable Content."""
    resp = client.post("/api/v1/event-context/features", json={})
    assert resp.status_code in (400, 422)


def test_15_api_on_the_fly_analysis_trigger(client, populated_repository, mock_llm):
    """Verifies that when only event context is passed, the service chains Part 4.4 RAG analysis dynamically."""
    payload = {
        "event": {
            "eventName": "Semester 1 Final Examination Result Release",
            "eventType": "RESULT_RELEASE",
            "description": "Annual release of student results.",
            "startTime": "2026-11-20T09:00:00+00:00",
            "endTime": "2026-11-20T17:00:00+00:00",
            "affectedServices": ["academic-portal"],
            "keywords": ["results", "exam"],
            "limit": 5,
        },
        "referenceTime": "2026-11-20T08:00:00+00:00",
    }

    resp = client.post("/api/v1/event-context/features", json=payload)
    assert resp.status_code == 200
    data = resp.json()

    assert data["eventFeatures"]["eventType"] == "RESULT_RELEASE"
    assert data["eventFeatures"]["temporalStatus"] == "UPCOMING"
    assert data["retrievalFeatures"]["selectedEndpointCount"] >= 1
    assert data["provenance"]["sourceAnalysisId"] is not None


def test_16_regression_source_data_immutability(feature_service):
    """Regression test confirming that feature generation does not mutate the source event or analysis."""
    event, analysis = build_scenario_a_analysis()

    event_snapshot = copy.deepcopy(event.model_dump())
    analysis_snapshot = copy.deepcopy(analysis.model_dump())

    # Execute feature extraction
    feature_service.extract_features(event, analysis)

    # Verify source objects remained unmodified
    assert event.model_dump() == event_snapshot
    assert analysis.model_dump() == analysis_snapshot
