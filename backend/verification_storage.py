"""Read and atomically replace the single-writer verification JSON store."""

from contextlib import suppress
import json
import os
from pathlib import Path
from tempfile import NamedTemporaryFile


class VerificationStorageUnavailable(RuntimeError):
    """The existing verification file cannot safely be used."""


def resolve_verification_path(default_path):
    """Select a storage file without creating a directory or reading a dataset."""
    configured = os.environ.get("AGNI_VERIFIED_EVENTS_PATH")
    path = Path(configured or default_path)
    if configured and not path.is_absolute():
        raise VerificationStorageUnavailable("AGNI_VERIFIED_EVENTS_PATH must be an absolute path.")

    try:
        if os.environ.get("RAILWAY_SERVICE_ID"):
            mount = Path(os.environ.get("RAILWAY_VOLUME_MOUNT_PATH", ""))
            if not configured or not mount.is_absolute() or not mount.is_dir():
                raise VerificationStorageUnavailable("Configure verification storage on the attached Railway volume.")
            resolved_mount = mount.resolve()
            resolved_path = path.resolve()
            if not resolved_path.is_relative_to(resolved_mount) or resolved_path == resolved_mount:
                raise VerificationStorageUnavailable("The verification file must be inside the Railway volume.")
        if not path.parent.is_dir():
            raise VerificationStorageUnavailable("The verification storage directory is unavailable.")
    except VerificationStorageUnavailable:
        raise
    except (OSError, ValueError, RuntimeError) as exc:
        raise VerificationStorageUnavailable("Cannot check the verification storage directory.") from exc
    return path


def _reject_nonfinite(value):
    raise ValueError(f"{value} is not a JSON number")


def _validate_records(records):
    if not isinstance(records, list):
        raise ValueError("expected an array of verification records")

    for record in records:
        if not isinstance(record, dict):
            raise ValueError("expected a verification record object")
        label = record.get("label")
        if not isinstance(label, str) or not label.strip():
            raise ValueError("expected a verification label")
        event = record.get("event", {})
        features = record.get("features", {})
        snapshot = record.get("ai_snapshot")
        if not isinstance(event, dict) or not isinstance(features, dict):
            raise ValueError("expected event and features objects")
        if snapshot is not None and not isinstance(snapshot, dict):
            raise ValueError("expected an AI snapshot object or null")
        for event_id in (record.get("event_id"), features.get("event_id")):
            if event_id is not None and not isinstance(event_id, str):
                raise ValueError("expected an event ID string or null")


def read_verified_events(path):
    """Read the provisioned store, allowing a missing file only on local first run."""
    try:
        with open(path, "r", encoding="utf-8") as source:
            records = json.load(source, parse_constant=_reject_nonfinite)
        _validate_records(records)

        # Keep the existing legacy defaults. They are only applied in memory.
        for record in records:
            features = record.get("features", {})
            snapshot = record.setdefault("ai_snapshot", None)
            record["event_id"] = record.get("event_id") or features.get("event_id")
            record["verified"] = True
            record.setdefault("notes", features.get("analyst_notes") or "")
            record.setdefault("ai_snapshot_available", bool(snapshot))
            if "feature_vector_available" not in record:
                values = snapshot.get("features_used") if snapshot else None
                record["feature_vector_available"] = bool(values and len(values) == 13)
        return records
    except FileNotFoundError as exc:
        # An unreadable directory entry, such as a dangling symlink, is not a new store.
        try:
            os.lstat(path)
        except FileNotFoundError:
            if os.environ.get("RAILWAY_SERVICE_ID"):
                raise VerificationStorageUnavailable("The Railway verification file has not been provisioned.") from exc
            return []
        except OSError as stat_exc:
            raise VerificationStorageUnavailable("Cannot check the verification file.") from stat_exc
        raise VerificationStorageUnavailable("The verification file exists but cannot be opened.") from exc
    except (OSError, ValueError, TypeError, RecursionError) as exc:
        raise VerificationStorageUnavailable("Cannot read a valid verification dataset.") from exc


def write_verified_events(path, records):
    """Replace valid storage atomically. The caller serializes concurrent writers."""
    # Reject unreadable storage before attempting a write in its directory.
    read_verified_events(path)
    _validate_records(records)
    temp_path = None
    try:
        with NamedTemporaryFile(
            dir=os.path.dirname(os.path.abspath(path)),
            prefix="verified-events-", suffix=".tmp", mode="w", encoding="utf-8", delete=False,
        ) as target:
            temp_path = target.name
            json.dump(records, target, indent=2, allow_nan=False)
        # Protect a source that became unreadable while the replacement was staged.
        read_verified_events(path)
        os.replace(temp_path, path)
        temp_path = None
    except OSError:
        raise VerificationStorageUnavailable("Cannot write the verification dataset.") from None
    finally:
        if temp_path is not None:
            # Cleanup after a failed write can also be denied. Keep the original failure.
            with suppress(OSError):
                os.unlink(temp_path)
