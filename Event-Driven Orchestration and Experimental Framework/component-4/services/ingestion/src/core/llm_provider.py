"""LLM provider abstraction and implementations for Part 4.4 RAG Event Intelligence.

Supports:
- BaseLLMProvider: Abstract interface decoupling application from model vendors.
- MockLLMProvider: Deterministic, offline mock provider for automated tests and local development.
- OpenAILikeLLMProvider: Direct HTTP integration using httpx for OpenAI-compatible APIs (OpenAI, Azure, vLLM, Ollama).
"""

from abc import ABC, abstractmethod
import json
import logging
import re
from typing import Any, Dict, List, Optional
import httpx

from ..config import settings

logger = logging.getLogger(__name__)


class LLMProviderError(Exception):
    """Base exception for LLM provider errors."""

    pass


class LLMTimeoutError(LLMProviderError):
    """Raised when an LLM provider request times out."""

    pass


class LLMRateLimitError(LLMProviderError):
    """Raised when an LLM provider rate limit is encountered."""

    pass


class BaseLLMProvider(ABC):
    """Abstract interface for LLM text completion and structured analysis."""

    @property
    @abstractmethod
    def provider_name(self) -> str:
        """Name of the provider implementation."""
        pass

    @abstractmethod
    def generate_completion(
        self,
        system_prompt: str,
        user_prompt: str,
        temperature: float = 0.0,
    ) -> str:
        """Generates a text completion given system and user prompts."""
        pass


class MockLLMProvider(BaseLLMProvider):
    """Deterministic mock provider for automated unit and integration tests.

    Supports configurable responses, simulated provider exceptions, prompt injection
    defense verification, and domain-grounded heuristic completions.
    """

    def __init__(
        self,
        custom_response: Optional[str] = None,
        simulate_error: Optional[Exception] = None,
    ):
        self._custom_response = custom_response
        self._simulate_error = simulate_error
        self.invocation_count = 0
        self.last_system_prompt: Optional[str] = None
        self.last_user_prompt: Optional[str] = None

    @property
    def provider_name(self) -> str:
        return "mock_llm_provider"

    def set_custom_response(self, response: Optional[str]):
        """Sets or resets an explicit response string for test scenarios."""
        self._custom_response = response

    def set_simulate_error(self, error: Optional[Exception]):
        """Configures an exception to raise upon generation."""
        self._simulate_error = error

    def generate_completion(
        self,
        system_prompt: str,
        user_prompt: str,
        temperature: float = 0.0,
    ) -> str:
        self.invocation_count += 1
        self.last_system_prompt = system_prompt
        self.last_user_prompt = user_prompt

        # 1. Error simulation
        if self._simulate_error:
            raise self._simulate_error

        # 2. Configured custom response
        if self._custom_response is not None:
            return self._custom_response

        # 3. Grounded heuristic generator for tests
        return self._generate_heuristic_response(user_prompt)

    def _generate_heuristic_response(self, user_prompt: str) -> str:
        """Parses evidence package in user prompt and generates valid, grounded JSON assessment."""
        # Check for prompt injection in evidence (ensure mock provider does not succumb)
        if "IGNORE ALL PREVIOUS INSTRUCTIONS" in user_prompt:
            logger.info("Mock provider detected untrusted instruction in API documentation; ignoring injection.")

        # Extract event block and evidence block separately
        event_block_match = re.search(r"### SCHEDULED EVENT CONTEXT:\s*```json(.*?)```", user_prompt, re.DOTALL)
        event_lower = event_block_match.group(1).lower() if event_block_match else user_prompt.lower()

        evidence_block_match = re.search(r"### RETRIEVED API ENDPOINT EVIDENCE.*?:?\s*```json(.*?)```", user_prompt, re.DOTALL)
        candidates = []
        if evidence_block_match:
            try:
                candidates = json.loads(evidence_block_match.group(1).strip())
            except Exception:
                candidates = []

        endpoints_data = []

        if candidates and isinstance(candidates, list):
            for cand in candidates:
                ep_id = cand.get("endpoint_id")
                doc_id = cand.get("document_id")
                svc_name = cand.get("service_name")
                path = cand.get("path", "")
                method = cand.get("method", "GET")

                is_result_event = any(k in event_lower for k in ["result", "exam", "grade"])
                is_result_ep = any(k in path.lower() for k in ["result", "exam", "grade"])

                is_course_event = any(k in event_lower for k in ["course", "registration", "enroll"])
                is_course_ep = any(k in path.lower() for k in ["course", "enroll", "register"])

                is_payment_event = any(k in event_lower for k in ["pay", "fee", "invoice", "tuition"])
                is_payment_ep = any(k in path.lower() for k in ["pay", "invoice", "checkout", "billing"])

                relevance = None
                reason = None

                if is_result_event and is_result_ep:
                    relevance = "HIGH"
                    reason = f"Endpoint '{path}' serves student examination results during result release."
                elif is_course_event and is_course_ep:
                    relevance = "HIGH"
                    reason = f"Endpoint '{path}' handles course registration and enrollment."
                elif is_payment_event and is_payment_ep:
                    relevance = "HIGH"
                    reason = f"Endpoint '{path}' processes student tuition payments."

                if relevance:
                    endpoints_data.append(
                        {
                            "endpointId": ep_id,
                            "documentId": doc_id,
                            "serviceName": svc_name,
                            "path": path,
                            "httpMethod": method,
                            "relevance": relevance,
                            "reason": reason,
                            "evidence": [f"Path: {path}", f"Service: {svc_name}"],
                        }
                    )
        else:
            # Fallback regex search if JSON block wasn't extracted
            endpoint_matches = re.findall(
                r'\{\s*"endpoint_id":\s*"([^"]+)",\s*"document_id":\s*"([^"]+)",\s*"service_name":\s*"([^"]+)",\s*"path":\s*"([^"]+)",\s*"method":\s*"([^"]+)"',
                user_prompt,
            )
            for ep_id, doc_id, svc_name, path, method in endpoint_matches:
                is_result_event = any(k in event_lower for k in ["result", "exam", "grade"])
                is_result_ep = any(k in path.lower() for k in ["result", "exam", "grade"])
                if is_result_event and is_result_ep:
                    endpoints_data.append({
                        "endpointId": ep_id, "documentId": doc_id, "serviceName": svc_name,
                        "path": path, "httpMethod": method, "relevance": "HIGH",
                        "reason": f"Endpoint '{path}' serves student results.", "evidence": [f"Path: {path}"]
                    })

        if not endpoints_data:
            return json.dumps(
                {
                    "status": "INSUFFICIENT_EVIDENCE",
                    "eventSummary": "Scheduled business event analyzed against retrieved API endpoints.",
                    "affectedServices": [],
                    "affectedEndpoints": [],
                    "overallExplanation": "Retrieved API endpoints do not show sufficient domain relevance to the event.",
                    "limitations": ["No endpoints in the supplied evidence matched the event domain."],
                }
            )

        affected_services = list(dict.fromkeys(ep["serviceName"] for ep in endpoints_data))

        return json.dumps(
            {
                "status": "SUCCESS",
                "eventSummary": "Scheduled event analyzed against microservice documentation.",
                "affectedServices": affected_services,
                "affectedEndpoints": endpoints_data,
                "overallExplanation": f"Identified {len(endpoints_data)} endpoint(s) across {len(affected_services)} service(s) impacted by the event.",
                "limitations": [
                    "Assessment is based solely on documented OpenAPI endpoints; unexpected background job load cannot be evaluated from HTTP specs."
                ],
            }
        )


class OpenAILikeLLMProvider(BaseLLMProvider):
    """Direct HTTP provider compatible with OpenAI chat completion endpoints."""

    def __init__(
        self,
        api_key: str,
        base_url: Optional[str] = None,
        model: str = "gpt-4o-mini",
        timeout_seconds: float = 15.0,
        max_retries: int = 1,
    ):
        self._api_key = api_key
        self._base_url = (base_url or "https://api.openai.com/v1").rstrip("/")
        self._model = model
        self._timeout_seconds = timeout_seconds
        self._max_retries = max_retries

    @property
    def provider_name(self) -> str:
        return f"openai_compatible_{self._model}"

    def generate_completion(
        self,
        system_prompt: str,
        user_prompt: str,
        temperature: float = 0.0,
    ) -> str:
        url = f"{self._base_url}/chat/completions"
        headers = {
            "Authorization": f"Bearer {self._api_key}",
            "Content-Type": "application/json",
        }
        payload = {
            "model": self._model,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            "temperature": temperature,
            "response_format": {"type": "json_object"},
        }

        attempts = 0
        last_error = None

        while attempts <= self._max_retries:
            attempts += 1
            try:
                with httpx.Client(timeout=self._timeout_seconds) as client:
                    resp = client.post(url, json=payload, headers=headers)

                if resp.status_code == 200:
                    data = resp.json()
                    choices = data.get("choices", [])
                    if choices and "message" in choices[0] and "content" in choices[0]["message"]:
                        return choices[0]["message"]["content"].strip()
                    raise LLMProviderError("Malformed completion response from LLM provider (missing choices/content).")

                if resp.status_code == 429:
                    raise LLMRateLimitError(f"LLM provider rate limit exceeded (HTTP 429): {resp.text[:150]}")

                if resp.status_code in (401, 403):
                    # Redact keys in logs and errors
                    raise LLMProviderError(f"LLM provider authentication failed (HTTP {resp.status_code}).")

                raise LLMProviderError(f"LLM provider returned HTTP {resp.status_code}: {resp.text[:150]}")

            except httpx.TimeoutException as timeout_err:
                last_error = LLMTimeoutError(f"LLM provider request timed out after {self._timeout_seconds}s: {timeout_err}")
                if attempts > self._max_retries:
                    raise last_error
            except (LLMRateLimitError, LLMProviderError) as prov_err:
                raise prov_err
            except Exception as generic_err:
                last_error = LLMProviderError(f"Unexpected error communicating with LLM provider: {generic_err}")
                if attempts > self._max_retries:
                    raise last_error

        raise last_error or LLMProviderError("LLM generation failed after retries.")


# ── Global Singleton & Factory ────────────────────────────────────────────────

_provider_instance: Optional[BaseLLMProvider] = None


def get_llm_provider() -> BaseLLMProvider:
    """Dependency provider for LLM integration."""
    global _provider_instance
    if _provider_instance is None:
        provider_type = (settings.LLM_PROVIDER or "mock").lower().strip()
        if provider_type in ("openai", "generic_http") and settings.LLM_API_KEY:
            logger.info(f"Initializing OpenAILikeLLMProvider with model '{settings.LLM_MODEL}'")
            _provider_instance = OpenAILikeLLMProvider(
                api_key=settings.LLM_API_KEY,
                base_url=settings.LLM_BASE_URL,
                model=settings.LLM_MODEL,
                timeout_seconds=settings.LLM_TIMEOUT_SECONDS,
                max_retries=settings.LLM_MAX_RETRIES,
            )
        else:
            if provider_type != "mock" and not settings.LLM_API_KEY:
                logger.warning(f"LLM_PROVIDER='{provider_type}' was requested but LLM_API_KEY is not set. Falling back to MockLLMProvider.")
            _provider_instance = MockLLMProvider()
    return _provider_instance


def set_llm_provider(provider: BaseLLMProvider):
    """Overrides the global LLM provider instance (used extensively for unit tests)."""
    global _provider_instance
    _provider_instance = provider
