"""Comprehensive test suite for Part 4.2 — API Knowledge Repository.

Covers all 16 required test scenarios:
1. Saving document metadata and endpoint records.
2. Retrieving a document by ID.
3. Listing documents with bounded pagination.
4. Retrieving endpoints for a document.
5. Listing and filtering endpoint records.
6. Handling documents with zero endpoints.
7. Duplicate ingestion of unchanged content.
8. Re-ingestion of changed content with documented update strategy.
9. Preventing duplicate endpoints during repeated or concurrent ingestion.
10. Ensuring GET and POST operations on the same path remain distinct.
11. Referential integrity between documents and endpoints (cascading delete).
12. Consistency and atomic rollback when a persistence operation fails.
13. Invalid document IDs and missing records (404 error responses).
14. Database connection failures and safe error responses.
15. Correct index creation and repository initialization.
16. Safe test database selection and cleanup.
"""

from concurrent.futures import ThreadPoolExecutor
import io
import json
from unittest.mock import MagicMock, patch
import pytest

from src.config import settings
from src.core.normalizer import EndpointNormalizer
from src.models.schemas import (
    DocumentMetadata,
    NormalizedEndpoint,
    ParameterMetadata,
    ResponseMetadata,
)
from src.persistence.repository import (
    InMemoryDocumentRepository,
    MongoDocumentRepository,
)


# ── 1. Saving document metadata and endpoint records ──────────────────────────


def test_01_save_document_and_endpoints(isolated_repository):
    doc = DocumentMetadata(
        document_id="doc-abc-123",
        document_name="User Auth Service",
        service_name="auth-service",
        title="User Authentication API",
        version="2.1.0",
        description="Handles user logins and tokens",
        spec_format="openapi_3",
        spec_version="3.0.3",
        base_urls=["https://auth.example.com/v2"],
        filename="auth.json",
        file_size_bytes=4096,
        content_hash="hash-12345",
    )

    ep1 = NormalizedEndpoint(
        id="ep-auth-login",
        document_id="doc-abc-123",
        service_name="auth-service",
        path="/api/login",
        method="POST",
        summary="User Login",
        tags=["Authentication"],
        extracted_at="2026-10-19T00:00:00Z",
        parameters=[
            ParameterMetadata(name="X-Client-Id", location="header", required=True)
        ],
        responses=[
            ResponseMetadata(status_code="200", description="Login success")
        ],
    )

    saved_doc, count = isolated_repository.save_document_and_endpoints(doc, [ep1])

    assert saved_doc.document_id == "doc-abc-123"
    assert saved_doc.endpoint_count == 1
    assert saved_doc.created_at is not None
    assert count == 1

    retrieved = isolated_repository.get_document("doc-abc-123")
    assert retrieved is not None
    assert retrieved.title == "User Authentication API"
    assert retrieved.endpoint_count == 1
    assert retrieved.content_hash == "hash-12345"


# ── 2. Retrieving a document by ID ────────────────────────────────────────────


def test_02_retrieve_document_by_id(client, load_fixture):
    content = load_fixture("valid_openapi3.json")
    resp = client.post(
        "/api/v1/ingest",
        files={"file": ("orders.json", io.BytesIO(content), "application/json")},
    )
    assert resp.status_code == 201
    doc_id = resp.json()["document"]["document_id"]

    get_resp = client.get(f"/api/v1/documents/{doc_id}")
    assert get_resp.status_code == 200
    retrieved = get_resp.json()
    assert retrieved["document_id"] == doc_id
    assert retrieved["title"] == "Order Management Service"
    assert retrieved["endpoint_count"] == 4
    assert retrieved["content_hash"] == doc_id


# ── 3. Listing documents with pagination ──────────────────────────────────────


def test_03_list_documents_with_pagination(client, load_fixture):
    # Ingest 3 distinct specifications
    client.post(
        "/api/v1/ingest",
        files={"file": ("orders.json", io.BytesIO(load_fixture("valid_openapi3.json")), "application/json")},
    )
    client.post(
        "/api/v1/ingest",
        files={"file": ("payments.yaml", io.BytesIO(load_fixture("valid_openapi3.yaml")), "application/x-yaml")},
    )
    client.post(
        "/api/v1/ingest",
        files={"file": ("inventory.json", io.BytesIO(load_fixture("valid_swagger2.json")), "application/json")},
    )

    # Page 1, limit 2
    resp1 = client.get("/api/v1/documents?page=1&limit=2")
    assert resp1.status_code == 200
    docs1 = resp1.json()
    assert len(docs1) == 2
    assert resp1.headers["X-Total-Count"] == "3"
    assert resp1.headers["X-Page"] == "1"
    assert resp1.headers["X-Limit"] == "2"
    assert resp1.headers["X-Total-Pages"] == "2"

    # Page 2, limit 2
    resp2 = client.get("/api/v1/documents?page=2&limit=2")
    assert resp2.status_code == 200
    docs2 = resp2.json()
    assert len(docs2) == 1


# ── 4. Retrieving endpoints for a document ────────────────────────────────────


def test_04_retrieve_endpoints_for_document(client, load_fixture):
    resp = client.post(
        "/api/v1/ingest",
        files={"file": ("orders.json", io.BytesIO(load_fixture("valid_openapi3.json")), "application/json")},
    )
    doc_id = resp.json()["document"]["document_id"]

    # All endpoints for document
    ep_resp = client.get(f"/api/v1/documents/{doc_id}/endpoints")
    assert ep_resp.status_code == 200
    endpoints = ep_resp.json()
    assert len(endpoints) == 4
    assert ep_resp.headers["X-Total-Count"] == "4"

    # Filter endpoints by method=POST
    post_resp = client.get(f"/api/v1/documents/{doc_id}/endpoints?method=POST")
    assert post_resp.status_code == 200
    posts = post_resp.json()
    assert len(posts) == 1
    assert posts[0]["method"] == "POST"

    # Filter by tag
    tag_resp = client.get(f"/api/v1/documents/{doc_id}/endpoints?tag=Orders")
    assert tag_resp.status_code == 200
    tagged = tag_resp.json()
    assert len(tagged) == 4


# ── 5. Listing and filtering endpoint records across services ─────────────────


def test_05_list_and_filter_endpoints(client, load_fixture):
    client.post(
        "/api/v1/ingest",
        files={"file": ("orders.json", io.BytesIO(load_fixture("valid_openapi3.json")), "application/json")},
    )
    client.post(
        "/api/v1/ingest",
        files={"file": ("payments.yaml", io.BytesIO(load_fixture("valid_openapi3.yaml")), "application/x-yaml")},
    )

    # Filter by service_name
    svc_resp = client.get("/api/v1/endpoints?service_name=payment-gateway-service")
    assert svc_resp.status_code == 200
    svc_eps = svc_resp.json()
    assert len(svc_eps) == 2

    # Filter by HTTP method GET
    get_resp = client.get("/api/v1/endpoints?method=GET")
    assert get_resp.status_code == 200
    get_eps = get_resp.json()
    assert all(ep["method"] == "GET" for ep in get_eps)

    # Filter by exact path
    path_resp = client.get("/api/v1/endpoints?path=/orders")
    assert path_resp.status_code == 200
    path_eps = path_resp.json()
    assert len(path_eps) == 2  # GET and POST on /orders

    # Test single endpoint retrieval by ID
    single_id = path_eps[0]["id"]
    single_resp = client.get(f"/api/v1/endpoints/{single_id}")
    assert single_resp.status_code == 200
    assert single_resp.json()["id"] == single_id


# ── 6. Handling documents with zero endpoints ─────────────────────────────────


def test_06_document_with_zero_endpoints(client):
    empty_spec = {
        "openapi": "3.0.0",
        "info": {
            "title": "Empty Gateway Service",
            "version": "1.0.0",
            "description": "A service with no exposed routes yet",
        },
        "paths": {},
    }
    raw = json.dumps(empty_spec).encode("utf-8")
    resp = client.post(
        "/api/v1/ingest",
        files={"file": ("empty.json", io.BytesIO(raw), "application/json")},
    )
    assert resp.status_code == 201
    data = resp.json()
    assert data["success"] is True
    assert data["endpoints_count"] == 0
    assert len(data["warnings"]) >= 1
    assert "zero HTTP operations" in data["warnings"][0]

    doc_id = data["document"]["document_id"]
    doc_resp = client.get(f"/api/v1/documents/{doc_id}")
    assert doc_resp.status_code == 200
    assert doc_resp.json()["endpoint_count"] == 0


# ── 7. Duplicate ingestion of unchanged content ───────────────────────────────


def test_07_duplicate_ingestion_unchanged_content(client, load_fixture):
    content = load_fixture("valid_openapi3.json")

    # First ingestion
    resp1 = client.post(
        "/api/v1/ingest",
        files={"file": ("orders.json", io.BytesIO(content), "application/json")},
    )
    assert resp1.status_code == 201
    data1 = resp1.json()
    assert data1["is_duplicate"] is False
    doc_id1 = data1["document"]["document_id"]

    # Second ingestion of identical content
    resp2 = client.post(
        "/api/v1/ingest",
        files={"file": ("orders.json", io.BytesIO(content), "application/json")},
    )
    assert resp2.status_code == 201
    data2 = resp2.json()
    assert data2["is_duplicate"] is True
    assert data2["document"]["document_id"] == doc_id1
    assert "Existing record returned without duplication" in data2["message"]

    # Total documents stored remains exactly 1
    docs = client.get("/api/v1/documents").json()
    assert len(docs) == 1

    # Total endpoints stored remains exactly 4
    endpoints = client.get("/api/v1/endpoints").json()
    assert len(endpoints) == 4


# ── 8. Re-ingestion of changed content (update strategy) ──────────────────────


def test_08_reingestion_changed_content_update_strategy(client):
    spec_v1 = {
        "openapi": "3.0.0",
        "info": {"title": "Cart Service", "version": "1.0.0"},
        "paths": {
            "/cart": {
                "get": {"summary": "Get Cart", "responses": {"200": {"description": "OK"}}},
                "post": {"summary": "Create Cart", "responses": {"201": {"description": "Created"}}},
            }
        },
    }
    raw_v1 = json.dumps(spec_v1).encode("utf-8")
    resp1 = client.post(
        "/api/v1/ingest",
        files={"file": ("cart_v1.json", io.BytesIO(raw_v1), "application/json")},
    )
    assert resp1.status_code == 201
    assert resp1.json()["endpoints_count"] == 2

    # Changed version: removed POST /cart, added DELETE /cart and GET /cart/items
    spec_v2 = {
        "openapi": "3.0.0",
        "info": {"title": "Cart Service", "version": "2.0.0"},
        "paths": {
            "/cart": {
                "get": {"summary": "Get Cart", "responses": {"200": {"description": "OK"}}},
                "delete": {"summary": "Clear Cart", "responses": {"204": {"description": "No Content"}}},
            },
            "/cart/items": {
                "get": {"summary": "List Items", "responses": {"200": {"description": "OK"}}},
            },
        },
    }
    raw_v2 = json.dumps(spec_v2).encode("utf-8")
    resp2 = client.post(
        "/api/v1/ingest?replace_existing=true",
        files={"file": ("cart_v2.json", io.BytesIO(raw_v2), "application/json")},
    )
    assert resp2.status_code == 201
    assert resp2.json()["endpoints_count"] == 3

    # Verify that the old POST /cart endpoint does NOT remain active
    endpoints = client.get("/api/v1/endpoints?service_name=cart-service").json()
    assert len(endpoints) == 3
    methods = [ep["method"] for ep in endpoints]
    assert "POST" not in methods
    assert "DELETE" in methods
    assert "GET" in methods

    # Only 1 document for Cart Service remains active
    docs = client.get("/api/v1/documents?service_name=cart-service").json()
    assert len(docs) == 1
    assert docs[0]["version"] == "2.0.0"


# ── 9. Preventing duplicate endpoints during concurrent ingestion ─────────────


def test_09_prevent_duplicates_concurrent_ingestion(client, load_fixture):
    content = load_fixture("valid_openapi3.json")

    def _ingest():
        return client.post(
            "/api/v1/ingest",
            files={"file": ("orders.json", io.BytesIO(content), "application/json")},
        )

    # Concurrently execute 5 ingestion calls with identical content
    with ThreadPoolExecutor(max_workers=5) as executor:
        results = list(executor.map(lambda _: _ingest(), range(5)))

    for r in results:
        assert r.status_code == 201

    # Ensure exactly 1 document and 4 endpoints exist
    docs = client.get("/api/v1/documents").json()
    assert len(docs) == 1

    endpoints = client.get("/api/v1/endpoints").json()
    assert len(endpoints) == 4


# ── 10. Distinct HTTP methods on same path ────────────────────────────────────


def test_10_distinct_http_methods_same_path(isolated_repository):
    doc_id = "doc-crud-123"
    path = "/api/v1/resource"

    get_id = EndpointNormalizer.generate_endpoint_id(doc_id, "GET", path)
    post_id = EndpointNormalizer.generate_endpoint_id(doc_id, "POST", path)
    put_id = EndpointNormalizer.generate_endpoint_id(doc_id, "PUT", path)
    delete_id = EndpointNormalizer.generate_endpoint_id(doc_id, "DELETE", path)

    # All generated IDs for different methods on the same path MUST be distinct
    id_set = {get_id, post_id, put_id, delete_id}
    assert len(id_set) == 4

    ep_get = NormalizedEndpoint(
        id=get_id,
        document_id=doc_id,
        service_name="resource-service",
        path=path,
        method="GET",
        extracted_at="2026-10-19T00:00:00Z",
    )
    ep_post = NormalizedEndpoint(
        id=post_id,
        document_id=doc_id,
        service_name="resource-service",
        path=path,
        method="POST",
        extracted_at="2026-10-19T00:00:00Z",
    )

    isolated_repository.save_endpoints([ep_get, ep_post])

    retrieved = isolated_repository.list_endpoints(service_name="resource-service")
    assert len(retrieved) == 2
    methods = {ep.method for ep in retrieved}
    assert methods == {"GET", "POST"}


# ── 11. Referential integrity between documents and endpoints ─────────────────


def test_11_referential_integrity_cascading_delete(client, load_fixture):
    resp = client.post(
        "/api/v1/ingest",
        files={"file": ("orders.json", io.BytesIO(load_fixture("valid_openapi3.json")), "application/json")},
    )
    doc_id = resp.json()["document"]["document_id"]

    # Delete document
    del_resp = client.delete(f"/api/v1/documents/{doc_id}")
    assert del_resp.status_code == 200
    data = del_resp.json()
    assert data["success"] is True
    assert data["deleted_endpoints_count"] == 4

    # Document should no longer be found
    assert client.get(f"/api/v1/documents/{doc_id}").status_code == 404

    # Endpoints belonging to that document should no longer exist
    assert len(client.get("/api/v1/endpoints").json()) == 0


# ── 12. Consistency and atomic rollback when persistence fails ────────────────


def test_12_atomic_rollback_on_persistence_failure(isolated_repository):
    doc = DocumentMetadata(
        document_id="doc-rollback-test",
        service_name="test-service",
        title="Rollback Test API",
        version="1.0.0",
        spec_format="openapi_3",
        spec_version="3.0.0",
    )

    # Initial state
    assert len(isolated_repository.list_documents()) == 0

    # Inject an intentional error during endpoint saving
    with patch.object(isolated_repository, "save_endpoints", side_effect=RuntimeError("Disk failure during endpoints save")):
        with pytest.raises(RuntimeError, match="Disk failure"):
            isolated_repository.save_document_and_endpoints(
                document=doc,
                endpoints=[
                    NormalizedEndpoint(
                        id="ep-fail",
                        document_id="doc-rollback-test",
                        service_name="test-service",
                        path="/fail",
                        method="GET",
                        extracted_at="2026-10-19T00:00:00Z",
                    )
                ],
            )

    # Verify rollback: document state was not left partially committed
    assert isolated_repository.get_document("doc-rollback-test") is None
    assert len(isolated_repository.list_documents()) == 0
    assert len(isolated_repository.list_endpoints()) == 0


# ── 13. Invalid document IDs and missing records (404 responses) ──────────────


def test_13_invalid_document_ids_return_404(client):
    # Non-existent document
    resp = client.get("/api/v1/documents/non_existent_doc_id_999")
    assert resp.status_code == 404
    assert "not found" in resp.json()["message"].lower()

    # Endpoints for non-existent document
    resp2 = client.get("/api/v1/documents/non_existent_doc_id_999/endpoints")
    assert resp2.status_code == 404

    # Delete non-existent document
    resp3 = client.delete("/api/v1/documents/non_existent_doc_id_999")
    assert resp3.status_code == 404

    # Non-existent endpoint
    resp4 = client.get("/api/v1/endpoints/non_existent_endpoint_id")
    assert resp4.status_code == 404


# ── 14. Database connection failures and safe error responses ──────────────────


def test_14_database_connection_failure_and_safe_error_handling(client, isolated_repository):
    # Test health check when MongoDB is disconnected
    health_resp = client.get("/api/health")
    assert health_resp.status_code == 200
    health_data = health_resp.json()
    assert health_data["status"] == "healthy"
    assert health_data["mongodb_connected"] is False

    # Simulate persistence exception on ingest and verify sanitized 500 without leaking credentials
    with patch.object(
        isolated_repository,
        "save_document_and_endpoints",
        side_effect=Exception("Connection refused to mongodb+srv://admin:SECRET_PASSWORD@atlas.db"),
    ):
        valid_spec = {
            "openapi": "3.0.0",
            "info": {"title": "Test Error", "version": "1.0.0"},
            "paths": {"/test": {"get": {"responses": {"200": {"description": "OK"}}}}},
        }
        resp = client.post(
            "/api/v1/ingest",
            files={"file": ("spec.json", io.BytesIO(json.dumps(valid_spec).encode("utf-8")), "application/json")},
        )
        assert resp.status_code == 500
        data = resp.json()
        assert data["success"] is False
        # Sensitive credentials must not be leaked
        assert "SECRET_PASSWORD" not in json.dumps(data)


# ── 15. Correct index creation and repository initialization ──────────────────


def test_15_index_creation_and_repository_initialization():
    mock_client = MagicMock()
    mock_db = MagicMock()
    mock_client.__getitem__.return_value = mock_db
    mock_docs_col = MagicMock()
    mock_eps_col = MagicMock()

    def get_collection(name):
        return mock_docs_col if name == "api_documents" else mock_eps_col

    mock_db.__getitem__.side_effect = get_collection

    with patch("src.persistence.repository.MongoClient", return_value=mock_client):
        repo = MongoDocumentRepository(
            uri="mongodb://localhost:27017",
            database_name="component4_test",
        )

        assert repo.database_name == "component4_test"
        # Verify docs collection indexes created
        mock_docs_col.create_index.assert_any_call("document_id", unique=True)
        mock_docs_col.create_index.assert_any_call("content_hash")
        mock_docs_col.create_index.assert_any_call("service_name")

        # Verify endpoints collection indexes created
        mock_eps_col.create_index.assert_any_call("id", unique=True)
        mock_eps_col.create_index.assert_any_call("document_id")
        mock_eps_col.create_index.assert_any_call([("method", 1), ("path", 1)])


# ── 16. Safe test database selection and cleanup ──────────────────────────────


def test_16_safe_test_database_selection_and_cleanup(isolated_repository):
    # Verify tests use isolated in-memory repository by default
    assert isinstance(isolated_repository, InMemoryDocumentRepository)
    assert settings.DATABASE_NAME == "component4"

    # Verify clear() cleanly removes all state
    doc = DocumentMetadata(
        document_id="doc-temp",
        service_name="temp-service",
        title="Temp Service",
        version="1.0.0",
        spec_format="openapi_3",
        spec_version="3.0.0",
    )
    isolated_repository.save_document(doc)
    assert len(isolated_repository.list_documents()) == 1

    isolated_repository.clear()
    assert len(isolated_repository.list_documents()) == 0
    assert len(isolated_repository.list_endpoints()) == 0
