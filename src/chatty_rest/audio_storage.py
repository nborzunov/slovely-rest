from __future__ import annotations

import logging
import threading
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Protocol

from chatty_rest.config import Settings

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class StoredAudio:
    key: str
    created_at: datetime
    size: int


class TemporaryAudioStore(Protocol):
    def put(self, data: bytes, content_type: str) -> StoredAudio: ...
    def get(self, key: str) -> bytes: ...
    def delete(self, key: str) -> None: ...
    def cleanup(self, older_than: datetime) -> int: ...


class InMemoryAudioStore:
    def __init__(self) -> None:
        self._objects: dict[str, tuple[bytes, datetime]] = {}
        self._lock = threading.Lock()

    def put(self, data: bytes, content_type: str) -> StoredAudio:
        del content_type
        key = f"temporary-audio/{uuid.uuid4().hex}"
        created_at = datetime.now(timezone.utc)
        with self._lock:
            self._objects[key] = (data, created_at)
        return StoredAudio(key, created_at, len(data))

    def get(self, key: str) -> bytes:
        with self._lock:
            return self._objects[key][0]

    def delete(self, key: str) -> None:
        with self._lock:
            self._objects.pop(key, None)

    def cleanup(self, older_than: datetime) -> int:
        with self._lock:
            keys = [key for key, (_, created_at) in self._objects.items() if created_at < older_than]
            for key in keys:
                del self._objects[key]
        return len(keys)


class S3TemporaryAudioStore:
    def __init__(self, *, endpoint: str, region: str, bucket: str, access_key: str, secret_key: str) -> None:
        import boto3

        self.bucket = bucket
        self.client = boto3.client(
            "s3",
            endpoint_url=endpoint,
            region_name=region,
            aws_access_key_id=access_key,
            aws_secret_access_key=secret_key,
        )

    def put(self, data: bytes, content_type: str) -> StoredAudio:
        key = f"temporary-audio/{uuid.uuid4().hex}"
        created_at = datetime.now(timezone.utc)
        self.client.put_object(Bucket=self.bucket, Key=key, Body=data, ContentType=content_type)
        logger.info("Temporary audio uploaded key=%s size=%s", key, len(data))
        return StoredAudio(key, created_at, len(data))

    def get(self, key: str) -> bytes:
        body = self.client.get_object(Bucket=self.bucket, Key=key)["Body"]
        return body.read()

    def delete(self, key: str) -> None:
        self.client.delete_object(Bucket=self.bucket, Key=key)
        logger.info("Temporary audio deleted key=%s", key)

    def cleanup(self, older_than: datetime) -> int:
        deleted = 0
        paginator = self.client.get_paginator("list_objects_v2")
        for page in paginator.paginate(Bucket=self.bucket, Prefix="temporary-audio/"):
            stale = [item["Key"] for item in page.get("Contents", []) if item["LastModified"] < older_than]
            if stale:
                self.client.delete_objects(Bucket=self.bucket, Delete={"Objects": [{"Key": key} for key in stale]})
                deleted += len(stale)
        logger.info("Temporary audio cleanup deleted=%s", deleted)
        return deleted


def create_temporary_audio_store(settings: Settings) -> TemporaryAudioStore | None:
    values = (settings.audio_storage_endpoint, settings.audio_storage_bucket, settings.audio_storage_access_key, settings.audio_storage_secret_key)
    if not any(values):
        return None
    if not all(values):
        raise ValueError("All AUDIO_STORAGE_* bucket credentials are required when temporary audio storage is enabled")
    return S3TemporaryAudioStore(
        endpoint=settings.audio_storage_endpoint,
        region=settings.audio_storage_region,
        bucket=settings.audio_storage_bucket,
        access_key=settings.audio_storage_access_key,
        secret_key=settings.audio_storage_secret_key,
    )


def cleanup_expired_audio(store: TemporaryAudioStore, retention_hours: int = 24) -> int:
    if retention_hours > 24 or retention_hours < 1:
        raise ValueError("Temporary audio retention must be between 1 and 24 hours")
    return store.cleanup(datetime.now(timezone.utc) - timedelta(hours=retention_hours))
