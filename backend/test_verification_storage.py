"""Run against temporary JSON files without importing the application."""

from pathlib import Path
import os
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from backend import verification_storage as storage


VALID_JSON = b'[{"event_id":"EVT-TEST","label":"ACTIVE_FIRE","revision":"known-revision"}]'
REPLACEMENT = [{"event_id": "EVT-NEW", "label": "UNKNOWN", "revision": "new-revision"}]


class TestVerificationStorage(unittest.TestCase):
    def setUp(self):
        self.path = Path(self.enterContext(TemporaryDirectory())) / "verified_events.json"

    def file_state(self):
        stat = self.path.stat()
        return self.path.read_bytes(), stat.st_mtime_ns

    def assert_preserved(self, before):
        self.assertEqual(self.file_state(), before)
        self.assertEqual(list(self.path.parent.iterdir()), [self.path])

    def test_path_resolution_preserves_local_default_and_rejects_relative_override(self):
        with patch.dict(os.environ, clear=True):
            self.assertEqual(storage.resolve_verification_path(self.path), self.path)
            os.environ["AGNI_VERIFIED_EVENTS_PATH"] = "relative.json"
            with self.assertRaisesRegex(storage.VerificationStorageUnavailable, "absolute path"):
                storage.resolve_verification_path(self.path)
        self.assertFalse(self.path.exists())

    def test_railway_rejects_missing_mount_or_path_outside_volume(self):
        volume = self.path.parent / "volume"
        volume.mkdir()
        with patch.dict(os.environ, {"RAILWAY_SERVICE_ID": "synthetic"}, clear=True):
            with self.assertRaisesRegex(storage.VerificationStorageUnavailable, "attached Railway volume"):
                storage.resolve_verification_path(self.path)
            os.environ.update({
                "RAILWAY_VOLUME_MOUNT_PATH": str(volume),
                "AGNI_VERIFIED_EVENTS_PATH": str(self.path),
            })
            with self.assertRaisesRegex(storage.VerificationStorageUnavailable, "inside the Railway volume"):
                storage.resolve_verification_path(self.path)
            target = volume / self.path.name
            os.environ["AGNI_VERIFIED_EVENTS_PATH"] = str(target)
            self.assertEqual(storage.resolve_verification_path(self.path), target)
        self.assertFalse(target.exists())

    def test_valid_existing_json_keeps_legacy_defaults_and_revision(self):
        self.path.write_bytes(VALID_JSON)
        before = self.file_state()
        records = storage.read_verified_events(self.path)
        self.assertEqual(records, [{
            "event_id": "EVT-TEST",
            "label": "ACTIVE_FIRE",
            "revision": "known-revision",
            "verified": True,
            "notes": "",
            "ai_snapshot": None,
            "ai_snapshot_available": False,
            "feature_vector_available": False,
        }])
        self.assert_preserved(before)

    def test_missing_first_run_file_stays_absent_until_first_save(self):
        with patch.dict(os.environ, {"RAILWAY_SERVICE_ID": ""}):
            self.assertEqual(storage.read_verified_events(self.path), [])
            self.assertFalse(self.path.exists())
            storage.write_verified_events(self.path, REPLACEMENT)
            records = storage.read_verified_events(self.path)
        self.assertEqual(records[0]["event_id"], "EVT-NEW")
        self.assertEqual(records[0]["revision"], "new-revision")

    def test_railway_missing_file_cannot_be_read_or_created_by_save(self):
        with patch.dict(os.environ, {"RAILWAY_SERVICE_ID": "synthetic"}):
            with self.assertRaisesRegex(storage.VerificationStorageUnavailable, "has not been provisioned"):
                storage.read_verified_events(self.path)
            with patch.object(storage, "NamedTemporaryFile") as stage:
                with self.assertRaises(storage.VerificationStorageUnavailable):
                    storage.write_verified_events(self.path, REPLACEMENT)
            stage.assert_not_called()
        self.assertEqual(list(self.path.parent.iterdir()), [])

    def test_railway_save_does_not_replace_a_file_that_disappears_during_staging(self):
        self.path.write_bytes(VALID_JSON)
        preserved = self.path.with_suffix(".backup")
        real_dump = storage.json.dump

        def stage_then_move(records, target, **kwargs):
            real_dump(records, target, **kwargs)
            self.path.rename(preserved)

        with (
            patch.dict(os.environ, {"RAILWAY_SERVICE_ID": "synthetic"}),
            patch.object(storage.json, "dump", side_effect=stage_then_move),
        ):
            with self.assertRaisesRegex(storage.VerificationStorageUnavailable, "has not been provisioned"):
                storage.write_verified_events(self.path, REPLACEMENT)
        self.assertEqual(list(self.path.parent.iterdir()), [preserved])
        self.assertEqual(preserved.read_bytes(), VALID_JSON)

    def test_existing_empty_array_is_valid(self):
        self.path.write_bytes(b"[]\n")
        before = self.file_state()
        self.assertEqual(storage.read_verified_events(self.path), [])
        self.assert_preserved(before)

    def test_unparseable_or_wrong_shape_is_unavailable(self):
        for data in (
            b"", b'{"events":', b"\xff", b'{"events":[]}', b"[null]",
            b'[{"features":{"event_id":"EVT-TEST"}}]',
            b'[{"label":"UNKNOWN","features":[]}]',
            b'[{"label":"UNKNOWN","value":NaN}]',
        ):
            with self.subTest(data=data):
                self.path.write_bytes(data)
                before = self.file_state()
                with self.assertRaises(storage.VerificationStorageUnavailable):
                    storage.read_verified_events(self.path)
                self.assert_preserved(before)

    def test_permission_and_io_errors_leave_existing_file_untouched(self):
        self.path.write_bytes(VALID_JSON)
        before = self.file_state()
        for error in (PermissionError("test permission denied"), OSError("test read failure")):
            with self.subTest(error=type(error).__name__):
                with patch.object(storage, "open", side_effect=error, create=True):
                    with self.assertRaises(storage.VerificationStorageUnavailable) as result:
                        storage.read_verified_events(self.path)
                self.assertIs(result.exception.__cause__, error)
                self.assert_preserved(before)

    def test_open_missing_error_does_not_hide_an_existing_directory_entry(self):
        self.path.write_bytes(VALID_JSON)
        before = self.file_state()
        with patch.object(storage, "open", side_effect=FileNotFoundError, create=True):
            with self.assertRaises(storage.VerificationStorageUnavailable):
                storage.read_verified_events(self.path)
        self.assert_preserved(before)

    def test_refuses_to_replace_damage_detected_after_loading_valid_data(self):
        self.path.write_bytes(VALID_JSON)
        storage.read_verified_events(self.path)
        self.path.write_bytes(b'[{"event_id":')
        before = self.file_state()
        with self.assertRaises(storage.VerificationStorageUnavailable):
            storage.write_verified_events(self.path, REPLACEMENT)
        self.assert_preserved(before)

    def test_refuses_to_replace_an_unreadable_file(self):
        self.path.write_bytes(VALID_JSON)
        before = self.file_state()
        with (
            patch.object(storage, "open", side_effect=PermissionError, create=True),
            patch.object(storage, "NamedTemporaryFile") as stage,
        ):
            with self.assertRaises(storage.VerificationStorageUnavailable):
                storage.write_verified_events(self.path, REPLACEMENT)
        stage.assert_not_called()
        self.assert_preserved(before)

    def test_damage_during_staging_is_not_replaced(self):
        self.path.write_bytes(VALID_JSON)
        real_dump = storage.json.dump
        damaged = []

        def stage_then_damage(records, target, **kwargs):
            real_dump(records, target, **kwargs)
            self.path.write_bytes(b'{"incomplete":')
            damaged.append(self.file_state())

        with patch.object(storage.json, "dump", side_effect=stage_then_damage):
            with self.assertRaises(storage.VerificationStorageUnavailable):
                storage.write_verified_events(self.path, REPLACEMENT)
        self.assert_preserved(damaged[0])

    def test_temporary_file_creation_permission_failure_is_safe(self):
        self.path.write_bytes(VALID_JSON)
        before = self.file_state()
        with patch.object(storage, "NamedTemporaryFile", side_effect=PermissionError(str(self.path))):
            with self.assertRaises(storage.VerificationStorageUnavailable) as result:
                storage.write_verified_events(self.path, REPLACEMENT)
        self.assertEqual(str(result.exception), "Cannot write the verification dataset.")
        self.assert_preserved(before)

    def test_failed_atomic_replace_retains_the_old_bytes(self):
        self.path.write_bytes(VALID_JSON)
        before = self.file_state()
        with patch.object(storage.os, "replace", side_effect=OSError("test replacement failure")):
            with self.assertRaisesRegex(storage.VerificationStorageUnavailable, "Cannot write the verification dataset"):
                storage.write_verified_events(self.path, REPLACEMENT)
        self.assert_preserved(before)

    def test_serialization_programming_error_is_not_converted_to_storage_unavailability(self):
        self.path.write_bytes(VALID_JSON)
        before = self.file_state()
        with self.assertRaises(TypeError):
            storage.write_verified_events(self.path, [{**REPLACEMENT[0], "invalid": object()}])
        self.assert_preserved(before)

    def test_corrected_file_can_be_loaded_and_saved_explicitly(self):
        self.path.write_bytes(b"[")
        with self.assertRaises(storage.VerificationStorageUnavailable):
            storage.read_verified_events(self.path)
        self.path.write_bytes(VALID_JSON)
        before = self.file_state()
        self.assertEqual(storage.read_verified_events(self.path)[0]["revision"], "known-revision")
        self.assert_preserved(before)
        storage.write_verified_events(self.path, REPLACEMENT)
        self.assertEqual(storage.read_verified_events(self.path)[0]["revision"], "new-revision")
