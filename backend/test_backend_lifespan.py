from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import os
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch

import requests
from fastapi.testclient import TestClient
from backend.supabase_auth_test_support import synthetic_auth

try:
    import backend.main as main
except ImportError:
    import main


WAIT_SECONDS = 10


class TestBackendLifespan(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.dict(os.environ, {
            "AGNI_DB_PATH": str(self.root / "first.db"),
            "AGNI_PERSISTENT_DATA_DIR": str(self.root),
            "AGNI_EVENTS_PATH": str(self.root / "events.json"),
            "AGNI_OBSERVATIONS_PATH": str(self.root / "observations.json"),
            "FIRMS_AUTO_SYNC_ENABLED": "false",
            "FIRMS_AUTO_SYNC_INTERVAL_SECONDS": "3600",
            "WEB_CONCURRENCY": "1",
            "AGNI_VERIFIED_EVENTS_PATH": "",
            "RAILWAY_SERVICE_ID": "",
            "NASA_FIRMS_MAP_KEY": "",
            "FIRMS_MAP_KEY": "",
        }))
        demo_cache = {"timestamp": 0, "events": [{"event_id": "demo"}], "fires": []}
        for name, value in {
            "ENV_FILE": self.root / ".env",
            "DEFAULT_VERIFICATION_FILE": self.root / "verified_events.json",
            "VERIFICATION_FILE": self.root / "verified_events.json",
            "ASSET_CACHE_FILE": self.root / "asset_cache.json",
            "ASSET_CACHE": {},
            "ASSET_INFLIGHT": set(),
            "DEMO_EVENTS_CACHE": demo_cache,
            "EVENTS_CACHE": demo_cache,
            "INDIA_EVENTS_CACHE": {"events": [{"event_id": "india"}], "fires": []},
            "HOTSPOT_EVENT_LOOKUP": None,
            "_MAINTENANCE_STATUS": dict(main._MAINTENANCE_STATUS),
            "_lifespan_lock": threading.Lock(),
            "_historical_preload_thread": None,
            "firms_db": None,
            "firms_ingestion_service": None,
            "firms_sync_scheduler": None,
            "ASSET_EXECUTOR": None,
            "VERIFIED_EVENTS": [],
        }.items():
            self.enterContext(patch.object(main, name, value))
        self.enterContext(patch.object(main.FIRMSDatabase, "seed_from_existing_cache", return_value=0))
        self.enterContext(patch.object(
            requests.adapters.HTTPAdapter, "send",
            side_effect=AssertionError("External HTTP is disabled in lifecycle tests"),
        ))

    @contextmanager
    def live_client(self, release_worker):
        """Run the real ASGI lifespan so the test can observe shutdown in progress."""
        ready = threading.Event()
        request_shutdown = threading.Event()

        def serve():
            with TestClient(main.app):
                ready.set()
                if not request_shutdown.wait(WAIT_SECONDS):
                    raise AssertionError("Test did not request ASGI shutdown")

        with ThreadPoolExecutor(max_workers=1) as pool:
            lifespan_result = pool.submit(serve)
            try:
                self.assertTrue(ready.wait(WAIT_SECONDS), "ASGI did not start")
                yield request_shutdown, lifespan_result
            finally:
                release_worker.set()
                request_shutdown.set()
                lifespan_result.result(timeout=WAIT_SECONDS)

    def observe_join(self, worker):
        joining = threading.Event()
        join = worker.join

        def observed_join(*args, **kwargs):
            joining.set()
            join(*args, **kwargs)

        return joining, self.enterContext(patch.object(worker, "join", side_effect=observed_join))

    def assert_services_stopped(self):
        self.assertIsNone(main.firms_db)
        self.assertIsNone(main.firms_ingestion_service)
        self.assertIsNone(main.firms_sync_scheduler)
        self.assertIsNone(main._historical_preload_thread)
        self.assertIsNone(main.ASSET_EXECUTOR)

    def railway_verification_file(self):
        volume = self.root / "volume"
        volume.mkdir()
        target = volume / "reviews.json"
        os.environ.update({
            "AGNI_VERIFIED_EVENTS_PATH": str(target),
            "RAILWAY_SERVICE_ID": "synthetic-service",
            "RAILWAY_VOLUME_MOUNT_PATH": str(volume),
        })
        return target

    def test_configured_verification_store_survives_real_lifespan_restart(self):
        legacy = self.root / "verified_events.json"
        legacy_bytes = b'[{"event_id":"LEGACY","label":"UNKNOWN"}]'
        legacy.write_bytes(legacy_bytes)
        target = self.railway_verification_file()
        target.write_bytes(b"[]")
        records = [{"dataset": "india", "event_id": "EVT-TEST", "label": "ACTIVE_FIRE", "revision": "saved", "notes": "Synthetic note"}]
        with TestClient(main.app) as client:
            self.assertEqual(main.VERIFIED_EVENTS, [])
            self.assertEqual(client.get("/verified-events").json()["count"], 0)
            self.assertEqual(target.read_bytes(), b"[]")
            with main.VERIFICATION_LOCK:
                main.save_verified_events(records)

        stored = target.read_bytes(), target.stat().st_mtime_ns
        with TestClient(main.app) as client:
            self.assertEqual(client.get("/verified-events").json()["count"], 1)
            self.assertEqual(main.VERIFIED_EVENTS[0]["revision"], "saved")
            self.assertEqual(main.VERIFIED_EVENTS[0]["notes"], "Synthetic note")
        self.assertEqual((target.read_bytes(), target.stat().st_mtime_ns), stored)
        self.assertEqual(legacy.read_bytes(), legacy_bytes)

    def test_missing_railway_store_rejects_requests_until_restored_and_restarted(self):
        target = self.railway_verification_file()
        payload = {"event_id": "EVT-TEST", "expected_revision": None, "label": "ACTIVE_FIRE"}
        with synthetic_auth(main.app) as identity:
            with TestClient(main.app) as client:
                self.assertEqual(client.get("/fires/modes").status_code, 200)
                self.assertEqual(client.post("/verify-event", json=payload).status_code, 401)
                self.assertEqual(client.post(
                    "/verify-event", json=payload, headers=identity.headers("verification:read"),
                ).status_code, 403)
                for response in (
                    client.get("/verified-events"),
                    client.get("/verified-events/dataset", headers=identity.headers("verification:read")),
                    client.post("/verify-event", json=payload, headers=identity.headers("verification:write")),
                ):
                    self.assertEqual(response.status_code, 503)
                    self.assertEqual(response.json()["detail"]["code"], "verification_store_unavailable")
                self.assertFalse(target.exists())

            historical = b'[{"event_id":"EVT-TEST","label":"UNKNOWN","revision":"historic","notes":"Fixture note"}]'
            target.write_bytes(historical)
            with TestClient(main.app) as client:
                response = client.get("/verified-events/dataset", headers=identity.headers("verification:read"))
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json()["total_records"], 1)
                record = response.json()["records"][0]
                self.assertEqual(record["event_id"], "EVT-TEST")
                self.assertEqual(record["revision"], "historic")
                self.assertEqual(record["notes"], "Fixture note")
            self.assertEqual(target.read_bytes(), historical)

    def test_railway_verification_access_stops_if_file_disappears_after_startup(self):
        target = self.railway_verification_file()
        target.write_bytes(b"[]")
        preserved = target.with_suffix(".backup")
        with TestClient(main.app) as client:
            self.assertEqual(client.get("/verified-events").status_code, 200)
            target.rename(preserved)
            response = client.get("/verified-events")
            self.assertEqual(response.status_code, 503)
            self.assertEqual(response.json()["detail"]["code"], "verification_store_unavailable")
        self.assertFalse(target.exists())
        self.assertEqual(preserved.read_bytes(), b"[]")

    def test_missing_directory_fails_closed_instead_of_loading_default_store(self):
        target = self.root / "detached-volume" / "reviews.json"
        os.environ["AGNI_VERIFIED_EVENTS_PATH"] = str(target)
        with TestClient(main.app) as client:
            self.assertEqual(client.get("/health").json()["status"], "ok")
            response = client.get("/verified-events")
            self.assertEqual(response.status_code, 503)
            self.assertEqual(response.json()["detail"]["code"], "verification_store_unavailable")
        self.assertFalse(target.parent.exists())

    def test_invalid_configured_dataset_is_preserved(self):
        target = self.railway_verification_file()
        damaged = b'[{"event_id":'
        target.write_bytes(damaged)
        with TestClient(main.app) as client:
            self.assertEqual(client.get("/verified-events").status_code, 503)
            with self.assertRaises(main.HTTPException) as exc:
                main.save_verified_events([])
            self.assertEqual(exc.exception.status_code, 503)
        self.assertEqual(target.read_bytes(), damaged)

    def test_unsafe_worker_count_fails_before_opening_database(self):
        os.environ["WEB_CONCURRENCY"] = "2"
        with patch.object(main, "FIRMSDatabase") as open_db:
            with self.assertRaisesRegex(RuntimeError, "WEB_CONCURRENCY=1"):
                with TestClient(main.app):
                    self.fail("The server started with an unsupported worker count.")
            open_db.assert_not_called()
        self.assert_services_stopped()

    def test_scheduler_drains_active_sync_and_hook_before_restart(self):
        os.environ["FIRMS_AUTO_SYNC_ENABLED"] = "true"
        started = threading.Event()
        release = threading.Event()
        start = main.FIRMSAutoSyncScheduler.start

        def start_without_initial_delay(scheduler):
            wait = scheduler._stop_event.wait
            self.enterContext(patch.object(
                scheduler._stop_event, "wait",
                side_effect=lambda timeout: scheduler._stop_event.is_set() if timeout == 60.0 else wait(timeout),
            ))
            start(scheduler)

        def blocked_sync(ingestion, **kwargs):
            started.set()
            if not release.wait(WAIT_SECONDS):
                raise AssertionError("Test did not release scheduler work")
            return {"status": "success", "inserted": 0}

        self.enterContext(patch.object(
            main.FIRMSAutoSyncScheduler, "start", autospec=True, side_effect=start_without_initial_delay,
        ))
        synced = self.enterContext(patch.object(
            main.FIRMSIngestionService, "sync_recent_firms", autospec=True, side_effect=blocked_sync,
        ))
        queried = self.enterContext(patch.object(
            main.FIRMSDatabase, "query_unassociated_hotspots", autospec=True,
            side_effect=main.FIRMSDatabase.query_unassociated_hotspots,
        ))

        with self.live_client(release) as (request_shutdown, stopped):
            self.assertTrue(started.wait(WAIT_SECONDS), "Scheduler did not start ingestion")
            scheduler = main.firms_sync_scheduler
            first_db = main.firms_db
            worker = scheduler._thread
            joining, join_call = self.observe_join(worker)

            request_shutdown.set()
            self.assertTrue(joining.wait(WAIT_SECONDS), "Scheduler shutdown did not join the worker")
            join_call.assert_called_once_with()
            self.assertTrue(scheduler._stop_event.is_set())
            self.assertIs(scheduler._thread, worker)
            self.assertIs(main.firms_sync_scheduler, scheduler)
            self.assertTrue(worker.is_alive())
            self.assertFalse(stopped.done())
            with self.assertRaisesRegex(RuntimeError, "lifespan is already active"):
                with TestClient(main.app):
                    self.fail("A second lifespan started while the scheduler was still active")
            self.assertIs(main.firms_db, first_db)

        self.assertFalse(worker.is_alive())
        self.assertIsNone(scheduler._thread)
        self.assertEqual(scheduler.last_sync_status, "success")
        self.assertIs(synced.call_args.args[0].db, first_db)
        queried.assert_called_once_with(
            first_db, limit=250, start_date=None, end_date=None, enrich_geo=False,
            after=None, max_id=first_db.get_hotspot_high_water_id(),
        )
        self.assert_services_stopped()

        os.environ["FIRMS_AUTO_SYNC_ENABLED"] = "false"
        os.environ["AGNI_DB_PATH"] = str(self.root / "second.db")
        with TestClient(main.app):
            self.assertIsNot(main.firms_db, first_db)
            self.assertEqual(Path(main.firms_db.db_path), self.root / "second.db")
            self.assertIs(main.firms_sync_scheduler.ingestion_service.db, main.firms_db)
            self.assertEqual(synced.call_count, 1)
            self.assertEqual(queried.call_count, 1)
        self.assert_services_stopped()

    def test_scheduler_hook_uses_its_bound_database(self):
        queried = self.enterContext(patch.object(
            main.FIRMSDatabase, "query_unassociated_hotspots", autospec=True, return_value=[],
        ))
        with TestClient(main.app):
            first_db = main.firms_db
            replacement_db = main.FIRMSDatabase(db_path=str(self.root / "replacement.db"))
            with patch.object(main, "firms_db", replacement_db):
                main.firms_sync_scheduler.post_sync_hook()

        queried.assert_called_once_with(
            first_db, limit=250, start_date=None, end_date=None, enrich_geo=False,
            after=None, max_id=first_db.get_hotspot_high_water_id(),
        )

    def test_historical_preload_drains_before_restart(self):
        os.environ["NASA_FIRMS_MAP_KEY"] = "offline-lifecycle-fixture"
        started = threading.Event()
        release = threading.Event()
        manager = main.HistoricalBaselineManager(str(self.root), "india")
        finished = self.root / "preload-finished"

        def blocked_preload(map_key):
            started.set()
            if not release.wait(WAIT_SECONDS):
                raise AssertionError("Test did not release historical preload")
            finished.write_text(map_key, encoding="utf-8")

        self.enterContext(patch.object(main, "historical_baseline_manager", manager))
        preloaded = self.enterContext(patch.object(manager, "load_or_fetch", side_effect=blocked_preload))
        with self.live_client(release) as (request_shutdown, stopped):
            self.assertTrue(started.wait(WAIT_SECONDS), "Historical preload did not start")
            worker = main._historical_preload_thread
            joining, join_call = self.observe_join(worker)

            request_shutdown.set()
            self.assertTrue(joining.wait(WAIT_SECONDS), "Shutdown did not join the historical preload")
            join_call.assert_called_once_with()
            self.assertIs(main._historical_preload_thread, worker)
            self.assertTrue(worker.is_alive())
            self.assertFalse(stopped.done())
            self.assertFalse(finished.exists())
            with self.assertRaisesRegex(RuntimeError, "lifespan is already active"):
                with TestClient(main.app):
                    self.fail("A second lifespan started while the historical preload was still active")

        self.assertFalse(worker.is_alive())
        self.assertEqual(finished.read_text(encoding="utf-8"), "offline-lifecycle-fixture")
        preloaded.assert_called_once_with("offline-lifecycle-fixture")
        self.assert_services_stopped()

        next_manager = main.HistoricalBaselineManager(str(self.root), "india")
        with patch.object(main, "historical_baseline_manager", next_manager):
            with patch.object(next_manager, "load_or_fetch") as next_preload:
                with TestClient(main.app):
                    self.assertIsNot(main._historical_preload_thread, worker)
                next_preload.assert_called_once_with("offline-lifecycle-fixture")
        preloaded.assert_called_once()
        self.assert_services_stopped()

    def test_startup_failure_drains_started_scheduler_and_shuts_down_executor(self):
        os.environ["FIRMS_AUTO_SYNC_ENABLED"] = "true"
        os.environ["NASA_FIRMS_MAP_KEY"] = "offline-lifecycle-fixture"
        resources = {}
        start_thread = threading.Thread.start
        error = RuntimeError("synthetic preload thread start failure")

        def fail_preload_start(thread):
            if thread.name == "agnivision-historical-preload":
                scheduler = main.firms_sync_scheduler
                resources.update(scheduler=scheduler, worker=scheduler._thread, executor=main.ASSET_EXECUTOR)
                raise error
            start_thread(thread)

        with patch.object(threading.Thread, "start", fail_preload_start):
            with self.assertRaises(RuntimeError) as caught:
                with TestClient(main.app):
                    self.fail("ASGI startup unexpectedly completed")
        self.assertIs(caught.exception, error)
        self.assertTrue(resources["scheduler"]._stop_event.is_set())
        self.assertFalse(resources["worker"].is_alive())
        self.assertIsNone(resources["scheduler"]._thread)
        with self.assertRaisesRegex(RuntimeError, "after shutdown"):
            resources["executor"].submit(lambda: None)
        self.assert_services_stopped()

        os.environ["NASA_FIRMS_MAP_KEY"] = ""
        with TestClient(main.app):
            self.assertIsNot(main.firms_sync_scheduler, resources["scheduler"])
        self.assert_services_stopped()
