"""Persistence abstraction and MongoDB repository for ingested specifications and endpoints.

Provides reliable persistence, deterministic deduplication, bounded pagination,
rich filtering, and transactional/compensating write consistency for Part 4.2.
"""

from abc import ABC, abstractmethod
from datetime import datetime, timezone
import logging
import re
import threading
from typing import Any, Dict, List, Optional, Tuple
from pymongo import MongoClient, UpdateOne
from pymongo.errors import PyMongoError

from ..models.schemas import DocumentMetadata, NormalizedEndpoint

logger = logging.getLogger(__name__)


class BaseDocumentRepository(ABC):
    """Abstract persistence interface for API documents and normalized endpoints."""

    @abstractmethod
    def save_document(self, document: DocumentMetadata) -> DocumentMetadata:
        """Persists or updates document metadata."""
        pass

    @abstractmethod
    def get_document(self, document_id: str) -> Optional[DocumentMetadata]:
        """Retrieves document metadata by deterministic document ID."""
        pass

    @abstractmethod
    def get_document_by_content_hash(self, content_hash: str) -> Optional[DocumentMetadata]:
        """Retrieves document metadata matching a deterministic content hash."""
        pass

    @abstractmethod
    def get_document_by_service_name(self, service_name: str) -> Optional[DocumentMetadata]:
        """Retrieves latest document metadata for a given service name."""
        pass

    @abstractmethod
    def list_documents(
        self,
        page: int = 1,
        limit: Optional[int] = None,
        service_name: Optional[str] = None,
    ) -> List[DocumentMetadata]:
        """Retrieves persisted document metadata with optional filtering and bounded pagination."""
        pass

    @abstractmethod
    def count_documents(self, service_name: Optional[str] = None) -> int:
        """Counts total persisted documents matching criteria."""
        pass

    @abstractmethod
    def save_endpoints(self, endpoints: List[NormalizedEndpoint]) -> int:
        """Persists or updates a list of normalized endpoints. Returns count saved."""
        pass

    @abstractmethod
    def get_endpoints_by_document(
        self,
        document_id: str,
        method: Optional[str] = None,
        tag: Optional[str] = None,
        page: int = 1,
        limit: Optional[int] = None,
    ) -> List[NormalizedEndpoint]:
        """Retrieves endpoints belonging to a specific document."""
        pass

    @abstractmethod
    def count_endpoints_by_document(
        self,
        document_id: str,
        method: Optional[str] = None,
        tag: Optional[str] = None,
    ) -> int:
        """Counts endpoints belonging to a specific document."""
        pass

    @abstractmethod
    def list_endpoints(
        self,
        service_name: Optional[str] = None,
        method: Optional[str] = None,
        path: Optional[str] = None,
        tag: Optional[str] = None,
        page: int = 1,
        limit: Optional[int] = None,
    ) -> List[NormalizedEndpoint]:
        """Retrieves normalized endpoints across documents with flexible filtering."""
        pass

    @abstractmethod
    def count_endpoints(
        self,
        service_name: Optional[str] = None,
        method: Optional[str] = None,
        path: Optional[str] = None,
        tag: Optional[str] = None,
    ) -> int:
        """Counts normalized endpoints matching filter criteria."""
        pass

    @abstractmethod
    def get_endpoint_by_id(self, endpoint_id: str) -> Optional[NormalizedEndpoint]:
        """Retrieves a single normalized endpoint by deterministic ID."""
        pass

    @abstractmethod
    def delete_document(self, document_id: str) -> Tuple[bool, int]:
        """Deletes a document and its associated endpoints. Returns (deleted, endpoints_deleted_count)."""
        pass

    @abstractmethod
    def delete_endpoints_by_document(self, document_id: str) -> int:
        """Deletes all endpoints associated with a document. Returns count deleted."""
        pass

    @abstractmethod
    def save_document_and_endpoints(
        self,
        document: DocumentMetadata,
        endpoints: List[NormalizedEndpoint],
        replace_old: bool = False,
    ) -> Tuple[DocumentMetadata, int]:
        """Persists document metadata and endpoints in a consistent operation."""
        pass


class InMemoryDocumentRepository(BaseDocumentRepository):
    """In-memory repository implementation with thread-safety and atomic rollback."""

    def __init__(self):
        self._lock = threading.RLock()
        self._documents: Dict[str, DocumentMetadata] = {}
        self._endpoints: Dict[str, NormalizedEndpoint] = {}

    def save_document(self, document: DocumentMetadata) -> DocumentMetadata:
        with self._lock:
            now_iso = datetime.now(timezone.utc).isoformat()
            if not document.created_at:
                document.created_at = now_iso
            document.updated_at = now_iso
            self._documents[document.document_id] = document
            return document

    def get_document(self, document_id: str) -> Optional[DocumentMetadata]:
        with self._lock:
            return self._documents.get(document_id)

    def get_document_by_content_hash(self, content_hash: str) -> Optional[DocumentMetadata]:
        with self._lock:
            for doc in self._documents.values():
                if doc.content_hash == content_hash:
                    return doc
            return None

    def get_document_by_service_name(self, service_name: str) -> Optional[DocumentMetadata]:
        with self._lock:
            matching = [
                d for d in self._documents.values()
                if d.service_name.lower() == service_name.lower()
            ]
            if not matching:
                return None
            matching.sort(key=lambda d: d.created_at or "", reverse=True)
            return matching[0]

    def count_documents(self, service_name: Optional[str] = None) -> int:
        with self._lock:
            if not service_name:
                return len(self._documents)
            return sum(
                1 for d in self._documents.values()
                if d.service_name.lower() == service_name.lower()
            )

    def list_documents(
        self,
        page: int = 1,
        limit: Optional[int] = None,
        service_name: Optional[str] = None,
    ) -> List[DocumentMetadata]:
        with self._lock:
            docs = list(self._documents.values())
            if service_name:
                docs = [d for d in docs if d.service_name.lower() == service_name.lower()]
            docs.sort(key=lambda d: d.created_at or "", reverse=True)

            if limit is not None and limit > 0:
                skip = (page - 1) * limit
                return docs[skip : skip + limit]
            return docs

    def save_endpoints(self, endpoints: List[NormalizedEndpoint]) -> int:
        with self._lock:
            count = 0
            now_iso = datetime.now(timezone.utc).isoformat()
            for ep in endpoints:
                if not ep.created_at:
                    ep.created_at = now_iso
                ep.updated_at = now_iso
                self._endpoints[ep.id] = ep
                count += 1
            return count

    def get_endpoints_by_document(
        self,
        document_id: str,
        method: Optional[str] = None,
        tag: Optional[str] = None,
        page: int = 1,
        limit: Optional[int] = None,
    ) -> List[NormalizedEndpoint]:
        with self._lock:
            eps = [ep for ep in self._endpoints.values() if ep.document_id == document_id]
            if method:
                eps = [ep for ep in eps if ep.method.upper() == method.upper()]
            if tag:
                eps = [ep for ep in eps if any(t.lower() == tag.lower() for t in ep.tags)]
            eps.sort(key=lambda ep: (ep.path, ep.method))

            if limit is not None and limit > 0:
                skip = (page - 1) * limit
                return eps[skip : skip + limit]
            return eps

    def count_endpoints_by_document(
        self,
        document_id: str,
        method: Optional[str] = None,
        tag: Optional[str] = None,
    ) -> int:
        with self._lock:
            eps = [ep for ep in self._endpoints.values() if ep.document_id == document_id]
            if method:
                eps = [ep for ep in eps if ep.method.upper() == method.upper()]
            if tag:
                eps = [ep for ep in eps if any(t.lower() == tag.lower() for t in ep.tags)]
            return len(eps)

    def list_endpoints(
        self,
        service_name: Optional[str] = None,
        method: Optional[str] = None,
        path: Optional[str] = None,
        tag: Optional[str] = None,
        page: int = 1,
        limit: Optional[int] = None,
    ) -> List[NormalizedEndpoint]:
        with self._lock:
            eps = list(self._endpoints.values())
            if service_name:
                eps = [ep for ep in eps if ep.service_name.lower() == service_name.lower()]
            if method:
                eps = [ep for ep in eps if ep.method.upper() == method.upper()]
            if path:
                eps = [ep for ep in eps if ep.path.strip() == path.strip()]
            if tag:
                eps = [ep for ep in eps if any(t.lower() == tag.lower() for t in ep.tags)]
            eps.sort(key=lambda ep: (ep.service_name, ep.path, ep.method))

            if limit is not None and limit > 0:
                skip = (page - 1) * limit
                return eps[skip : skip + limit]
            return eps

    def count_endpoints(
        self,
        service_name: Optional[str] = None,
        method: Optional[str] = None,
        path: Optional[str] = None,
        tag: Optional[str] = None,
    ) -> int:
        with self._lock:
            eps = list(self._endpoints.values())
            if service_name:
                eps = [ep for ep in eps if ep.service_name.lower() == service_name.lower()]
            if method:
                eps = [ep for ep in eps if ep.method.upper() == method.upper()]
            if path:
                eps = [ep for ep in eps if ep.path.strip() == path.strip()]
            if tag:
                eps = [ep for ep in eps if any(t.lower() == tag.lower() for t in ep.tags)]
            return len(eps)

    def get_endpoint_by_id(self, endpoint_id: str) -> Optional[NormalizedEndpoint]:
        with self._lock:
            return self._endpoints.get(endpoint_id)

    def delete_endpoints_by_document(self, document_id: str) -> int:
        with self._lock:
            to_remove = [ep_id for ep_id, ep in self._endpoints.items() if ep.document_id == document_id]
            for ep_id in to_remove:
                del self._endpoints[ep_id]
            return len(to_remove)

    def delete_document(self, document_id: str) -> Tuple[bool, int]:
        with self._lock:
            deleted = False
            if document_id in self._documents:
                del self._documents[document_id]
                deleted = True
            deleted_eps = self.delete_endpoints_by_document(document_id)
            return (deleted, deleted_eps)

    def save_document_and_endpoints(
        self,
        document: DocumentMetadata,
        endpoints: List[NormalizedEndpoint],
        replace_old: bool = False,
    ) -> Tuple[DocumentMetadata, int]:
        with self._lock:
            # Snapshot for atomic rollback if failure occurs
            doc_snapshot = dict(self._documents)
            ep_snapshot = dict(self._endpoints)

            try:
                if replace_old:
                    # Clean up any document and endpoints for the same service
                    matching_docs = [
                        d for d in self._documents.values()
                        if d.service_name.lower() == document.service_name.lower()
                    ]
                    for md in matching_docs:
                        self.delete_document(md.document_id)
                else:
                    # Clean up old endpoints belonging to this document_id
                    self.delete_endpoints_by_document(document.document_id)

                document.endpoint_count = len(endpoints)
                now_iso = datetime.now(timezone.utc).isoformat()
                if not document.created_at:
                    document.created_at = now_iso
                document.updated_at = now_iso

                self.save_document(document)
                saved_count = self.save_endpoints(endpoints)
                return (document, saved_count)
            except Exception as err:
                # Rollback to snapshot
                self._documents = doc_snapshot
                self._endpoints = ep_snapshot
                logger.error(f"In-memory save failed, state rolled back: {err}")
                raise

    def clear(self):
        """Helper to reset in-memory state during tests."""
        with self._lock:
            self._documents.clear()
            self._endpoints.clear()


class MongoDocumentRepository(BaseDocumentRepository):
    """MongoDB persistence adapter for storing API documents and endpoints."""

    def __init__(
        self,
        uri: str,
        database_name: str = "component4",
        server_selection_timeout_ms: int = 5000,
        connect_timeout_ms: int = 10000,
        max_pool_size: int = 10,
    ):
        self.uri = uri
        self.database_name = database_name
        self.client = MongoClient(
            uri,
            serverSelectionTimeoutMS=server_selection_timeout_ms,
            connectTimeoutMS=connect_timeout_ms,
            maxPoolSize=max_pool_size,
        )
        self.db = self.client[database_name]
        self.docs_collection = self.db["api_documents"]
        self.endpoints_collection = self.db["api_endpoints"]
        self._ensure_indexes()

    def _ensure_indexes(self):
        """Creates unique and lookup indexes idempotently."""
        try:
            self.docs_collection.create_index("document_id", unique=True)
            self.docs_collection.create_index("content_hash")
            self.docs_collection.create_index("service_name")
            self.docs_collection.create_index([("created_at", -1)])

            self.endpoints_collection.create_index("id", unique=True)
            self.endpoints_collection.create_index("document_id")
            self.endpoints_collection.create_index("service_name")
            self.endpoints_collection.create_index([("method", 1), ("path", 1)])
            self.endpoints_collection.create_index("tags")
        except Exception as err:
            logger.warning(f"Could not initialize MongoDB indexes: {err}")

    def is_connected(self) -> bool:
        """Checks if MongoDB connection is active."""
        try:
            self.client.admin.command("ping")
            return True
        except Exception:
            return False

    def supports_transactions(self) -> bool:
        """Checks if MongoDB deployment is a replica set supporting multi-document transactions."""
        try:
            ismaster = self.client.admin.command("ismaster")
            return bool(ismaster.get("setName")) or bool(ismaster.get("msg") == "isdbgrid")
        except Exception:
            return False

    def save_document(self, document: DocumentMetadata) -> DocumentMetadata:
        try:
            now_iso = datetime.now(timezone.utc).isoformat()
            if not document.created_at:
                document.created_at = now_iso
            document.updated_at = now_iso

            doc_data = document.model_dump()
            self.docs_collection.replace_one(
                {"document_id": document.document_id},
                doc_data,
                upsert=True,
            )
            return document
        except PyMongoError as err:
            logger.error(f"Failed to persist document to MongoDB: {err}")
            raise

    def get_document(self, document_id: str) -> Optional[DocumentMetadata]:
        try:
            record = self.docs_collection.find_one({"document_id": document_id}, {"_id": 0})
            if record:
                return DocumentMetadata(**record)
            return None
        except PyMongoError as err:
            logger.error(f"Failed to retrieve document from MongoDB: {err}")
            raise

    def get_document_by_content_hash(self, content_hash: str) -> Optional[DocumentMetadata]:
        try:
            record = self.docs_collection.find_one({"content_hash": content_hash}, {"_id": 0})
            if record:
                return DocumentMetadata(**record)
            return None
        except PyMongoError as err:
            logger.error(f"Failed to retrieve document by content hash: {err}")
            raise

    def get_document_by_service_name(self, service_name: str) -> Optional[DocumentMetadata]:
        try:
            pattern = f"^{re.escape(service_name)}$"
            cursor = self.docs_collection.find(
                {"service_name": {"$regex": pattern, "$options": "i"}},
                {"_id": 0},
            ).sort("created_at", -1).limit(1)
            records = list(cursor)
            if records:
                return DocumentMetadata(**records[0])
            return None
        except PyMongoError as err:
            logger.error(f"Failed to retrieve document by service name: {err}")
            raise

    def count_documents(self, service_name: Optional[str] = None) -> int:
        try:
            query = {}
            if service_name:
                query["service_name"] = {"$regex": f"^{re.escape(service_name)}$", "$options": "i"}
            return self.docs_collection.count_documents(query)
        except PyMongoError as err:
            logger.error(f"Failed to count documents in MongoDB: {err}")
            raise

    def list_documents(
        self,
        page: int = 1,
        limit: Optional[int] = None,
        service_name: Optional[str] = None,
    ) -> List[DocumentMetadata]:
        try:
            query = {}
            if service_name:
                query["service_name"] = {"$regex": f"^{re.escape(service_name)}$", "$options": "i"}

            cursor = self.docs_collection.find(query, {"_id": 0}).sort("created_at", -1)
            if limit is not None and limit > 0:
                skip = (page - 1) * limit
                cursor = cursor.skip(skip).limit(limit)

            return [DocumentMetadata(**r) for r in cursor]
        except PyMongoError as err:
            logger.error(f"Failed to list documents from MongoDB: {err}")
            raise

    def save_endpoints(self, endpoints: List[NormalizedEndpoint]) -> int:
        if not endpoints:
            return 0
        try:
            now_iso = datetime.now(timezone.utc).isoformat()
            ops = []
            for ep in endpoints:
                if not ep.created_at:
                    ep.created_at = now_iso
                ep.updated_at = now_iso
                ops.append(UpdateOne({"id": ep.id}, {"$set": ep.model_dump()}, upsert=True))

            result = self.endpoints_collection.bulk_write(ops, ordered=False)
            return (result.upserted_count or 0) + (result.modified_count or 0) + (result.matched_count or 0)
        except PyMongoError as err:
            logger.error(f"Failed to persist endpoints to MongoDB: {err}")
            raise

    def get_endpoints_by_document(
        self,
        document_id: str,
        method: Optional[str] = None,
        tag: Optional[str] = None,
        page: int = 1,
        limit: Optional[int] = None,
    ) -> List[NormalizedEndpoint]:
        try:
            query: Dict[str, Any] = {"document_id": document_id}
            if method:
                query["method"] = method.upper()
            if tag:
                query["tags"] = {"$regex": f"^{re.escape(tag)}$", "$options": "i"}

            cursor = self.endpoints_collection.find(query, {"_id": 0}).sort([("path", 1), ("method", 1)])
            if limit is not None and limit > 0:
                skip = (page - 1) * limit
                cursor = cursor.skip(skip).limit(limit)

            return [NormalizedEndpoint(**r) for r in cursor]
        except PyMongoError as err:
            logger.error(f"Failed to retrieve endpoints by document from MongoDB: {err}")
            raise

    def count_endpoints_by_document(
        self,
        document_id: str,
        method: Optional[str] = None,
        tag: Optional[str] = None,
    ) -> int:
        try:
            query: Dict[str, Any] = {"document_id": document_id}
            if method:
                query["method"] = method.upper()
            if tag:
                query["tags"] = {"$regex": f"^{re.escape(tag)}$", "$options": "i"}
            return self.endpoints_collection.count_documents(query)
        except PyMongoError as err:
            logger.error(f"Failed to count endpoints by document: {err}")
            raise

    def list_endpoints(
        self,
        service_name: Optional[str] = None,
        method: Optional[str] = None,
        path: Optional[str] = None,
        tag: Optional[str] = None,
        page: int = 1,
        limit: Optional[int] = None,
    ) -> List[NormalizedEndpoint]:
        try:
            query: Dict[str, Any] = {}
            if service_name:
                query["service_name"] = {"$regex": f"^{re.escape(service_name)}$", "$options": "i"}
            if method:
                query["method"] = method.upper()
            if path:
                query["path"] = path.strip()
            if tag:
                query["tags"] = {"$regex": f"^{re.escape(tag)}$", "$options": "i"}

            cursor = self.endpoints_collection.find(query, {"_id": 0}).sort([
                ("service_name", 1),
                ("path", 1),
                ("method", 1),
            ])
            if limit is not None and limit > 0:
                skip = (page - 1) * limit
                cursor = cursor.skip(skip).limit(limit)

            return [NormalizedEndpoint(**r) for r in cursor]
        except PyMongoError as err:
            logger.error(f"Failed to list endpoints from MongoDB: {err}")
            raise

    def count_endpoints(
        self,
        service_name: Optional[str] = None,
        method: Optional[str] = None,
        path: Optional[str] = None,
        tag: Optional[str] = None,
    ) -> int:
        try:
            query: Dict[str, Any] = {}
            if service_name:
                query["service_name"] = {"$regex": f"^{re.escape(service_name)}$", "$options": "i"}
            if method:
                query["method"] = method.upper()
            if path:
                query["path"] = path.strip()
            if tag:
                query["tags"] = {"$regex": f"^{re.escape(tag)}$", "$options": "i"}
            return self.endpoints_collection.count_documents(query)
        except PyMongoError as err:
            logger.error(f"Failed to count endpoints in MongoDB: {err}")
            raise

    def get_endpoint_by_id(self, endpoint_id: str) -> Optional[NormalizedEndpoint]:
        try:
            record = self.endpoints_collection.find_one({"id": endpoint_id}, {"_id": 0})
            if record:
                return NormalizedEndpoint(**record)
            return None
        except PyMongoError as err:
            logger.error(f"Failed to get endpoint by id: {err}")
            raise

    def delete_endpoints_by_document(self, document_id: str) -> int:
        try:
            result = self.endpoints_collection.delete_many({"document_id": document_id})
            return result.deleted_count
        except PyMongoError as err:
            logger.error(f"Failed to delete endpoints for document {document_id}: {err}")
            raise

    def delete_document(self, document_id: str) -> Tuple[bool, int]:
        try:
            if self.supports_transactions():
                with self.client.start_session() as session:
                    with session.start_transaction():
                        doc_res = self.docs_collection.delete_one({"document_id": document_id}, session=session)
                        ep_res = self.endpoints_collection.delete_many({"document_id": document_id}, session=session)
                        return (doc_res.deleted_count > 0, ep_res.deleted_count)
            else:
                # Compensating sequence
                doc_res = self.docs_collection.delete_one({"document_id": document_id})
                ep_res = self.endpoints_collection.delete_many({"document_id": document_id})
                return (doc_res.deleted_count > 0, ep_res.deleted_count)
        except PyMongoError as err:
            logger.error(f"Failed to delete document and endpoints {document_id}: {err}")
            raise

    def save_document_and_endpoints(
        self,
        document: DocumentMetadata,
        endpoints: List[NormalizedEndpoint],
        replace_old: bool = False,
    ) -> Tuple[DocumentMetadata, int]:
        """Atomically saves document and endpoints, using replica set transactions or compensating writes."""
        document.endpoint_count = len(endpoints)
        now_iso = datetime.now(timezone.utc).isoformat()
        if not document.created_at:
            document.created_at = now_iso
        document.updated_at = now_iso

        if self.supports_transactions():
            try:
                with self.client.start_session() as session:
                    with session.start_transaction():
                        if replace_old:
                            matching = self.docs_collection.find(
                                {"service_name": {"$regex": f"^{re.escape(document.service_name)}$", "$options": "i"}},
                                session=session,
                            )
                            for m in matching:
                                self.endpoints_collection.delete_many({"document_id": m["document_id"]}, session=session)
                                self.docs_collection.delete_one({"document_id": m["document_id"]}, session=session)
                        else:
                            self.endpoints_collection.delete_many({"document_id": document.document_id}, session=session)

                        self.docs_collection.replace_one(
                            {"document_id": document.document_id},
                            document.model_dump(),
                            upsert=True,
                            session=session,
                        )

                        if endpoints:
                            ops = [
                                UpdateOne(
                                    {"id": ep.id},
                                    {"$set": {**ep.model_dump(), "created_at": ep.created_at or now_iso, "updated_at": now_iso}},
                                    upsert=True,
                                )
                                for ep in endpoints
                            ]
                            res = self.endpoints_collection.bulk_write(ops, ordered=False, session=session)
                            saved_count = (res.upserted_count or 0) + (res.modified_count or 0) + (res.matched_count or 0)
                        else:
                            saved_count = 0

                        return (document, saved_count)
            except PyMongoError as err:
                logger.error(f"MongoDB transaction failed: {err}")
                raise
        else:
            # Compensating write sequence for standalone MongoDB
            existing_doc = self.docs_collection.find_one({"document_id": document.document_id})
            try:
                if replace_old:
                    matching = list(self.docs_collection.find(
                        {"service_name": {"$regex": f"^{re.escape(document.service_name)}$", "$options": "i"}}
                    ))
                    for m in matching:
                        self.endpoints_collection.delete_many({"document_id": m["document_id"]})
                        self.docs_collection.delete_one({"document_id": m["document_id"]})
                else:
                    self.endpoints_collection.delete_many({"document_id": document.document_id})

                self.docs_collection.replace_one(
                    {"document_id": document.document_id},
                    document.model_dump(),
                    upsert=True,
                )

                if endpoints:
                    ops = [
                        UpdateOne(
                            {"id": ep.id},
                            {"$set": {**ep.model_dump(), "created_at": ep.created_at or now_iso, "updated_at": now_iso}},
                            upsert=True,
                        )
                        for ep in endpoints
                    ]
                    res = self.endpoints_collection.bulk_write(ops, ordered=False)
                    saved_count = (res.upserted_count or 0) + (res.modified_count or 0) + (res.matched_count or 0)
                else:
                    saved_count = 0

                return (document, saved_count)
            except Exception as err:
                logger.error(f"Compensating write error during endpoint save: {err}")
                # Roll back document if newly inserted
                if not existing_doc:
                    try:
                        self.docs_collection.delete_one({"document_id": document.document_id})
                        self.endpoints_collection.delete_many({"document_id": document.document_id})
                    except Exception as cleanup_err:
                        logger.warning(f"Failed to cleanup during rollback: {cleanup_err}")
                raise
