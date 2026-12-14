"""Focused checks for route authorization using offline ES256 tokens."""

from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from functools import partial
from importlib import import_module
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Barrier, Thread
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from fastapi.testclient import TestClient

from backend import main, supabase_auth, verification_storage
from backend.supabase_auth_test_support import SyntheticAuth, synthetic_auth

import geo_validation
import india_firms


VERIFY = "/verify-event"
SYNC = "/api/v1/hotspots/sync"
BACKFILL = "/api/v1/maintenance/backfill"
STATUS = "/api/v1/maintenance/status"
DATASET = "/verified-events/dataset"
EVENT_ID = "EVT-900001"
VERIFICATION_STATUS = f"/events/{EVENT_ID}/verification"
VERIFICATION_DETAILS = f"{VERIFICATION_STATUS}/details"
PUBLIC_VERIFICATION_FIELDS = {"event_id", "verified", "label", "verified_at", "updated_at"}
VERIFY_PAYLOAD = {"event_id": EVENT_ID, "label": "INDUSTRIAL_HEAT", "expected_revision": None}
ANALYSTS = ("618b71bb-1052-4942-86c5-bae2bcd63e04", "f032abca-db66-4070-bd1f-27d7de701719")
FIRMS_SOURCE = "VIIRS_NOAA20_NRT"
SEED_DATE = "2026-10-04"
SYNC_DATE = "2026-10-05"
firms_ingestion = import_module(main.FIRMSIngestionService.__module__)
ROUTES = (
    ("POST", VERIFY, "verification:write", VERIFY_PAYLOAD),
    ("POST", SYNC, "firms:sync", {"days": 3}),
    ("POST", BACKFILL, "maintenance:backfill", {"batch_size": 25}),
    ("GET", STATUS, "maintenance:read", None),
    ("GET", DATASET, "verification:read", None),
    ("GET", VERIFICATION_DETAILS, "verification:read", None),
)


def firms_observation(date, latitude, longitude):
    return {
        "acq_date": date, "acq_time": "0915", "latitude": latitude, "longitude": longitude,
        "satellite": "NOAA-20", "bright_ti4": 331.0, "bright_ti5": 297.0,
        "frp": 14.0, "confidence": "nominal", "daynight": "D",
    }


class TestRouteAuthorization(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(main.app)
        self.addCleanup(self.client.close)
        self.identity = self.enterContext(synthetic_auth(main.app))
        directory = Path(self.enterContext(TemporaryDirectory()))
        self.verification_file = directory / "verified_events.json"
        self.event_file = directory / "firms_india_events.json"
        self.observation_file = directory / "firms_india_observations.json"
        self.enterContext(patch.dict(os.environ, {
            "AGNI_EVENTS_PATH": str(self.event_file),
            "AGNI_OBSERVATIONS_PATH": str(self.observation_file),
        }))
        self.enterContext(patch.object(india_firms, "EXISTING_DIR", str(directory)))
        self.enterContext(patch.object(india_firms, "INDIA_DIR", str(directory)))
        self.enterContext(patch.object(main, "india_firms_manager", india_firms.IndiaFirmsManager()))
        self.database_file = directory / "hotspots.db"
        self.db = main.FIRMSDatabase(db_path=str(self.database_file), auto_seed=False)
        self.enterContext(patch.object(main, "firms_db", self.db))
        seed, error = firms_ingestion.normalize_firms_record(firms_observation(SEED_DATE, 15.0, 78.0), FIRMS_SOURCE)
        self.assertIsNone(error)
        self.assertEqual(self.db.insert_hotspots([seed]), (1, 0))
        self.original_rows = self.hotspot_rows()

        self.enterContext(patch.object(main, "VERIFICATION_FILE", str(self.verification_file)))
        self.enterContext(patch.dict(os.environ, {"AGNI_VERIFIED_EVENTS_PATH": str(self.verification_file)}))
        self.original_records = [{"dataset": "india", "event_id": EVENT_ID, "verified": True, "label": "UNKNOWN", "notes": "Existing note"}]
        main.save_verified_events(self.original_records)
        self.original_verification = self.verification_file.read_bytes(), self.verification_file.stat().st_mtime_ns
        self.persistence = self.enterContext(patch.object(main, "save_verified_events", wraps=main.save_verified_events))
        self.enterContext(patch.object(main, "VERIFIED_EVENTS", deepcopy(self.original_records)))
        self.original_maintenance_status = dict(main._MAINTENANCE_STATUS)
        self.enterContext(patch.object(main, "_MAINTENANCE_STATUS", dict(self.original_maintenance_status)))

        event = {
            "event_id": EVENT_ID,
            "centroid": {"latitude": 23.7, "longitude": 86.4},
            "classification": "UNKNOWN",
        }
        demo_event = {**event, "centroid": {"latitude": 22.4, "longitude": 87.2}}
        demo_cache = {"timestamp": 0, "events": [demo_event], "fires": []}
        india_cache = {"timestamp": 0, "events": [event], "fires": []}
        self.enterContext(patch.object(main, "DEMO_EVENTS_CACHE", demo_cache))
        self.enterContext(patch.object(main, "EVENTS_CACHE", demo_cache))
        self.enterContext(patch.object(main, "INDIA_EVENTS_CACHE", india_cache))
        self.enterContext(patch.object(main, "HOTSPOT_EVENT_LOOKUP", None))
        self.lookup = self.enterContext(patch.object(main, "find_event", wraps=main.find_event))
        self.enterContext(patch.object(main.ml_model_service, "predict_event", return_value={"status": "unavailable"}))
        self.enterContext(patch.object(main, "assess_event", return_value={}))
        self.ingestion = Mock(return_value={"status": "success"})
        self.enterContext(patch.object(
            main, "firms_sync_scheduler",
            SimpleNamespace(trigger_sync=self.ingestion, get_status=lambda: {"status": "success"}),
        ))
        self.enterContext(patch.object(main, "get_firms_map_key", return_value="synthetic-firms-key"))
        self.real_association = main.sync_fresh_firms_events
        self.associate = self.enterContext(patch.object(main, "sync_fresh_firms_events", return_value=2))
        self.worker = Mock()
        self.enterContext(patch.object(main, "threading", SimpleNamespace(Thread=self.worker)))

    def hotspot_rows(self):
        with self.db.get_connection() as connection:
            return [dict(row) for row in connection.execute("SELECT * FROM firms_hotspots ORDER BY id")]

    def assert_no_operations(self):
        self.assertEqual(main.VERIFIED_EVENTS, self.original_records)
        self.assertEqual(
            (self.verification_file.read_bytes(), self.verification_file.stat().st_mtime_ns),
            self.original_verification,
        )
        self.assertEqual(self.hotspot_rows(), self.original_rows)
        self.assertEqual(main._MAINTENANCE_STATUS, self.original_maintenance_status)
        self.assertFalse(self.event_file.exists())
        self.assertFalse(self.observation_file.exists())
        self.lookup.assert_not_called()
        self.persistence.assert_not_called()
        self.ingestion.assert_not_called()
        self.associate.assert_not_called()
        self.worker.assert_not_called()
        self.worker.return_value.start.assert_not_called()

    def assert_denied_for_all(self, status, headers=None):
        for method, path, _, payload in ROUTES:
            with self.subTest(path=path):
                response = self.client.request(method, path, json=payload, headers=headers)
                self.assertEqual(response.status_code, status)
                if status == 401:
                    self.assertEqual(response.headers["www-authenticate"], "Bearer")
                self.assert_no_operations()

    def test_anonymous_requests_are_challenged_even_without_issuer_configuration(self):
        with patch.dict(main.app.dependency_overrides, clear=True), patch.dict(os.environ, {"AGNI_SUPABASE_ISSUER": ""}):
            self.assert_denied_for_all(401)

    def test_invalid_bearer_token_is_challenged(self):
        self.assert_denied_for_all(401, {"Authorization": "Bearer malformed"})

    def test_forged_es256_token_with_all_permissions_is_challenged(self):
        wrong_signer = SyntheticAuth()
        headers = wrong_signer.headers(*(route[2] for route in ROUTES), aal="aal2")
        self.assert_denied_for_all(401, headers)

    def test_signed_token_from_foreign_issuer_is_challenged(self):
        headers = self.identity.headers(
            *(route[2] for route in ROUTES), aal="aal2", issuer="https://foreign-project.invalid/auth/v1",
        )
        self.assert_denied_for_all(401, headers)

    def test_signed_token_with_empty_permissions_is_denied(self):
        self.assert_denied_for_all(403, self.identity.headers(aal="aal2"))

    def test_analyst_permissions_cannot_access_operator_routes_even_with_aal2(self):
        headers = self.identity.headers("verification:read", "verification:write", aal="aal2")
        for method, path, _, payload in ROUTES[1:4]:
            with self.subTest(path=path):
                response = self.client.request(method, path, json=payload, headers=headers)
                self.assertEqual(response.status_code, 403)
                self.assert_no_operations()

    def test_valid_token_with_wrong_permission_is_denied(self):
        for method, path, permission, payload in ROUTES:
            with self.subTest(path=path):
                wrong_permission = "verification:write" if permission == "verification:read" else "verification:read"
                response = self.client.request(
                    method, path, json=payload, headers=self.identity.headers(wrong_permission, aal="aal2")
                )
                self.assertEqual(response.status_code, 403)
                self.assert_no_operations()

    def test_aal1_is_denied_for_manual_sync_and_backfill(self):
        for method, path, permission, payload in ROUTES[1:3]:
            with self.subTest(path=path):
                response = self.client.request(method, path, json=payload, headers=self.identity.headers(permission))
                self.assertEqual(response.status_code, 403)
                self.assert_no_operations()

    def test_unavailable_jwks_returns_503_without_internal_details(self):
        unavailable = supabase_auth.VerificationUnavailable("synthetic internal JWKS failure")
        with patch.object(supabase_auth, "_load_signing_keys", side_effect=unavailable):
            self.assert_denied_for_all(
                503, self.identity.headers(*(route[2] for route in ROUTES), aal="aal2")
            )
            response = self.client.get(STATUS, headers=self.identity.headers("maintenance:read"))
            self.assertEqual(response.json(), {"detail": "Authentication temporarily unavailable"})

    def test_authorized_verification_reaches_persistence(self):
        expected_revision = self.read_verification()["revision"]
        self.lookup.reset_mock()
        payload = {**VERIFY_PAYLOAD, "notes": "Synthetic analyst decision", "expected_revision": expected_revision}
        response = self.client.post(VERIFY, json=payload, headers=self.identity.headers("verification:write"))
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertEqual(data["event_id"], EVENT_ID)
        self.assertEqual(data["label"], "INDUSTRIAL_HEAT")
        self.assertTrue(data["replaced_existing"])
        self.lookup.assert_called_once_with(EVENT_ID, mode="india")
        self.persistence.assert_called_once_with(main.VERIFIED_EVENTS)
        records = json.loads(self.verification_file.read_text(encoding="utf-8"))
        details = self.client.get(VERIFICATION_DETAILS, headers=self.identity.headers("verification:read"))
        self.assertEqual(details.status_code, 200)
        self.assertEqual(records, [details.json()["record"]])
        self.assertEqual(details.json()["revision"], data["revision"])
        self.assertNotEqual(data["revision"], expected_revision)
        self.assertEqual(records[0]["notes"], payload["notes"])
        self.assertEqual(set(data["record"]), PUBLIC_VERIFICATION_FIELDS | {"event"})
        self.assertNotIn(payload["notes"], response.text)
        self.assertEqual(response.headers["cache-control"], "private, no-store")
        self.assertEqual(records[0]["event_id"], EVENT_ID)
        self.assertEqual(records[0]["event"]["latitude"], 23.7)
        self.assertEqual(records[0]["event"]["longitude"], 86.4)

    def read_verification(self, subject=ANALYSTS[0], mode="india"):
        return self.client.get(
            VERIFICATION_DETAILS, params={"mode": mode}, headers=self.identity.headers("verification:read", subject=subject)
        ).raise_for_status().json()

    def write_verification(self, revision, notes, label, subject=ANALYSTS[0], mode="india"):
        return self.client.post(
            VERIFY, json={**VERIFY_PAYLOAD, "expected_revision": revision, "label": label, "notes": notes, "mode": mode},
            headers=self.identity.headers("verification:write", subject=subject),
        )

    def test_same_event_id_has_independent_decisions_and_revisions_in_both_datasets(self):
        india = self.read_verification()
        self.assertFalse(self.read_verification(mode="demo")["verified"])
        self.assert_verification_conflict(self.write_verification(india["revision"], "Wrong dataset", "ACTIVE_FIRE", mode="east"), "missing")
        demo = self.write_verification(None, "Demo decision", "INDUSTRIAL_HEAT", mode="demo")
        self.assertEqual(demo.status_code, 200)
        self.assertFalse(demo.json()["replaced_existing"])
        self.assertEqual(demo.json()["dataset_count"], 1)
        india_update = self.write_verification(india["revision"], "India decision", "ACTIVE_FIRE", mode="all_india")
        self.assertEqual(india_update.status_code, 200)

        saved = self.file_state(self.verification_file)
        self.assert_verification_conflict(self.write_verification(demo.json()["revision"], "Wrong revision", "UNKNOWN"), "stale")
        self.assert_verification_conflict(self.write_verification(india["revision"], "Stale revision", "UNKNOWN"), "stale")
        self.assert_verification_conflict(self.write_verification(None, "Duplicate demo", "UNKNOWN", mode="demo"), "already_exists")
        self.assertEqual(self.file_state(self.verification_file), saved)

        main._initialize_verification_store()
        reader = self.identity.headers("verification:read")
        for mode, label, notes, latitude in (
            ("india", "ACTIVE_FIRE", "India decision", 23.7),
            ("eastern_india", "INDUSTRIAL_HEAT", "Demo decision", 22.4),
        ):
            with self.subTest(mode=mode):
                record = self.read_verification(mode=mode)
                self.assertEqual(record["notes"], notes)
                self.assertEqual(record["record"]["dataset"], mode)
                self.assertEqual(record["record"]["event"]["latitude"], latitude)
                status = self.client.get(VERIFICATION_STATUS, params={"mode": mode}).json()
                self.assertEqual(status["label"], label)
                self.assertNotIn("notes", status)
                summary = self.client.get("/verified-events", params={"mode": mode}).json()
                self.assertEqual([item["label"] for item in summary["events"]], [label])
                export = self.client.get(DATASET, params={"mode": mode}, headers=reader).json()
                self.assertEqual([item["dataset"] for item in export["records"]], [mode])
        self.assertEqual(self.file_state(self.verification_file), saved)

    def test_unassigned_legacy_decision_remains_in_protected_inventory(self):
        legacy = {"event_id": EVENT_ID, "label": "UNKNOWN", "notes": "Dataset needs owner review"}
        self.verification_file.write_text(json.dumps([legacy]), encoding="utf-8")
        main._initialize_verification_store()
        reader = self.identity.headers("verification:read")
        record = self.client.get(DATASET, headers=reader).json()["records"][0]
        self.assertEqual(record["notes"], legacy["notes"])
        self.assertNotIn("dataset", record)
        for mode in ("india", "eastern_india"):
            self.assertFalse(self.read_verification(mode=mode)["verified"])
            self.assertEqual(self.client.get("/verified-events", params={"mode": mode}).json()["events"], [])
            self.assert_verification_conflict(self.write_verification(record["revision"], "Unsafe reassignment", "UNKNOWN", mode=mode), "missing")
        created = self.write_verification(None, "New India decision", "ACTIVE_FIRE")
        self.assertEqual(created.status_code, 200)
        self.assertEqual(self.client.get(DATASET, headers=reader).json()["records"][0], record)

    def test_explicit_event_links_never_resolve_the_other_datasets_landmark(self):
        landmark = "EVT-000029"
        for cache in (main.DEMO_EVENTS_CACHE, main.INDIA_EVENTS_CACHE):
            cache["events"][0]["event_id"] = landmark
        path = f"/events/{landmark}/verification"
        self.assertEqual(main.find_event(landmark, mode="india")["centroid"]["latitude"], 23.7)
        self.assertEqual(main.find_event(landmark)["centroid"]["latitude"], 22.4)
        main.INDIA_EVENTS_CACHE["events"] = [{"event_id": EVENT_ID}]
        self.assertEqual(self.client.get(path, params={"mode": "india"}).status_code, 404)
        self.assertEqual(self.client.get(path, params={"mode": "demo"}).status_code, 200)
        self.assertEqual(self.client.get(path, params={"mode": "unknown"}).status_code, 400)
        self.assertEqual(self.write_verification(None, "Invalid dataset", "ACTIVE_FIRE", mode="unknown").status_code, 400)
        self.persistence.assert_not_called()

    def file_state(self, path):
        return path.read_bytes(), path.stat().st_mtime_ns

    def assert_no_storage_change(self, json_state, database_state):
        self.assertEqual(self.file_state(self.verification_file), json_state)
        self.assertEqual(self.file_state(self.database_file), database_state)
        self.assertEqual(self.hotspot_rows(), self.original_rows)
        self.assertEqual(list(self.verification_file.parent.glob("verified-events-*.tmp")), [])

    def assert_verification_conflict(self, response, reason):
        self.assertEqual(response.status_code, 409)
        detail = response.json()["detail"]
        self.assertEqual(detail["code"], "verification_conflict")
        self.assertEqual(detail["reason"], reason)
        self.assertTrue(detail["message"])

    def assert_verification_unavailable(self, response):
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json(), {
            "detail": {
                "code": "verification_store_unavailable",
                "message": "Verification storage is unavailable.",
            },
        })

    def test_unreadable_verification_store_blocks_reads_and_writes_until_reinitialized(self):
        self.verification_file.write_bytes(b'[{"event_id":')
        damaged = self.file_state(self.verification_file)
        database_state = self.file_state(self.database_file)
        main._initialize_verification_store()

        for path in ("/verified-events", DATASET, VERIFICATION_STATUS, VERIFICATION_DETAILS):
            with self.subTest(path=path):
                response = self.client.get(path, headers=self.identity.headers("verification:read"))
                self.assert_verification_unavailable(response)
        self.assert_verification_unavailable(self.write_verification(None, "Not a new store", "ACTIVE_FIRE"))
        self.assert_no_storage_change(damaged, database_state)
        self.persistence.assert_not_called()
        self.lookup.assert_not_called()

        # Simulate an operator restoring the original bytes with the service stopped.
        self.verification_file.write_bytes(self.original_verification[0])
        restored = self.file_state(self.verification_file)
        self.assert_verification_unavailable(self.client.get("/verified-events"))
        self.assert_no_storage_change(restored, database_state)

        # Reinitialize as startup would. The restored file is read, without rewriting it.
        main._initialize_verification_store()
        self.assertEqual(self.read_verification()["notes"], self.original_records[0]["notes"])
        self.assert_no_storage_change(restored, database_state)
        self.persistence.assert_not_called()

    def test_damaged_on_disk_verification_store_is_never_replaced_by_cached_records(self):
        existing = self.read_verification()
        self.verification_file.write_bytes(b'[{"event_id":')
        damaged = self.file_state(self.verification_file)
        database_state = self.file_state(self.database_file)

        self.assert_verification_unavailable(
            self.write_verification(existing["revision"], "Unsafe update", "ACTIVE_FIRE")
        )
        self.assert_no_storage_change(damaged, database_state)
        self.assert_verification_unavailable(self.client.get("/verified-events"))
        self.assert_verification_unavailable(self.write_verification(None, "Unsafe create", "ACTIVE_FIRE"))
        self.persistence.assert_called_once()

    def test_two_analysts_cannot_overwrite_the_same_revision(self):
        first_view = self.read_verification(ANALYSTS[0])
        second_view = self.read_verification(ANALYSTS[1])
        self.assertEqual(first_view["revision"], second_view["revision"])

        first = self.write_verification(first_view["revision"], "First analyst notes", "ACTIVE_FIRE")
        self.assertEqual(first.status_code, 200)
        self.assertNotEqual(first_view["revision"], first.json()["revision"])
        json_state = self.file_state(self.verification_file)
        database_state = self.file_state(self.database_file)

        stale = self.write_verification(second_view["revision"], "Stale notes", "UNKNOWN", ANALYSTS[1])
        self.assert_verification_conflict(stale, "stale")
        self.assert_no_storage_change(json_state, database_state)
        saved = self.read_verification(ANALYSTS[1])
        self.assertEqual(saved["notes"], "First analyst notes")
        self.assertEqual(saved["label"], "ACTIVE_FIRE")
        self.assertEqual(saved["revision"], first.json()["revision"])
        self.assertEqual(json.loads(json_state[0]), [saved["record"]])
        self.assertEqual(self.persistence.call_count, 1)

    def test_duplicate_create_and_missing_precondition_leave_storage_untouched(self):
        with patch.object(main, "VERIFIED_EVENTS", []):
            created = self.write_verification(None, "Initial decision", "ACTIVE_FIRE")
            self.assertEqual(created.status_code, 200)
            self.assertFalse(created.json()["replaced_existing"])
            json_state = self.file_state(self.verification_file)
            database_state = self.file_state(self.database_file)
            duplicate = self.write_verification(None, "Duplicate notes", "UNKNOWN", ANALYSTS[1])
            self.assert_verification_conflict(duplicate, "already_exists")
            response = self.client.post(
                VERIFY, json={"event_id": EVENT_ID, "label": "UNKNOWN"},
                headers=self.identity.headers("verification:write"),
            )
            self.assertEqual(response.status_code, 428)
            self.assertEqual(response.json()["detail"]["code"], "verification_precondition_required")
            self.assert_no_storage_change(json_state, database_state)
            self.assertEqual(self.read_verification()["notes"], "Initial decision")
            self.assertEqual(self.persistence.call_count, 1)

    def test_update_with_no_current_record_cannot_create_one(self):
        json_state = self.file_state(self.verification_file)
        database_state = self.file_state(self.database_file)
        with patch.object(main, "VERIFIED_EVENTS", []):
            response = self.write_verification("a" * 32, "No current record", "ACTIVE_FIRE")
            self.assert_verification_conflict(response, "missing")
            self.assertEqual(main.VERIFIED_EVENTS, [])
        self.assert_no_storage_change(json_state, database_state)
        self.persistence.assert_not_called()

    def test_concurrent_verification_updates_recheck_revision_inside_lock(self):
        revision = self.read_verification()["revision"]
        database_state = self.file_state(self.database_file)
        both_prechecked = Barrier(2)

        def assess(*args, **kwargs):
            both_prechecked.wait(timeout=10)
            return {}

        self.assess = main.assess_event
        self.assess.side_effect = assess
        labels = ("ACTIVE_FIRE", "WILDLAND_FIRE")
        notes = ("Concurrent analyst one", "Concurrent analyst two")
        with ThreadPoolExecutor(max_workers=2) as workers:
            futures = [
                workers.submit(self.write_verification, revision, note, label, analyst)
                for note, label, analyst in zip(notes, labels, ANALYSTS)
            ]
            results = [future.result(timeout=15) for future in futures]
        self.assertEqual(sorted(result.status_code for result in results), [200, 409])
        self.assertFalse(both_prechecked.broken)
        winner = next(i for i, result in enumerate(results) if result.status_code == 200)
        self.assert_verification_conflict(results[1 - winner], "stale")
        saved = self.read_verification()
        self.assertEqual(saved["revision"], results[winner].json()["revision"])
        self.assertEqual((saved["label"], saved["notes"]), (labels[winner], notes[winner]))
        self.assertEqual(json.loads(self.verification_file.read_bytes()), [saved["record"]])
        self.assertEqual(self.file_state(self.database_file), database_state)
        self.assertEqual(list(self.verification_file.parent.glob("verified-events-*.tmp")), [])
        self.assertEqual(self.persistence.call_count, 1)

    def test_verification_write_failure_returns_safe_503_and_preserves_decision(self):
        main._initialize_verification_store()
        before = self.read_verification()
        json_state = self.file_state(self.verification_file)
        database_state = self.file_state(self.database_file)
        for module, operation in ((verification_storage, "NamedTemporaryFile"), (verification_storage.os, "replace")):
            with self.subTest(operation=operation):
                detail = f"Synthetic write denied at {self.verification_file}"
                with (
                    patch.object(module, operation, side_effect=PermissionError(detail)) as denied,
                    self.assertLogs("agnivision", level="ERROR") as logs,
                ):
                    response = self.write_verification(before["revision"], "Uncommitted notes", "ACTIVE_FIRE")
                    self.assert_verification_unavailable(response)
                    denied.assert_called_once()
                self.assertNotIn(detail, "\n".join(logs.output))
                self.assertNotIn(str(self.verification_file), "\n".join(logs.output))
                self.assert_verification_unavailable(self.client.get("/verified-events"))
                self.assert_no_storage_change(json_state, database_state)
                main._initialize_verification_store()
                self.assertEqual(self.read_verification(), before)

    def test_authorized_sync_runs_only_with_aal2(self):
        response = self.client.post(SYNC, json={"days": 3}, headers=self.identity.headers("firms:sync", aal="aal2"))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["new_persistent_events"], 2)
        self.ingestion.assert_called_once_with(
            is_manual=True, days=3, start_date=None, end_date=None, sources=None, bbox=None
        )
        self.associate.assert_called_once_with()

    def test_authorized_sync_persists_ingested_and_associated_hotspots(self):
        upstream = Mock()
        upstream.fetch_chunk_csv.return_value = ([
            firms_observation(SYNC_DATE, 23.7, 86.4),
            firms_observation(SYNC_DATE, 23.701, 86.4),
        ], None)
        ingestion = main.FIRMSIngestionService(client=upstream, db=self.db)
        scheduler = main.FIRMSAutoSyncScheduler(ingestion_service=ingestion, enabled=False)
        scheduler.post_sync_hook = partial(self.real_association, db=self.db)
        with (
            patch.object(firms_ingestion, "validate_geographic_domain", return_value={"state": "Jharkhand", "domain": "LAND"}),
            patch.object(main, "firms_sync_scheduler", scheduler),
            patch.object(main, "sync_fresh_firms_events", self.real_association),
        ):
            response = self.client.post(
                SYNC, json={"start_date": SYNC_DATE, "end_date": SYNC_DATE, "sources": [FIRMS_SOURCE]},
                headers=self.identity.headers("firms:sync", aal="aal2"),
            )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["inserted"], 2)
        upstream.fetch_chunk_csv.assert_called_once()
        rows = [row for row in self.hotspot_rows() if row["acq_date"] == SYNC_DATE]
        self.assertEqual(len(rows), 2)
        associated_id = rows[0]["event_id"]
        self.assertTrue(associated_id)
        self.assertEqual(rows[1]["event_id"], associated_id)
        events = json.loads(self.event_file.read_text(encoding="utf-8"))["events"]
        self.assertIn(associated_id, {event["event_id"] for event in events})
        observations = json.loads(self.observation_file.read_text(encoding="utf-8"))["fires"]
        self.assertEqual({row["raw_hash"] for row in rows}, {obs["raw_hash"] for obs in observations if obs["acq_date"] == SYNC_DATE})

    def test_authorized_busy_sync_preserves_409(self):
        self.ingestion.return_value = {"status": "busy"}
        response = self.client.post(SYNC, headers=self.identity.headers("firms:sync", aal="aal2"))
        self.assertEqual(response.status_code, 409)
        self.assertIn("already in progress", response.json()["detail"])
        self.associate.assert_not_called()

    def test_authorized_aal2_backfill_starts_worker(self):
        response = self.client.post(
            BACKFILL, json={"batch_size": 25}, headers=self.identity.headers("maintenance:backfill", aal="aal2")
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["status"], "started")
        self.worker.assert_called_once_with(
            target=main.run_database_maintenance_job,
            kwargs={"batch_size": 25, "start_date": None, "end_date": None},
            daemon=True,
        )
        self.worker.return_value.start.assert_called_once_with()

    def test_authorized_backfill_worker_updates_disposable_sqlite_and_status(self):
        threads = []

        def create_worker(**kwargs):
            worker = Thread(**kwargs)
            threads.append(worker)
            return worker

        self.worker.side_effect = create_worker
        with (
            patch.object(geo_validation, "validate_geographic_domain", return_value={"state": "Telangana", "domain": "LAND"}),
            patch.object(main, "sync_fresh_firms_events", self.real_association),
        ):
            try:
                response = self.client.post(
                    BACKFILL, json={"batch_size": 25}, headers=self.identity.headers("maintenance:backfill", aal="aal2")
                )
            finally:
                for worker in threads:
                    if worker.ident is not None:
                        worker.join()
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["status"], "started")
        self.assertEqual(len(threads), 1)
        self.assertIsNotNone(threads[0].ident)
        self.assertFalse(threads[0].is_alive())
        before = self.original_rows[0]
        self.assertIsNone(before["state"])
        rows = self.hotspot_rows()
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["raw_hash"], before["raw_hash"])
        self.assertEqual(rows[0]["state"], "Telangana")
        status = self.client.get(STATUS, headers=self.identity.headers("maintenance:read"))
        self.assertEqual(status.status_code, 200)
        maintenance = status.json()["maintenance"]
        self.assertEqual(maintenance["state_backfilled"], 1)
        self.assertFalse(maintenance["is_running"])
        self.assertIsNone(maintenance["error"])

    def test_authorized_maintenance_read_does_not_require_aal2(self):
        response = self.client.get(STATUS, headers=self.identity.headers("maintenance:read"))
        self.assertEqual(response.status_code, 200)
        self.assertIn("maintenance", response.json())
        self.assert_no_operations()

    def test_authorized_dataset_read_returns_full_record_without_writes(self):
        record = {"event_id": EVENT_ID, "verified": True, "label": "INDUSTRIAL_HEAT", "notes": "Disposable test note"}
        with patch.object(main, "VERIFIED_EVENTS", [record]):
            response = self.client.get(DATASET, headers=self.identity.headers("verification:read"))
        self.assertEqual(response.status_code, 200)
        returned, = response.json()["records"]
        self.assertRegex(returned["revision"], r"^[0-9a-f]{64}$")
        self.assertEqual({k: v for k, v in returned.items() if k != "revision"}, record)
        self.assertEqual(response.headers["cache-control"], "private, no-store")
        self.assert_no_operations()

    def test_public_projections_and_authorized_details_share_the_same_record(self):
        record = {
            "dataset": "india",
            "event_id": EVENT_ID,
            "label": "INDUSTRIAL_HEAT",
            "verified": True,
            "verified_at": "2026-10-04T09:30:00Z",
            "updated_at": "2026-10-05T10:00:00Z",
            "notes": "Synthetic private review",
            "features": {"analyst_notes": "Synthetic private review", "vector": [2, 3]},
            "ai_snapshot": {"ml_class": "FOREST_FIRE", "features_used": [2, 3], "evidence": {"internal": 5}},
            "system_classification_at_review": "FOREST_FIRE",
            "ai_snapshot_available": True,
            "feature_vector_available": True,
            "internal_audit_field": "Synthetic private actor",
            "event": {
                "latitude": 23.7, "longitude": 86.4, "acq_date": SEED_DATE, "acq_time": "0915",
                "source": "Unapproved source metadata", "internal": {"analyst": "Synthetic private actor"},
            },
        }
        summary = {
            "event_id": EVENT_ID,
            "label": "INDUSTRIAL_HEAT",
            "verified": True,
            "verified_at": record["verified_at"],
            "updated_at": record["updated_at"],
        }
        expected_status = {**summary, "status": "VERIFIED"}
        expected_list = {
            "ok": True, "count": 1, "events": [{
                **summary,
                "event": {"latitude": 23.7, "longitude": 86.4, "acq_date": SEED_DATE, "acq_time": "0915"},
            }],
        }
        reader = self.identity.headers("verification:read")
        with patch.object(main, "VERIFIED_EVENTS", [record]):
            for headers in (None, reader):
                with self.subTest(authenticated=bool(headers)):
                    listing = self.client.get("/verified-events", headers=headers)
                    status = self.client.get(VERIFICATION_STATUS, headers=headers)
                    self.assertEqual(listing.status_code, 200)
                    self.assertEqual(status.status_code, 200)
                    self.assertEqual(listing.json(), expected_list)
                    self.assertEqual(status.json(), expected_status)
            details = self.client.get(VERIFICATION_DETAILS, headers=reader)
            dataset = self.client.get(DATASET, headers=reader)
        self.assertEqual(details.status_code, 200)
        self.assertEqual(details.headers["cache-control"], "private, no-store")
        self.assertEqual(details.json(), {
            **expected_status,
            "revision": details.json()["revision"],
            **{key: record[key] for key in (
                "notes", "ai_snapshot", "system_classification_at_review",
                "ai_snapshot_available", "feature_vector_available",
            )},
            "record": record,
        })
        self.assertEqual(dataset.status_code, 200)
        self.assertRegex(details.json()["revision"], r"^[0-9a-f]{64}$")
        self.assertEqual(dataset.json()["records"], [dict(record, revision=details.json()["revision"])])
        self.persistence.assert_not_called()

    def test_public_summary_projects_legacy_records_and_rejects_nested_field_values(self):
        private = {"analyst_notes": "Synthetic private review"}
        legacy_record = {
            "dataset": "india",
            "features": {"event_id": EVENT_ID, **private},
            "label": "UNKNOWN",
            "verified_at": private,
            "event": {"latitude": "23.7", "longitude": "86.4", "acq_date": private, "acq_time": 915},
        }
        with patch.object(main, "VERIFIED_EVENTS", [legacy_record]):
            response = self.client.get("/verified-events")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["events"], [{
            "event_id": EVENT_ID, "verified": True, "label": "UNKNOWN", "verified_at": None, "updated_at": None,
            "event": {"latitude": 23.7, "longitude": 86.4, "acq_date": None, "acq_time": "915"},
        }])

    def test_public_status_and_private_details_for_unverified_and_unknown_events(self):
        reader = self.identity.headers("verification:read")
        with patch.object(main, "VERIFIED_EVENTS", []):
            status = self.client.get(VERIFICATION_STATUS)
            self.assertEqual(status.status_code, 200)
            expected_status = {
                "event_id": EVENT_ID, "status": "UNVERIFIED", "verified": False,
                "label": None, "verified_at": None, "updated_at": None,
            }
            self.assertEqual(status.json(), expected_status)
            details = self.client.get(VERIFICATION_DETAILS, headers=reader)
            self.assertEqual(details.status_code, 200)
            self.assertEqual(details.json(), {
                **expected_status, "revision": None, "record": None, "notes": "", "system_classification_at_review": None,
                "ai_snapshot": None, "ai_snapshot_available": False, "feature_vector_available": False,
            })
            self.assertEqual(self.client.get("/events/EVT-999999/verification").status_code, 404)
            self.assertEqual(self.client.get("/events/EVT-999999/verification/details", headers=reader).status_code, 404)

    def test_unrelated_public_reads_remain_anonymous(self):
        for path in ("/health", "/verified-events", "/api/v1/hotspots/sync/status"):
            with self.subTest(path=path):
                self.assertEqual(self.client.get(path).status_code, 200)
