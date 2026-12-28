"""Modular retrieval pipeline and baseline ranking strategy for Part 4.3.

Provides deterministic candidate retrieval, multi-attribute keyword matching,
grounded evidence scoring, and deterministic tie-breaking for matching API endpoints
against scheduled business events.
"""

from abc import ABC, abstractmethod
import hashlib
import logging
import re
from typing import Any, Dict, List, Optional, Set, Tuple

from ..models.schemas import (
    MatchedTermEvidence,
    NormalizedEndpoint,
    RankedEndpointResult,
    RetrievalRequest,
    RetrievalResponse,
)
from ..persistence.repository import BaseDocumentRepository

logger = logging.getLogger(__name__)

# Standard stop words to omit from generic token matching
STOP_WORDS: Set[str] = {
    "a", "an", "the", "and", "or", "in", "on", "at", "to", "for", "of", "with",
    "by", "is", "are", "was", "were", "be", "been", "event", "scheduled", "system",
    "service", "api", "endpoint", "v1", "v2", "v3",
}


def tokenize_text(text: Optional[str]) -> List[str]:
    """Splits string into lowercase alphanumeric tokens, handling camelCase, snake_case, and paths."""
    if not text:
        return []

    # 1. Split camelCase (e.g., 'resultRelease' -> 'result Release', 'getStudent' -> 'get Student')
    s = re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", str(text))
    # 2. Extract alphanumeric words
    tokens = re.findall(r"[a-zA-Z0-9]+", s.lower())
    # 3. Filter stop words and single-character tokens
    return [t for t in tokens if len(t) > 1 and t not in STOP_WORDS]


class BaseRetrievalStrategy(ABC):
    """Abstract interface for candidate endpoint relevance scoring and ranking."""

    @property
    @abstractmethod
    def strategy_name(self) -> str:
        """Name of the retrieval strategy."""
        pass

    @abstractmethod
    def rank_candidates(
        self,
        request: RetrievalRequest,
        candidates: List[NormalizedEndpoint],
    ) -> List[RankedEndpointResult]:
        """Scores and ranks candidate endpoints deterministically."""
        pass


class KeywordWeightedBaselineStrategy(BaseRetrievalStrategy):
    """Deterministic, transparent keyword-matching baseline strategy.

    Uses weighted multi-field matching across:
      - affected services correlation
      - endpoint path tokens
      - operationId tokens
      - microservice name
      - endpoint tags
      - summary text
      - description text
    """

    STRATEGY_NAME = "keyword_weighted_baseline_v1"

    # Field matching weights
    WEIGHT_AFFECTED_SERVICE = 10.0  # Direct correlation with affected service hint
    WEIGHT_PATH = 5.0              # Match in endpoint path
    WEIGHT_OPERATION_ID = 4.0      # Match in OpenAPI operationId
    WEIGHT_SERVICE_NAME = 4.0      # Match in service name
    WEIGHT_TAGS = 3.5              # Match in OpenAPI tags
    WEIGHT_SUMMARY = 2.5           # Match in endpoint summary
    WEIGHT_DESCRIPTION = 1.0       # Match in endpoint description

    # Source term origin multipliers
    ORIGIN_AFFECTED_SERVICE = 2.0
    ORIGIN_EXPLICIT_KEYWORD = 1.5
    ORIGIN_EVENT_NAME = 1.2
    ORIGIN_EVENT_TYPE = 1.2
    ORIGIN_DESCRIPTION = 1.0

    @property
    def strategy_name(self) -> str:
        return self.STRATEGY_NAME

    def extract_weighted_query_terms(self, request: RetrievalRequest) -> Dict[str, float]:
        """Extracts unique query terms mapped to their highest origin multiplier."""
        query_terms: Dict[str, float] = {}

        def _add_tokens(text: Optional[str], origin_weight: float):
            for token in tokenize_text(text):
                current = query_terms.get(token, 0.0)
                if origin_weight > current:
                    query_terms[token] = origin_weight

        # 1. Explicit keywords (highest user intention)
        for kw in request.keywords:
            _add_tokens(kw, self.ORIGIN_EXPLICIT_KEYWORD)

        # 2. Affected service hints
        for svc in request.affected_services:
            _add_tokens(svc, self.ORIGIN_AFFECTED_SERVICE)

        # 3. Event name
        _add_tokens(request.event_name, self.ORIGIN_EVENT_NAME)

        # 4. Event type (e.g. RESULT_RELEASE -> result, release)
        if request.event_type:
            _add_tokens(request.event_type.replace("_", " "), self.ORIGIN_EVENT_TYPE)

        # 5. Event description
        if request.description:
            _add_tokens(request.description, self.ORIGIN_DESCRIPTION)

        return query_terms

    def score_endpoint(
        self,
        endpoint: NormalizedEndpoint,
        query_terms: Dict[str, float],
        affected_services_lower: Set[str],
    ) -> Tuple[float, List[MatchedTermEvidence]]:
        """Calculates relevance score and collects evidence records for a single endpoint candidate."""
        evidence: List[MatchedTermEvidence] = []
        score = 0.0

        # 1. Direct affected service match bonus
        ep_service_lower = endpoint.service_name.lower().strip()
        if ep_service_lower in affected_services_lower or any(
            hint in ep_service_lower or ep_service_lower in hint for hint in affected_services_lower
        ):
            service_bonus = self.WEIGHT_AFFECTED_SERVICE * self.ORIGIN_AFFECTED_SERVICE
            score += service_bonus
            evidence.append(
                MatchedTermEvidence(
                    term=endpoint.service_name,
                    field="service_name",
                    weight=service_bonus,
                )
            )

        # Pre-tokenize endpoint fields
        service_tokens = set(tokenize_text(endpoint.service_name))
        path_tokens = set(tokenize_text(endpoint.path))
        op_id_tokens = set(tokenize_text(endpoint.operation_id))
        tags_tokens: Set[str] = set()
        for tag in endpoint.tags:
            tags_tokens.update(tokenize_text(tag))
        summary_tokens = set(tokenize_text(endpoint.summary))
        desc_tokens = set(tokenize_text(endpoint.description))

        # 2. Field-by-field keyword matching
        field_tokens_map = [
            ("path", path_tokens, self.WEIGHT_PATH),
            ("operation_id", op_id_tokens, self.WEIGHT_OPERATION_ID),
            ("service_name", service_tokens, self.WEIGHT_SERVICE_NAME),
            ("tags", tags_tokens, self.WEIGHT_TAGS),
            ("summary", summary_tokens, self.WEIGHT_SUMMARY),
            ("description", desc_tokens, self.WEIGHT_DESCRIPTION),
        ]

        for term, term_multiplier in query_terms.items():
            for field_name, field_tokens, field_weight in field_tokens_map:
                # Check exact token match
                if term in field_tokens:
                    pts = round(field_weight * term_multiplier, 2)
                    score += pts
                    evidence.append(
                        MatchedTermEvidence(term=term, field=field_name, weight=pts)
                    )
                # Check substring match if length > 3 (e.g. 'result' in 'results')
                elif len(term) > 3 and any(term in tok or tok in term for tok in field_tokens if len(tok) > 3):
                    pts = round((field_weight * 0.7) * term_multiplier, 2)
                    score += pts
                    evidence.append(
                        MatchedTermEvidence(term=term, field=field_name, weight=pts)
                    )

        return round(score, 2), evidence

    def generate_explanation(self, endpoint: NormalizedEndpoint, score: float, evidence: List[MatchedTermEvidence]) -> str:
        """Produces a deterministic, human-readable explanation of the score based purely on evidence."""
        if score <= 0.0 or not evidence:
            return "No matching domain keywords or affected service correlations detected."

        field_summaries: Dict[str, List[str]] = {}
        for ev in evidence:
            field_summaries.setdefault(ev.field, []).append(f"'{ev.term}' (+{ev.weight})")

        parts = []
        for field, terms in sorted(field_summaries.items()):
            parts.append(f"{field}: {', '.join(terms)}")

        return f"Score {score:.2f} based on matches in {'; '.join(parts)}."

    def rank_candidates(
        self,
        request: RetrievalRequest,
        candidates: List[NormalizedEndpoint],
    ) -> List[RankedEndpointResult]:
        """Scores all candidates, filters by criteria, and sorts with deterministic tie-breaking."""
        query_terms = self.extract_weighted_query_terms(request)
        affected_services_lower = {s.lower().strip() for s in request.affected_services if s.strip()}
        http_methods_filter = {m.upper().strip() for m in request.http_methods if m.strip()}

        ranked: List[RankedEndpointResult] = []

        for candidate in candidates:
            # Method filter if specified
            if http_methods_filter and candidate.method.upper() not in http_methods_filter:
                continue

            # Hard service filter if specified
            if request.service_filter and candidate.service_name.lower() != request.service_filter.lower():
                continue

            score, evidence = self.score_endpoint(candidate, query_terms, affected_services_lower)

            # Filter out zero or below-threshold candidates
            if score < request.min_score or score <= 0.0:
                continue

            explanation = self.generate_explanation(candidate, score, evidence)

            ranked.append(
                RankedEndpointResult(
                    endpoint_id=candidate.id,
                    document_id=candidate.document_id,
                    service_name=candidate.service_name,
                    path=candidate.path,
                    method=candidate.method,
                    operation_id=candidate.operation_id,
                    summary=candidate.summary,
                    description=candidate.description,
                    tags=candidate.tags,
                    relevance_score=score,
                    matched_terms=evidence,
                    explanation=explanation,
                )
            )

        # Deterministic ranking:
        # 1. Relevance score descending
        # 2. Evidence count descending
        # 3. Service name ascending
        # 4. Path ascending
        # 5. HTTP method ascending
        ranked.sort(
            key=lambda r: (
                -r.relevance_score,
                -len(r.matched_terms),
                r.service_name,
                r.path,
                r.method,
            )
        )

        # Bounded limit
        return ranked[: request.limit]


class RetrievalPipeline:
    """Orchestrates candidate retrieval from repository and ranking via strategy."""

    def __init__(
        self,
        repository: BaseDocumentRepository,
        strategy: Optional[BaseRetrievalStrategy] = None,
    ):
        self.repository = repository
        self.strategy = strategy or KeywordWeightedBaselineStrategy()

    def generate_query_id(self, request: RetrievalRequest) -> str:
        """Generates deterministic query ID for request auditing."""
        seed = f"{request.event_id or ''}:{request.event_name}:{request.event_type or ''}:{request.limit}"
        return hashlib.sha256(seed.encode("utf-8")).hexdigest()[:16]

    def execute(self, request: RetrievalRequest) -> RetrievalResponse:
        """Executes candidate retrieval and ranking pipeline."""
        query_id = self.generate_query_id(request)

        # Phase 1: Candidate Retrieval from Knowledge Repository
        # If a hard service filter was specified, push it down to the repository
        candidates = self.repository.list_endpoints(service_name=request.service_filter)
        candidates_considered = len(candidates)

        # Phase 2: Scoring and Ranking via Strategy
        ranked_results = self.strategy.rank_candidates(request, candidates)

        event_context = {
            "eventId": request.event_id,
            "eventName": request.event_name,
            "eventType": request.event_type,
            "expectedLoad": request.expected_load,
            "affectedServices": request.affected_services,
            "keywords": request.keywords,
            "limit": request.limit,
            "minScore": request.min_score,
            "serviceFilter": request.service_filter,
            "httpMethods": request.http_methods,
        }

        return RetrievalResponse(
            query_id=query_id,
            strategy=self.strategy.strategy_name,
            event_context=event_context,
            candidates_considered=candidates_considered,
            results_count=len(ranked_results),
            results=ranked_results,
        )
