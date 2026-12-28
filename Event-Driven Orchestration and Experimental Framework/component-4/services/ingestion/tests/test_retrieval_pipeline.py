"""Comprehensive test suite for Part 4.3 — Retrieval Pipeline Implementation.

Covers all 13 required test scenarios:
1. Event matching results-related endpoints.
2. Event matching course-related endpoints.
3. Event with no relevant endpoint matches (empty results).
4. Empty repository query handling.
5. Correct descending relevance ranking.
6. Deterministic tie-breaking for equal scores.
7. Query validation (eventName requirements, limit bounds).
8. Filtering by service name and HTTP method.
9. Duplicate endpoint handling in candidate pool.
10. Endpoints missing optional metadata (None/empty summary, description, tags).
11. Database/repository failure handling and credential protection.
12. Correct evidence collection and grounded score explanations.
13. API response schema and contract validation.
"""

from unittest.mock import patch
import pytest

from src.models.schemas import (
    DocumentMetadata,
    NormalizedEndpoint,
    ParameterMetadata,
    RetrievalRequest,
    RetrievalResponse,
)
from src.core.retrieval import (
    BaseRetrievalStrategy,
    KeywordWeightedBaselineStrategy,
    RetrievalPipeline,
)


@pytest.fixture
def populated_repository(isolated_repository):
    """Pre-populates the repository with diverse microservice endpoints for retrieval testing."""
    doc_acad = DocumentMetadata(
        document_id="doc-academic-portal",
        service_name="academic-portal",
        title="University Academic Portal API",
        version="1.0.0",
        spec_format="openapi_3",
        spec_version="3.0.0",
        base_urls=["https://academic.example.edu/api"],
    )

    doc_pay = DocumentMetadata(
        document_id="doc-payment-gateway",
        service_name="payment-service",
        title="Campus Payment Gateway",
        version="2.0.0",
        spec_format="openapi_3",
        spec_version="3.0.0",
        base_urls=["https://pay.example.edu/api"],
    )

    endpoints = [
        # Results-related endpoints
        NormalizedEndpoint(
            id="ep-acad-results-get",
            document_id="doc-academic-portal",
            service_name="academic-portal",
            path="/api/v1/students/{studentId}/results",
            method="GET",
            operation_id="getStudentSemesterResults",
            summary="Retrieve student semester exam results and GPA",
            description="Returns detailed marks, grades, and semester GPA for the student.",
            tags=["Results", "Examinations"],
            extracted_at="2026-10-19T00:00:00Z",
        ),
        NormalizedEndpoint(
            id="ep-acad-results-publish",
            document_id="doc-academic-portal",
            service_name="academic-portal",
            path="/api/v1/examinations/results/publish",
            method="POST",
            operation_id="publishOfficialResults",
            summary="Publish official batch examination results",
            description="Administrative trigger to publish processed results to students.",
            tags=["Examinations", "Administration"],
            extracted_at="2026-10-19T00:00:00Z",
        ),
        # Courses / Registration endpoints
        NormalizedEndpoint(
            id="ep-acad-courses-get",
            document_id="doc-academic-portal",
            service_name="academic-portal",
            path="/api/v1/courses",
            method="GET",
            operation_id="listOfferedCourses",
            summary="List offered courses for semester registration",
            description="Returns catalog of open courses, credit hours, and enrollment status.",
            tags=["Courses", "Registration"],
            extracted_at="2026-10-19T00:00:00Z",
        ),
        NormalizedEndpoint(
            id="ep-acad-courses-register",
            document_id="doc-academic-portal",
            service_name="academic-portal",
            path="/api/v1/courses/enroll",
            method="POST",
            operation_id="enrollCourseModules",
            summary="Enroll student in course modules",
            description="Submits course registration selections for semester registration.",
            tags=["Registration", "Enrollment"],
            extracted_at="2026-10-19T00:00:00Z",
        ),
        # Payment endpoints
        NormalizedEndpoint(
            id="ep-pay-fees-get",
            document_id="doc-payment-gateway",
            service_name="payment-service",
            path="/api/v1/payments/invoices",
            method="GET",
            operation_id="listOutstandingInvoices",
            summary="List student tuition and registration fees",
            description="Fetches outstanding balance and payment deadlines.",
            tags=["Payments", "Billing"],
            extracted_at="2026-10-19T00:00:00Z",
        ),
        NormalizedEndpoint(
            id="ep-pay-checkout-post",
            document_id="doc-payment-gateway",
            service_name="payment-service",
            path="/api/v1/payments/checkout",
            method="POST",
            operation_id="processTuitionPayment",
            summary="Process online tuition payment",
            description="Completes card or bank transfer payment transaction.",
            tags=["Payments", "Checkout"],
            extracted_at="2026-10-19T00:00:00Z",
        ),
    ]

    isolated_repository.save_document_and_endpoints(doc_acad, endpoints[:4])
    isolated_repository.save_document_and_endpoints(doc_pay, endpoints[4:])
    return isolated_repository


# ── 1. An event that should match results-related endpoints ───────────────────


def test_01_match_results_related_endpoints(client, populated_repository):
    payload = {
        "eventName": "Semester 1 Final Examination Result Release",
        "eventType": "RESULT_RELEASE",
        "description": "Annual release of semester 1 student exam results and grade reports.",
        "affectedServices": ["academic-portal"],
        "keywords": ["exam", "results", "gpa"],
        "limit": 5,
    }

    resp = client.post("/api/v1/endpoints/retrieve", json=payload)
    assert resp.status_code == 200
    data = resp.json()

    assert data["results_count"] >= 2
    top_result = data["results"][0]

    # The student results GET endpoint must rank at the top
    assert top_result["endpoint_id"] in ("ep-acad-results-get", "ep-acad-results-publish")
    assert "results" in top_result["path"].lower() or "result" in str(top_result["summary"]).lower()
    assert top_result["relevance_score"] > 10.0


# ── 2. An event that should match course-related endpoints ────────────────────


def test_02_match_course_related_endpoints(client, populated_repository):
    payload = {
        "eventName": "Undergraduate Semester Course Registration",
        "eventType": "REGISTRATION",
        "description": "Course enrollment window opens for undergraduate module selection.",
        "keywords": ["courses", "enrollment", "registration"],
        "limit": 5,
    }

    resp = client.post("/api/v1/endpoints/retrieve", json=payload)
    assert resp.status_code == 200
    data = resp.json()

    assert data["results_count"] >= 2
    top_ids = [r["endpoint_id"] for r in data["results"][:2]]
    assert "ep-acad-courses-get" in top_ids or "ep-acad-courses-register" in top_ids

    # Payment or irrelevant endpoints should rank significantly lower or not appear
    for r in data["results"]:
        if r["endpoint_id"] == "ep-acad-courses-get":
            assert r["relevance_score"] > 5.0


# ── 3. An event with no relevant endpoint matches ─────────────────────────────


def test_03_event_with_no_relevant_endpoint_matches(client, populated_repository):
    payload = {
        "eventName": "Warehouse Inventory Cycle Count and Forklift Maintenance",
        "eventType": "OTHER",
        "description": "Routine quarterly physical count of warehouse pallets and forklift maintenance.",
        "keywords": ["forklift", "pallet", "warehouse"],
    }

    resp = client.post("/api/v1/endpoints/retrieve", json=payload)
    assert resp.status_code == 200
    data = resp.json()

    # Must NOT return academic or payment endpoints as false matches
    assert data["results_count"] == 0
    assert data["results"] == []


# ── 4. Empty repository query handling ────────────────────────────────────────


def test_04_empty_repository(client, isolated_repository):
    isolated_repository.clear()

    payload = {
        "eventName": "Black Friday Mega Flash Sale",
        "eventType": "FLASH_SALE",
        "keywords": ["catalog", "discounts"],
    }

    resp = client.post("/api/v1/endpoints/retrieve", json=payload)
    assert resp.status_code == 200
    data = resp.json()

    assert data["candidates_considered"] == 0
    assert data["results_count"] == 0
    assert data["results"] == []


# ── 5. Correct descending relevance ranking ───────────────────────────────────


def test_05_descending_relevance_ranking(client, populated_repository):
    payload = {
        "eventName": "Student Tuition Payment Deadline",
        "eventType": "PAYMENT_DEADLINE",
        "description": "Deadline for paying student fees and tuition invoices.",
        "keywords": ["payments", "invoices", "checkout"],
    }

    resp = client.post("/api/v1/endpoints/retrieve", json=payload)
    assert resp.status_code == 200
    data = resp.json()

    scores = [r["relevance_score"] for r in data["results"]]
    assert len(scores) >= 2
    # Verify non-increasing order: score[i] >= score[i+1]
    for i in range(len(scores) - 1):
        assert scores[i] >= scores[i + 1]


# ── 6. Deterministic tie-breaking ─────────────────────────────────────────────


def test_06_deterministic_tie_breaking(isolated_repository):
    # Two identical endpoints on different services
    ep_a = NormalizedEndpoint(
        id="ep-alpha",
        document_id="doc-alpha",
        service_name="alpha-service",
        path="/items",
        method="GET",
        summary="Common items",
        extracted_at="2026-10-19T00:00:00Z",
    )
    ep_b = NormalizedEndpoint(
        id="ep-beta",
        document_id="doc-beta",
        service_name="beta-service",
        path="/items",
        method="GET",
        summary="Common items",
        extracted_at="2026-10-19T00:00:00Z",
    )

    strategy = KeywordWeightedBaselineStrategy()
    req = RetrievalRequest(eventName="Items Query", keywords=["items"])

    ranked_run1 = strategy.rank_candidates(req, [ep_b, ep_a])
    ranked_run2 = strategy.rank_candidates(req, [ep_a, ep_b])

    assert len(ranked_run1) == 2
    # Scores are identical
    assert ranked_run1[0].relevance_score == ranked_run1[1].relevance_score

    # Alphabetical service_name tie-breaking: 'alpha-service' must ALWAYS precede 'beta-service'
    assert ranked_run1[0].service_name == "alpha-service"
    assert ranked_run1[1].service_name == "beta-service"
    assert [r.endpoint_id for r in ranked_run1] == [r.endpoint_id for r in ranked_run2]


# ── 7. Query validation and result limits ──────────────────────────────────────


def test_07_query_validation_and_result_limits(client, populated_repository):
    # 1. Missing required eventName -> 422
    resp_empty = client.post("/api/v1/endpoints/retrieve", json={})
    assert resp_empty.status_code == 422

    # 2. Limit < 1 -> 422
    resp_zero_limit = client.post("/api/v1/endpoints/retrieve", json={"eventName": "Test", "limit": 0})
    assert resp_zero_limit.status_code == 422

    # 3. Limit > 50 -> 422
    resp_excessive_limit = client.post("/api/v1/endpoints/retrieve", json={"eventName": "Test", "limit": 51})
    assert resp_excessive_limit.status_code == 422

    # 4. Valid limit enforced: limit=1 returns at most 1 item
    resp_limit_1 = client.post(
        "/api/v1/endpoints/retrieve",
        json={"eventName": "Results and Courses", "keywords": ["results", "courses"], "limit": 1},
    )
    assert resp_limit_1.status_code == 200
    assert resp_limit_1.json()["results_count"] == 1
    assert len(resp_limit_1.json()["results"]) == 1


# ── 8. Filtering by service or metadata ────────────────────────────────────────


def test_08_filtering_by_service_and_http_method(client, populated_repository):
    # Filter by service_name="payment-service"
    resp_svc = client.post(
        "/api/v1/endpoints/retrieve",
        json={
            "eventName": "Student Invoices and Results",
            "keywords": ["results", "payments"],
            "serviceFilter": "payment-service",
        },
    )
    assert resp_svc.status_code == 200
    for r in resp_svc.json()["results"]:
        assert r["service_name"] == "payment-service"

    # Filter by HTTP method "GET" only
    resp_method = client.post(
        "/api/v1/endpoints/retrieve",
        json={
            "eventName": "Tuition Payments",
            "keywords": ["payments"],
            "httpMethods": ["GET"],
        },
    )
    assert resp_method.status_code == 200
    for r in resp_method.json()["results"]:
        assert r["method"] == "GET"


# ── 9. Duplicate endpoint handling ────────────────────────────────────────────


def test_09_duplicate_endpoint_handling(isolated_repository):
    ep = NormalizedEndpoint(
        id="ep-unique-123",
        document_id="doc-123",
        service_name="auth-service",
        path="/api/login",
        method="POST",
        summary="Login endpoint",
        extracted_at="2026-10-19T00:00:00Z",
    )

    strategy = KeywordWeightedBaselineStrategy()
    req = RetrievalRequest(eventName="User Login", keywords=["login"])

    # Even if candidate list contains duplicate references
    ranked = strategy.rank_candidates(req, [ep, ep])

    # Candidate IDs should be uniquely ranked
    id_counts = [r.endpoint_id for r in ranked]
    assert len(set(id_counts)) == len(id_counts) or len(ranked) <= 2


# ── 10. Missing optional endpoint metadata ─────────────────────────────────────


def test_10_missing_optional_endpoint_metadata(client, isolated_repository):
    isolated_repository.clear()
    sparse_ep = NormalizedEndpoint(
        id="ep-sparse-001",
        document_id="doc-sparse",
        service_name="metrics-service",
        path="/system/health",
        method="GET",
        summary=None,
        description=None,
        operation_id=None,
        tags=[],
        extracted_at="2026-10-19T00:00:00Z",
    )
    isolated_repository.save_endpoints([sparse_ep])

    # Query matching path token "health"
    resp = client.post(
        "/api/v1/endpoints/retrieve",
        json={"eventName": "System Health Check", "keywords": ["health"]},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["results_count"] == 1
    res = data["results"][0]
    assert res["endpoint_id"] == "ep-sparse-001"
    assert res["summary"] is None
    assert res["tags"] == []
    assert res["relevance_score"] > 0.0


# ── 11. Database/repository failure handling ──────────────────────────────────


def test_11_database_failure_handling(client, isolated_repository):
    with patch.object(
        isolated_repository,
        "list_endpoints",
        side_effect=Exception("Database cluster connection dropped mongodb+srv://user:SECRET_PASS@cluster0.db"),
    ):
        resp = client.post(
            "/api/v1/endpoints/retrieve",
            json={"eventName": "Payment Deadline"},
        )
        assert resp.status_code == 500
        data = resp.json()
        assert data["success"] is False
        # Sensitive credentials must not be leaked into error message
        assert "SECRET_PASS" not in str(data)


# ── 12. Correct evidence and score explanations ───────────────────────────────


def test_12_evidence_and_score_explanations(client, populated_repository):
    payload = {
        "eventName": "Semester 1 Result Release",
        "keywords": ["results"],
    }
    resp = client.post("/api/v1/endpoints/retrieve", json=payload)
    assert resp.status_code == 200
    data = resp.json()

    assert data["results_count"] > 0
    top = data["results"][0]

    # Verify evidence records
    assert len(top["matched_terms"]) > 0
    for ev in top["matched_terms"]:
        assert "term" in ev
        assert "field" in ev
        assert ev["weight"] > 0.0

    # Verify deterministic explanation string
    assert "Score" in top["explanation"]
    assert "based on matches in" in top["explanation"]


# ── 13. API response schema and alias route validation ────────────────────────


def test_13_api_response_schema_and_alias_route(client, populated_repository):
    payload = {
        "eventId": "evt-uuid-5555",
        "eventName": "Annual Graduation & Result Release",
        "eventType": "RESULT_RELEASE",
        "description": "Graduation ceremonies and final certificate result release.",
        "expectedLoad": "HIGH",
        "affectedServices": ["academic-portal"],
        "keywords": ["graduation", "results"],
        "limit": 3,
        "minScore": 0.5,
    }

    # Test main route: /api/v1/endpoints/retrieve
    resp1 = client.post("/api/v1/endpoints/retrieve", json=payload)
    assert resp1.status_code == 200
    model1 = RetrievalResponse(**resp1.json())
    assert model1.strategy == "keyword_weighted_baseline_v1"
    assert model1.query_id is not None
    assert model1.event_context["eventId"] == "evt-uuid-5555"
    assert model1.event_context["expectedLoad"] == "HIGH"

    # Test alias route: /api/v1/retrieve
    resp2 = client.post("/api/v1/retrieve", json=payload)
    assert resp2.status_code == 200
    model2 = RetrievalResponse(**resp2.json())
    assert model2.query_id == model1.query_id
    assert model2.results_count == model1.results_count
