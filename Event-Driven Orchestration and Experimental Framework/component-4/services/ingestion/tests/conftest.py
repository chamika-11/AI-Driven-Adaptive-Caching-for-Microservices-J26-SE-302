"""Pytest configuration, fixtures, and TestClient setup."""

from pathlib import Path
import pytest
from fastapi.testclient import TestClient

from src.main import app
from src.persistence.repository import InMemoryDocumentRepository
from src.api.dependencies import get_repository, set_repository

FIXTURES_DIR = Path(__file__).parent / "fixtures"


@pytest.fixture(autouse=True)
def isolated_repository():
    """Provides a fresh isolated InMemoryDocumentRepository for every test."""
    repo = InMemoryDocumentRepository()
    set_repository(repo)
    app.dependency_overrides[get_repository] = lambda: repo
    yield repo
    app.dependency_overrides.clear()


@pytest.fixture
def client():
    """FastAPI TestClient fixture."""
    return TestClient(app)


@pytest.fixture
def load_fixture():
    """Helper function to load fixture files as bytes."""
    def _loader(filename: str) -> bytes:
        filepath = FIXTURES_DIR / filename
        if not filepath.exists():
            raise FileNotFoundError(f"Fixture '{filename}' not found at {filepath}")
        return filepath.read_bytes()
    return _loader


@pytest.fixture
def mock_llm():
    """Provides a fresh MockLLMProvider instance overridden into the FastAPI app."""
    from src.core.llm_provider import MockLLMProvider, get_llm_provider, set_llm_provider
    provider = MockLLMProvider()
    set_llm_provider(provider)
    app.dependency_overrides[get_llm_provider] = lambda: provider
    yield provider
    app.dependency_overrides.pop(get_llm_provider, None)


@pytest.fixture
def populated_repository(isolated_repository):
    """Sets up realistic microservice endpoints for academic examination and registration domains."""
    from src.models.schemas import DocumentMetadata, NormalizedEndpoint

    doc_acad = DocumentMetadata(
        document_id="doc-academic-portal-01",
        service_name="academic-portal",
        title="University Academic Portal API",
        version="1.0.0",
        spec_format="openapi_3",
        spec_version="3.0.0",
        base_urls=["https://academic.example.edu/api"],
    )

    doc_pay = DocumentMetadata(
        document_id="doc-payment-gateway-02",
        service_name="payment-service",
        title="Campus Payment Gateway",
        version="2.0.0",
        spec_format="openapi_3",
        spec_version="3.0.0",
        base_urls=["https://pay.example.edu/api"],
    )

    endpoints = [
        # Results endpoints
        NormalizedEndpoint(
            id="ep-acad-results-get",
            document_id="doc-academic-portal-01",
            service_name="academic-portal",
            path="/api/v1/students/{studentId}/results",
            method="GET",
            operation_id="getStudentSemesterResults",
            summary="Retrieve student semester exam results and GPA",
            description="Returns detailed marks, grades, and semester GPA for student.",
            tags=["Results", "Examinations"],
            extracted_at="2026-10-20T00:00:00Z",
        ),
        NormalizedEndpoint(
            id="ep-acad-results-publish",
            document_id="doc-academic-portal-01",
            service_name="academic-portal",
            path="/api/v1/examinations/results/publish",
            method="POST",
            operation_id="publishOfficialResults",
            summary="Publish official batch examination results",
            description="Administrative trigger to publish processed exam results.",
            tags=["Examinations", "Administration"],
            extracted_at="2026-10-20T00:00:00Z",
        ),
        # Courses / Registration endpoints
        NormalizedEndpoint(
            id="ep-acad-courses-get",
            document_id="doc-academic-portal-01",
            service_name="academic-portal",
            path="/api/v1/courses",
            method="GET",
            operation_id="listOfferedCourses",
            summary="List offered courses for semester registration",
            description="Returns catalog of open courses and available slots.",
            tags=["Courses", "Registration"],
            extracted_at="2026-10-20T00:00:00Z",
        ),
        NormalizedEndpoint(
            id="ep-acad-courses-enroll",
            document_id="doc-academic-portal-01",
            service_name="academic-portal",
            path="/api/v1/courses/enroll",
            method="POST",
            operation_id="enrollCourseModules",
            summary="Enroll student in selected course modules",
            description="Submits course registration selections for semester registration.",
            tags=["Registration", "Enrollment"],
            extracted_at="2026-10-20T00:00:00Z",
        ),
        # Payment endpoints
        NormalizedEndpoint(
            id="ep-pay-invoices-get",
            document_id="doc-payment-gateway-02",
            service_name="payment-service",
            path="/api/v1/payments/invoices",
            method="GET",
            operation_id="listOutstandingInvoices",
            summary="List student tuition and registration fees",
            description="Fetches outstanding balance and payment deadlines.",
            tags=["Payments", "Billing"],
            extracted_at="2026-10-20T00:00:00Z",
        ),
    ]

    isolated_repository.save_document_and_endpoints(doc_acad, endpoints[:4])
    isolated_repository.save_document_and_endpoints(doc_pay, endpoints[4:])
    return isolated_repository

