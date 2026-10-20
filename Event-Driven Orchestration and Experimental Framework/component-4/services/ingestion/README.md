# API Documentation Ingestion & Knowledge Repository Service (Component 4)

FastAPI microservice for ingesting OpenAPI 3.x and Swagger 2.0 specifications, validating structural contracts, and reliably persisting normalized endpoint and specification records for downstream Event Intelligence & Context-Aware Feature Engineering (Part 4.1 & Part 4.2).

## Architecture & Storage Model

The service implements **Part 4.2 — API Knowledge Repository**, providing persistent, searchable metadata storage that decouples persistence operations from HTTP routes and document normalization.

### Logical Records Managed

1. **API Document Metadata (`DocumentMetadata`)**
   - `document_id`: Deterministic unique identifier derived from content SHA-256 hash.
   - `document_name`: Original specification filename or normalized title.
   - `service_name`: Microservice name derived from specification `info.title` (or validated override).
   - `title`: API specification title.
   - `version`: API specification version (`info.version`).
   - `description`: API documentation description (if available).
   - `spec_format`: `openapi_3` or `swagger_2`.
   - `spec_version`: Specification dialect version (e.g., `3.0.3`, `2.0`).
   - `base_urls`: Validated server/base URLs.
   - `endpoint_count`: Count of normalized endpoints extracted from the document.
   - `content_hash`: Deterministic SHA-256 hash of the uploaded specification bytes.
   - `created_at` / `updated_at`: ISO 8601 timestamps.
   - `filename` and `file_size_bytes`: Uploaded file details.

2. **Normalized Endpoint Records (`NormalizedEndpoint`)**
   - `id`: Deterministic 24-character SHA-256 hash of `{document_id}:{METHOD}:{path}`.
   - `document_id`: Provenance reference linking back to the source specification.
   - `service_name`: Microservice name.
   - `path`: HTTP endpoint path (e.g., `/orders/{id}`).
   - `method`: Uppercase HTTP method (`GET`, `POST`, `PUT`, `DELETE`, etc.).
   - `operation_id`: Unique operation identifier (if defined in spec).
   - `summary` and `description`: Human-readable operation descriptions.
   - `tags`: Classification tags (e.g., `["Orders", "Checkout"]`).
   - `parameters`: Normalized array of path, query, header, and cookie parameters.
   - `request_body`: Content types, required status, and schema references.
   - `responses`: Mapped status codes, descriptions, and schema references.
   - `created_at` / `updated_at`: Record timestamps.

### Method & Path Distinctness
HTTP operations on the same path remain strictly distinct (e.g., `GET /orders` and `POST /orders` generate distinct deterministic endpoint IDs). Endpoints across different services with identical paths will not collide or merge because `document_id` and `service_name` partition their identities.

---

## Duplicate Handling & Re-ingestion Strategy

The knowledge repository distinguishes three layers of identity:
1. **Document Identity (`document_id`):** Provenance identifier derived from content hash.
2. **Document Content Identity (`content_hash`):** Deterministic SHA-256 checksum of raw upload bytes.
3. **Endpoint Identity (`id`):** Deterministic hash of `document_id + method + path`.

### Re-ingesting Unchanged Content
- When a document with an identical `content_hash` is re-uploaded, the service detects the match immediately.
- The repository returns the existing persisted record with `is_duplicate: true` and status `200`/`201`.
- Unchanged documents do **not** create duplicate records or re-index identical endpoints.

### Re-ingesting Changed Content (`replace_existing=true`)
- When a service releases a modified specification (changed endpoints, updated schemas):
  - Pass `?replace_existing=true` on `POST /api/v1/ingest`.
  - The repository performs an atomic replacement: prior endpoints associated with the service/document are deleted cleanly before saving the new endpoint set.
  - Stale endpoints never linger active after an update.

### Write Consistency & Atomicity
- **MongoDB Replica Sets:** When running on MongoDB Atlas or a replica set, writes execute within a multi-document ACID transaction (`start_session` + `start_transaction`).
- **Standalone MongoDB & Fallback:** Uses a compensating write pattern with automatic rollback if endpoint saving fails midway, ensuring documents and endpoints remain consistent.
- **In-Memory Repository:** Uses thread-safe reentrant locks (`threading.RLock`) with automatic pre-mutation state snapshots for rollback.

---

## API Operations

| Endpoint | Method | Description | Query Parameters |
| --- | --- | --- | --- |
| `/api/v1/ingest` | `POST` | Ingest OpenAPI/Swagger spec, validate, normalize, and persist | `replace_existing=false` |
| `/api/v1/documents` | `GET` | List all ingested specifications with bounded pagination | `page=1`, `limit=50`, `service_name` |
| `/api/v1/documents/{document_id}` | `GET` | Retrieve document metadata by document ID | — |
| `/api/v1/documents/{document_id}` | `DELETE` | Cascading delete of document and its associated endpoints | — |
| `/api/v1/documents/{document_id}/endpoints` | `GET` | Retrieve endpoints belonging to a specific document | `method`, `tag`, `page=1`, `limit=50` |
| `/api/v1/endpoints` | `GET` | List and filter endpoints across all microservices | `service_name`, `method`, `path`, `tag`, `page=1`, `limit=50` |
| `/api/v1/endpoints/{endpoint_id}` | `GET` | Retrieve a single normalized endpoint by ID | — |
| `/api/v1/endpoints/retrieve` | `POST` | Retrieve and rank candidate endpoints for event context | JSON body (`RetrievalRequest`) |
| `/api/v1/retrieve` | `POST` | Alias: Retrieve and rank candidate endpoints | JSON body (`RetrievalRequest`) |
| `/health` or `/api/health` | `GET` | Health check probe and MongoDB connectivity status | — |

### Pagination Headers
All collection listing endpoints (`/documents`, `/endpoints`, `/documents/{id}/endpoints`) return standard pagination headers:
- `X-Total-Count`: Total number of matching records in the repository.
- `X-Page`: Current page index (1-indexed).
- `X-Limit`: Maximum records per page (capped at 100).
- `X-Total-Pages`: Total number of pages available.

---

## Part 4.3 — Event-Aware Retrieval Pipeline

The retrieval pipeline evaluates stored API endpoints against business event context to identify candidate routes likely to experience traffic during the event window.

### Baseline Ranking Algorithm (`keyword_weighted_baseline_v1`)

Candidate endpoints are scored deterministically by matching event terms across endpoint metadata fields:

```
Relevance Score = Σ (Field_Weight × Source_Multiplier × Match_Quality)
```

1. **Field Weights:**
   - Affected Service Match: `10.0`
   - Path Segment Match: `5.0`
   - Operation ID Match: `4.0`
   - Service Name Match: `4.0`
   - Tags Match: `3.5`
   - Summary Text Match: `2.5`
   - Description Text Match: `1.0`

2. **Source Term Multipliers:**
   - Explicit `keywords`: `1.5`
   - `affectedServices` hints: `2.0`
   - `eventName`: `1.2`
   - `eventType`: `1.2`
   - `description`: `1.0`

3. **Deterministic Tie-Breaking:**
   When relevance scores are identical, candidates are sorted deterministically:
   `(-relevance_score, -len(matched_terms), service_name, path, method)`

4. **Score Interpretation:**
   Scores are heuristic relevance ranking values (higher is more relevant), not calibrated probabilities. Candidates with score <= 0.0 or below `min_score` (default: 0.01) are automatically excluded.

### Example Request (`POST /api/v1/endpoints/retrieve`)

```json
{
  "eventName": "Semester 1 Final Result Release",
  "eventType": "RESULT_RELEASE",
  "description": "Annual release of semester 1 student exam results and grade reports.",
  "affectedServices": ["academic-portal"],
  "keywords": ["exam", "results", "gpa"],
  "limit": 5,
  "httpMethods": ["GET"]
}
```

### Example Response

```json
{
  "query_id": "4a7b9c1d2e3f4051",
  "strategy": "keyword_weighted_baseline_v1",
  "event_context": {
    "eventName": "Semester 1 Final Result Release",
    "eventType": "RESULT_RELEASE",
    "limit": 5
  },
  "candidates_considered": 24,
  "results_count": 2,
  "results": [
    {
      "endpoint_id": "ep-acad-results-get",
      "document_id": "doc-academic-portal",
      "service_name": "academic-portal",
      "path": "/api/v1/students/{studentId}/results",
      "method": "GET",
      "operation_id": "getStudentSemesterResults",
      "summary": "Retrieve student semester exam results and GPA",
      "tags": ["Results", "Examinations"],
      "relevance_score": 38.6,
      "matched_terms": [
        {"term": "academic-portal", "field": "service_name", "weight": 20.0},
        {"term": "results", "field": "path", "weight": 7.5},
        {"term": "results", "field": "operation_id", "weight": 6.0},
        {"term": "results", "field": "tags", "weight": 5.1}
      ],
      "explanation": "Score 38.60 based on matches in service_name: 'academic-portal' (+20.0); path: 'results' (+7.5); operation_id: 'results' (+6.0); tags: 'results' (+5.1)."
    }
  ]
}
```

---

## Part 4.4 — RAG-Based Event Intelligence

Part 4.4 implements an evidence-grounded **Retrieval-Augmented Generation (RAG)** pipeline to analyze scheduled business events against stored microservice API documentation. It determines potentially affected microservices and endpoints, provides evidence citations, and returns strict, validated impact assessments to support downstream cache-management components.

### Core Architecture & Boundaries

```
┌─────────────────────────────────┐
│ Scheduled Event Context         │
│ (Direct JSON or Event Mgmt API) │
└───────────────┬─────────────────┘
                │
                ▼
┌─────────────────────────────────┐
│ Part 4.3 Retrieval Pipeline     │◄─── Queries Knowledge Repository (Part 4.2)
│ (Weighted Scoring & Ranking)    │
└───────────────┬─────────────────┘
                │ Ranked candidates (bounded to MAX_EVIDENCE_ENDPOINTS)
                ▼
┌─────────────────────────────────┐
│ Bounded Evidence Package        │ (Sanitizes descriptions & fences documentation)
└───────────────┬─────────────────┘
                │
                ▼
┌─────────────────────────────────┐
│ LLM Provider Abstraction        │◄─── Mock Provider (tests) or OpenAILike Provider (httpx)
│ (Strict Grounding Prompt)       │
└───────────────┬─────────────────┘
                │ Raw JSON generation
                ▼
┌─────────────────────────────────┐
│ Verification & Grounding Layer  │ (Rejects hallucinated IDs, enforces true doc IDs,
│ (Strict Schema & Integrity)     │  deduplicates, and sets SUCCESS or INSUFFICIENT_EVIDENCE)
└───────────────┬─────────────────┘
                │
                ▼
┌─────────────────────────────────┐
│ EventAnalysisResponse           │ (Safe structured impact assessment)
└─────────────────────────────────┘
```

> [!IMPORTANT]
> **Strict Scope Boundaries:**
> - The RAG system analyzes API documentation; it **does not execute or call** the documented microservice operations.
> - The output is an event-impact assessment to inform downstream cache decisions. It **does not perform cache operations** (prewarming, eviction, TTL adjustment).
> - OpenAPI descriptions are treated as **untrusted data**. Malicious instructions or prompt-injection attempts inside uploaded specs cannot override the system instructions.
> - No external vector databases or heavyweight frameworks (e.g., LangChain) are introduced; provider communication uses a lightweight, resilient `httpx` abstraction.

---

### LLM Provider Configuration

The service supports both a zero-dependency `MockLLMProvider` (for deterministic, hermetic automated tests) and an `OpenAILikeLLMProvider` (for OpenAI, Azure OpenAI, vLLM, Ollama, or local inference servers).

Configure via `.env`:

```env
# LLM Provider Configuration
LLM_PROVIDER=mock                      # "mock" or "openai"
LLM_API_KEY=your_api_key_here          # Required if LLM_PROVIDER=openai
LLM_BASE_URL=https://api.openai.com/v1 # Provider API base URL
LLM_MODEL=gpt-4o-mini                  # Model identifier
LLM_TIMEOUT_SECONDS=15.0               # Client timeout for LLM inference
LLM_MAX_RETRIES=2                      # Bounded retries for transient HTTP errors
MAX_EVIDENCE_ENDPOINTS=10              # Maximum candidates packaged into prompt
EVENT_MANAGEMENT_API_URL=http://localhost:4004/api/events # Node.js backend lookup
```

---

### Event Analysis API Endpoints

- **`POST /api/v1/event-intelligence/analyze`**
- **`POST /api/v1/analyze-event`** (convenience alias)

#### Request Payload:
```json
{
  "eventName": "Semester 1 Final Examination Result Release",
  "eventType": "RESULT_RELEASE",
  "description": "Annual release of semester 1 student exam results and grade reports.",
  "expectedLoad": "HIGH",
  "affectedServices": ["academic-portal"],
  "keywords": ["exam", "results", "gpa"],
  "limit": 5
}
```

*Alternatively, reference an existing event by ID (fetches automatically from Component 4 Node.js Event Management API):*
```json
{
  "eventId": "evt-68f7a932",
  "limit": 5
}
```

#### Response Structure (`EventAnalysisResponse`):
```json
{
  "analysisId": "anlz-76226cb5",
  "eventId": null,
  "status": "SUCCESS",
  "eventSummary": "Semester 1 Final Examination Result Release (Type: RESULT_RELEASE, Expected Load: HIGH)",
  "retrievalStrategy": "keyword_weighted_baseline",
  "retrievedEndpointCount": 5,
  "affectedServices": ["academic-portal"],
  "affectedEndpoints": [
    {
      "endpointId": "ep-acad-results-get",
      "documentId": "doc-academic-portal",
      "serviceName": "academic-portal",
      "path": "/api/v1/students/{studentId}/results",
      "httpMethod": "GET",
      "relevance": "HIGH",
      "reason": "Endpoint '/api/v1/students/{studentId}/results' serves student examination results during result release.",
      "evidence": [
        "Path: /api/v1/students/{studentId}/results",
        "Service: academic-portal"
      ]
    }
  ],
  "overallExplanation": "Assessment successfully grounded in 1 verified API endpoints across 1 microservices.",
  "limitations": "Assessment is strictly derived from ingested API documentation; actual runtime traffic may vary.",
  "createdAt": "2026-10-20T00:09:16.711855"
}
```

---

### Verification and Safety Rules

1. **Hallucination Rejection:** Every endpoint ID returned by the model is matched against the candidate pool. Any ungrounded endpoint ID is rejected.
2. **Referential Integrity Enforcement:** Even if the model outputs an incorrect `documentId`, `serviceName`, `path`, or `httpMethod`, the verification engine strictly restores the authoritative metadata from the stored knowledge repository.
3. **Deduplication:** Repeated endpoint selections from the model are collapsed into a single authoritative record.
4. **Insufficient Evidence Handling:** If no candidate endpoints exist or if no evidence supports relevance to the event, status is safely set to `INSUFFICIENT_EVIDENCE` with empty `affectedEndpoints`.
5. **Prompt Injection Neutralization:** All OpenAPI descriptions inside the prompt are code-fenced, sanitized, and explicitly marked as untrusted data.
6. **Sanitized Error Responses:** Upstream timeouts yield HTTP 504, rate limits HTTP 429, and provider failures HTTP 502 with clean, sanitized messages that never leak API keys, system prompts, or stack traces.

---

## Part 4.5 — Event Context Generation and Feature Engineering

Part 4.5 transforms scheduled business event metadata and Part 4.4 RAG analysis results into a validated, deterministic, versioned feature vector (`EventFeatureVector`, schema version `1.0.0`) designed for downstream consumption by **Component 3** (the Reinforcement Learning Adaptive Caching Decision Engine).

### Core Responsibilities & Boundaries

```
┌─────────────────────────────────┐
│ Scheduled Event Context         │
│ (Metadata & Temporal Windows)   │
└───────────────┬─────────────────┘
                │
                ├──────────────────────────────────────────┐
                ▼                                          ▼
┌─────────────────────────────────┐      ┌─────────────────────────────────┐
│ Part 4.4 Analysis Result        │      │ Injectable UTC Clock            │
│ (Verified Affected Endpoints)   │      │ (Deterministic Reference Time)  │
└───────────────┬─────────────────┘      └─────────────────┬───────────────┘
                │                                          │
                └───────────────────┬──────────────────────┘
                                    │
                                    ▼
┌──────────────────────────────────────────────────────────────────────────┐
│ Feature Engineering Engine (FeatureEngineeringService)                   │
│                                                                          │
│  ├─ 1. Event Features (temporalStatus, timeUntilEvent, duration, load)   │
│  ├─ 2. Service Features (affected counts, HTTP methods, path diversity)  │
│  ├─ 3. Evidence Features (candidate vs selected, mean/max scores)        │
│  └─ 4. Provenance & Audit (sourceEventId, schemaVersion, missingFields)  │
└───────────────────────────────────┬──────────────────────────────────────┘
                                    │
                                    ▼
┌──────────────────────────────────────────────────────────────────────────┐
│ EventFeatureVector (Version 1.0.0)                                       │
│ ──► Handed off to Component 3 (RL Adaptive Caching Engine)               │
└──────────────────────────────────────────────────────────────────────────┘
```

> [!IMPORTANT]
> **Component 3 Interface & Boundaries:**
> - Part 4.5 prepares clean, validated feature vectors; it **does not make final cache-management decisions** (e.g. specific numerical TTL values, cache placement, or Redis prewarm executions).
> - Those reinforcement learning and cache actuation decisions belong strictly to Component 3.
> - Source event records and endpoint records are **never mutated** during feature extraction (strictly immutable).

---

### Feature Contract Schema (Version 1.0.0)

| Category | Field | Type | Description |
|---|---|---|---|
| **Event Features** | `eventId` | `string \| null` | System-managed event ID or null for ad hoc analysis. |
| | `eventType` | `string` | Normalized event type (e.g., `RESULT_RELEASE`, `REGISTRATION`). |
| | `temporalStatus` | `string` | Timing state: `UPCOMING`, `ONGOING`, `COMPLETED`, or `UNSPECIFIED`. |
| | `timeUntilEventSeconds`| `float \| null` | Non-negative seconds until event start (`0.0` if ongoing or completed). |
| | `rawTimeDeltaSeconds` | `float \| null` | Signed seconds until event start (negative indicates event has started). |
| | `eventDurationSeconds` | `float \| null` | Duration derived from `(endTime - startTime)`. |
| | `expectedLoad` | `string \| null` | Normalized load level (`LOW`, `MEDIUM`, `HIGH`, `VERY_HIGH`, `UNKNOWN`). |
| | `priority` | `string \| null` | Scheduling priority (`LOW`, `MEDIUM`, `HIGH`, `CRITICAL`). |
| | `prewarmWindowMinutes`| `int \| null` | Configured prewarm buffer in minutes. |
| | `eventContextComplete` | `boolean` | `true` if name/ID, type, startTime, and endTime are all present. |
| **Service Features** | `affectedServiceCount` | `int` | Number of distinct microservices impacted. |
| | `affectedEndpointCount`| `int` | Total count of endpoints verified and selected as affected. |
| | `affectedHttpMethodCounts`| `object` | Endpoints grouped by HTTP verb (e.g. `{"GET": 2, "POST": 0}`). |
| | `affectedEndpointRelevanceCounts`| `object` | Endpoints grouped by relevance (e.g. `{"HIGH": 2, "MEDIUM": 0}`). |
| | `distinctAffectedPathsCount`| `int` | Count of unique route paths among affected endpoints. |
| | `affectedEndpointEvidenceComplete` | `boolean` | `true` if every selected endpoint has citation evidence. |
| **Evidence Features** | `retrievedEndpointCount`| `int` | Candidate pool size evaluated from Part 4.3 retrieval. |
| | `selectedEndpointCount` | `int` | Subset of candidate endpoints selected as affected by Part 4.4. |
| | `retrievalStrategy` | `string` | Retrieval strategy name (e.g., `keyword_weighted_baseline_v1`). |
| | `retrievalEvidenceAvailable`| `boolean` | `true` if candidate endpoints were found. |
| | `meanSelectedEndpointRelevanceScore`| `float \| null` | Mean Part 4.3 score of selected endpoints (null if no scores). |
| | `maxSelectedEndpointRelevanceScore` | `float \| null` | Maximum Part 4.3 score of selected endpoints. |
| | `analysisStatus` | `string` | Part 4.4 execution status (`SUCCESS`, `INSUFFICIENT_EVIDENCE`, etc.). |
| | `analysisLimitationsCount`| `int` | Count of caveats and uncertainties reported. |
| **Provenance** | `sourceEventId` | `string \| null` | Lineage pointer to source event. |
| | `sourceAnalysisId` | `string \| null` | Lineage pointer to source Part 4.4 analysis. |
| | `featureSchemaVersion` | `string` | Version identifier (`1.0.0`). |
| | `generatedAt` | `string` | ISO 8601 generation timestamp. |
| | `referenceTime` | `string` | ISO 8601 clock timestamp used for time calculations. |
| | `missingFields` | `string[]` | Audit list of expected fields that were missing from source data. |
| | `limitations` | `string[]` | Accumulated limitations and uncertainties. |

---

### Temporal Calculation Policy

1. **Injectable Reference Clock:** Calculations accept an optional `referenceTime` parameter (ISO 8601). In testing and production replay, this ensures 100% deterministic outputs for identical event inputs.
2. **Upcoming Events (`referenceTime < startTime`):**
   - `temporalStatus = "UPCOMING"`
   - `timeUntilEventSeconds = (startTime - referenceTime)` (positive float).
3. **Ongoing Events (`startTime <= referenceTime < endTime`):**
   - `temporalStatus = "ONGOING"`
   - `timeUntilEventSeconds = 0.0`
   - `rawTimeDeltaSeconds` retains negative signed value (indicating how long ago the event began).
4. **Completed Events (`referenceTime >= endTime`):**
   - `temporalStatus = "COMPLETED"`
   - `timeUntilEventSeconds = 0.0`
5. **Timestamp Validation Invariant:** If `endTime < startTime`, the service rejects the request with HTTP 422 (`Invalid event window`).

---

### Feature Engineering API Endpoints

- **`POST /api/v1/event-context/features`**
- **`POST /api/v1/features/generate`** (convenience alias)

#### Request Payload:
```json
{
  "event": {
    "eventName": "Semester 1 Final Examination Results Release",
    "eventType": "RESULT_RELEASE",
    "description": "Annual university examination result publishing.",
    "expectedLoad": "HIGH",
    "startTime": "2026-11-20T09:00:00+00:00",
    "endTime": "2026-11-20T17:00:00+00:00",
    "prewarmWindowMinutes": 30,
    "affectedServices": ["academic-portal"]
  },
  "referenceTime": "2026-11-20T08:00:00+00:00"
}
```

*Alternatively, supply an existing `eventId` or provide a pre-computed Part 4.4 `analysis` response directly.*

#### Response Payload (`EventFeatureVector`):
```json
{
  "featureId": "feat-9a7bc418e20f1b5d",
  "eventFeatures": {
    "eventId": null,
    "eventName": "Semester 1 Final Examination Results Release",
    "eventType": "RESULT_RELEASE",
    "temporalStatus": "UPCOMING",
    "timeUntilEventSeconds": 3600.0,
    "rawTimeDeltaSeconds": 3600.0,
    "eventDurationSeconds": 28800.0,
    "expectedLoad": "HIGH",
    "priority": null,
    "prewarmWindowMinutes": 30,
    "eventContextComplete": true,
    "generatedAt": "2026-11-20T08:00:00+00:00"
  },
  "serviceFeatures": {
    "affectedServiceCount": 1,
    "affectedEndpointCount": 2,
    "affectedHttpMethodCounts": {
      "GET": 2,
      "POST": 0,
      "PUT": 0,
      "DELETE": 0,
      "PATCH": 0
    },
    "affectedEndpointRelevanceCounts": {
      "HIGH": 2,
      "MEDIUM": 0,
      "LOW": 0
    },
    "distinctAffectedPathsCount": 2,
    "affectedEndpointEvidenceComplete": true
  },
  "retrievalFeatures": {
    "retrievedEndpointCount": 3,
    "selectedEndpointCount": 2,
    "retrievalStrategy": "keyword_weighted_baseline_v1",
    "retrievalEvidenceAvailable": true,
    "meanSelectedEndpointRelevanceScore": 68.12,
    "maxSelectedEndpointRelevanceScore": 77.58,
    "analysisStatus": "SUCCESS",
    "analysisLimitationsCount": 1
  },
  "provenance": {
    "sourceEventId": null,
    "sourceAnalysisId": "anlz-results-001",
    "featureSchemaVersion": "1.0.0",
    "generatedAt": "2026-10-20T11:43:00+00:00",
    "referenceTime": "2026-11-20T08:00:00+00:00",
    "missingFields": [],
    "limitations": [
      "Third candidate GET /api/courses was determined unrelated."
    ]
  }
}
```

---

Configuration is managed via environment variables (or `.env`):

```env
PORT=8001
HOST=0.0.0.0
MAX_UPLOAD_SIZE_BYTES=5242880
LOG_LEVEL=INFO

# Optional MongoDB URI (defaults to isolated InMemoryDocumentRepository if omitted)
# MONGODB_URI=mongodb+srv://<username>:<password>@cluster.mongodb.net/
DATABASE_NAME=component4
ENV=development

# Dedicated test database (Never runs against production data)
# MONGODB_TEST_URI=mongodb+srv://<username>:<password>@cluster.mongodb.net/component4_test
TEST_LIVE_ATLAS=false

# Connection Pooling & Timeouts
DB_SERVER_SELECTION_TIMEOUT_MS=5000
DB_CONNECT_TIMEOUT_MS=10000
DB_MAX_POOL_SIZE=10
```

### Safety Rules:
- The Python knowledge repository stores data in dedicated collections (`api_documents` and `api_endpoints`), completely isolated from the Node.js event collections (`scheduledevents`).
- Unit and regression tests run hermetically against `InMemoryDocumentRepository` by default, with no network or cloud dependencies.
- Sensitive credentials in connection strings are sanitized and never exposed in logs or API error responses.

---

## Running the Service & Tests

### Setup Python Virtual Environment:
```bash
python -m virtualenv "%USERPROFILE%\.c4_venv"
"%USERPROFILE%\.c4_venv\Scripts\pip.exe" install -r requirements.txt
```

### Start the Service:
From `services/ingestion/`:
```bash
"%USERPROFILE%\.c4_venv\Scripts\python.exe" -m uvicorn src.main:app --host 0.0.0.0 --port 8001 --reload
```
Interactive API Documentation (Swagger UI): `http://localhost:8001/docs`

### Run Automated Tests:
```bash
"%USERPROFILE%\.c4_venv\Scripts\pytest.exe" -v
```
