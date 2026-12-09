"""
Unit tests for API Overlay Preservation and Persistent Event Cache.
Tests:
1. get_temporal_hotspots() preserves physical SQLite event_id on lookup miss (e.g. EVT-003073).
2. get_temporal_hotspots() prioritizes cache event_id when a lookup match exists.
3. get_temporal_hotspots() returns None when lookup misses and physical event_id is absent.
4. Persistent cache path resolution via AGNI_DB_PATH / AGNI_PERSISTENT_DATA_DIR.
5. Bootstrapping fallback to repository baseline when persistent cache does not yet exist.
6. Atomic saving and loading to persistent directory.
7. Monotonicity protection: refusing to overwrite larger cache with smaller event list.
"""

import os
import json
import tempfile
import unittest
from unittest.mock import patch

from backend.data.firms.models import FIRMSDatabase
from backend.data.firms.normalizer import normalize_firms_record
from backend import india_firms
from backend.india_firms import (
    IndiaFirmsManager,
    get_persistent_data_dir,
    get_india_events_file,
    get_india_observations_file,
    DEFAULT_INDIA_EVENTS_FILE,
    DEFAULT_INDIA_OBSERVATIONS_FILE,
)
import backend.main as main_mod


class TestAPIOverlayAndEventCache(unittest.TestCase):
    def setUp(self):
        self.temp_dir = self.enterContext(tempfile.TemporaryDirectory())
        self.db = FIRMSDatabase(db_path=os.path.join(self.temp_dir, "test.db"), auto_seed=False)
        self.enterContext(patch.object(main_mod, "firms_db", self.db))
        # An empty lookup bypasses initialization of the shared event caches.
        self.enterContext(patch.object(main_mod, "HOTSPOT_EVENT_LOOKUP", {}))
        self.enterContext(patch.dict(os.environ))
        for name in ("AGNI_DB_PATH", "AGNI_PERSISTENT_DATA_DIR", "AGNI_EVENTS_PATH", "AGNI_OBSERVATIONS_PATH"):
            os.environ.pop(name, None)
        self.enterContext(patch.object(india_firms, "EXISTING_DIR", self.temp_dir))
        self.enterContext(patch.object(india_firms, "INDIA_DIR", self.temp_dir))

    # =========================================================================
    # 1. API OVERLAY REGRESSION TESTS
    # =========================================================================

    def test_01_lookup_miss_preserves_physical_sqlite_event_id(self):
        """
        Given a SQLite hotspot with physical event_id='EVT-003073'
        and NO corresponding entry in INDIA_EVENTS_CACHE lookup,
        get_temporal_hotspots() MUST return event_id='EVT-003073' (NOT None).
        """
        raw_rec = {
            "latitude": 28.03833,
            "longitude": 96.14342,
            "acq_date": "2026-10-01",
            "acq_time": "0614",
            "acquisition_datetime": "2026-10-01T06:14:00Z",
            "brightness": 320.0,
            "bright_ti4": 320.0,
            "bright_ti5": 295.0,
            "frp": 15.0,
            "confidence": "nominal",
            "daynight": "D",
            "source": "VIIRS_NOAA20_NRT",
            "satellite": "NOAA-20",
            "instrument": "VIIRS",
            "version": "2.0NRT",
            "state": "Arunachal Pradesh",
            "domain": "LAND",
            "source_request_date": "2026-10-01"
        }
        normalized, _ = normalize_firms_record(raw_rec, source="VIIRS_NOAA20_NRT")
        normalized["event_id"] = "EVT-003073"
        self.db.insert_hotspots([normalized])

        # Manually force update in case insert_hotspots used default
        with self.db.get_connection() as conn:
            conn.execute("UPDATE firms_hotspots SET event_id = 'EVT-003073';")

        res = main_mod.get_temporal_hotspots(start_date="2026-10-01", end_date="2026-10-01")
        self.assertEqual(res["status"], "success")
        self.assertEqual(res["total"], 1)
        self.assertEqual(len(res["hotspots"]), 1)

        returned_rec = res["hotspots"][0]
        self.assertEqual(returned_rec["event_id"], "EVT-003073", "Physical SQLite event_id must be preserved on lookup miss")
        self.assertEqual(returned_rec["observation_id"], f"OBS-H-{returned_rec['id']}")

    def test_02_lookup_match_cache_event_id_wins(self):
        """
        When a lookup match DOES exist in the event cache,
        the cache event_id takes precedence over SQLite.
        """
        raw_rec = {
            "latitude": 20.96139,
            "longitude": 85.17382,
            "acq_date": "2026-10-01",
            "acq_time": "0709",
            "acquisition_datetime": "2026-10-01T07:09:00Z",
            "brightness": 325.0,
            "bright_ti4": 325.0,
            "bright_ti5": 298.0,
            "frp": 12.0,
            "confidence": "nominal",
            "daynight": "D",
            "source": "VIIRS_NOAA20_NRT",
            "satellite": "NOAA-20",
            "instrument": "VIIRS",
            "version": "2.0NRT",
            "state": "Odisha",
            "domain": "LAND",
            "source_request_date": "2026-10-01"
        }
        normalized, _ = normalize_firms_record(raw_rec, source="VIIRS_NOAA20_NRT")
        normalized["event_id"] = "EVT-SQLITE-OLD"
        self.db.insert_hotspots([normalized])
        with self.db.get_connection() as conn:
            conn.execute("UPDATE firms_hotspots SET event_id = 'EVT-SQLITE-OLD';")

        # Mock the event lookup with a cache entry
        mock_lookup = {
            ("2026-10-01", "0709", 20.9614, 85.1738): {
                "event_id": "EVT-CACHE-WINS",
                "observation_id": "OBS-H-SPECIAL",
                "persistence_days": 5,
                "event_type": "Multi-Observation Event",
                "risk_level": "High",
                "risk_score": 75.0
            }
        }
        with main_mod.HOTSPOT_EVENT_LOOKUP_LOCK:
            main_mod.HOTSPOT_EVENT_LOOKUP = mock_lookup

        res = main_mod.get_temporal_hotspots(start_date="2026-10-01", end_date="2026-10-01")
        self.assertEqual(res["total"], 1)
        returned_rec = res["hotspots"][0]
        self.assertEqual(returned_rec["event_id"], "EVT-CACHE-WINS", "Cache event_id must win on match")
        self.assertEqual(returned_rec["observation_id"], "OBS-H-SPECIAL")
        self.assertEqual(returned_rec["persistence_days"], 5)

    def test_03_lookup_miss_and_physical_absent_remains_none(self):
        """
        When lookup misses AND physical SQLite event_id is NULL or empty,
        rec['event_id'] correctly remains None.
        """
        raw_rec = {
            "latitude": 22.0,
            "longitude": 80.0,
            "acq_date": "2026-10-02",
            "acq_time": "1200",
            "acquisition_datetime": "2026-10-02T12:00:00Z",
            "brightness": 310.0,
            "bright_ti4": 310.0,
            "bright_ti5": 290.0,
            "frp": 8.0,
            "confidence": "nominal",
            "daynight": "D",
            "source": "VIIRS_NOAA20_NRT",
            "satellite": "NOAA-20",
            "instrument": "VIIRS",
            "version": "2.0NRT",
            "state": "Madhya Pradesh",
            "domain": "LAND",
            "source_request_date": "2026-10-02"
        }
        normalized, _ = normalize_firms_record(raw_rec, source="VIIRS_NOAA20_NRT")
        normalized["event_id"] = None
        self.db.insert_hotspots([normalized])

        res = main_mod.get_temporal_hotspots(start_date="2026-10-02", end_date="2026-10-02")
        self.assertEqual(res["total"], 1)
        returned_rec = res["hotspots"][0]
        self.assertIsNone(returned_rec["event_id"], "Unassociated observation must remain None")
        self.assertEqual(returned_rec["observation_id"], f"OBS-H-{returned_rec['id']}")

    # =========================================================================
    # 2. PERSISTENT EVENT CACHE PATH & LIFECYCLE TESTS
    # =========================================================================

    def test_04_persistent_cache_path_resolution(self):
        """
        Verify that get_persistent_data_dir() and get_india_events_file() resolve to
        /app/persistent_data when AGNI_DB_PATH is configured for Railway.
        """
        # Test Railway configuration
        with patch.dict(os.environ, {"AGNI_DB_PATH": "/app/persistent_data/agnivision.db"}, clear=False):
            p_dir = get_persistent_data_dir()
            self.assertEqual(p_dir, "/app/persistent_data")
            self.assertEqual(get_india_events_file(), "/app/persistent_data/firms_india_events.json")
            self.assertEqual(get_india_observations_file(), "/app/persistent_data/firms_india_observations.json")

        # Test explicit AGNI_PERSISTENT_DATA_DIR
        with patch.dict(os.environ, {"AGNI_PERSISTENT_DATA_DIR": "/custom/persistent"}, clear=False):
            p_dir = get_persistent_data_dir()
            self.assertEqual(p_dir, "/custom/persistent")
            self.assertEqual(get_india_events_file(), "/custom/persistent/firms_india_events.json")

        # Test local fallback when AGNI_DB_PATH is local or unset
        with patch.dict(os.environ, {"AGNI_DB_PATH": "backend/data/agnivision.db"}, clear=True):
            p_dir = get_persistent_data_dir()
            self.assertIsNone(p_dir)
            self.assertEqual(get_india_events_file(), DEFAULT_INDIA_EVENTS_FILE)
            self.assertEqual(get_india_observations_file(), DEFAULT_INDIA_OBSERVATIONS_FILE)

    def test_05_persistent_cache_bootstrap_fallback(self):
        """
        When persistent cache file does not yet exist, load_cached_india_events()
        safely bootstraps from the repository default baseline without errors.
        """
        with tempfile.TemporaryDirectory() as tmp_dir:
            fake_persistent_db = os.path.join(tmp_dir, "persistent_data", "agnivision.db")
            seed_file = os.path.join(tmp_dir, "seed_events.json")
            seed_events = [{"event_id": "EVT-000001"}]
            with open(seed_file, "w", encoding="utf-8") as f:
                json.dump({"events": seed_events}, f)
            with patch.dict(os.environ, {"AGNI_DB_PATH": fake_persistent_db}), patch.object(
                india_firms, "DEFAULT_INDIA_EVENTS_FILE", seed_file
            ):
                mgr = IndiaFirmsManager()
                # Persistent file does not exist yet
                self.assertFalse(os.path.exists(get_india_events_file()))
                # Should fallback to baseline
                events = mgr.load_cached_india_events()
                self.assertEqual(events, seed_events)

    def test_06_persistent_cache_save_and_reload(self):
        """
        Newly saved events are persisted to the persistent path atomically and survive re-load.
        """
        with tempfile.TemporaryDirectory() as tmp_dir:
            fake_persistent_db = os.path.join(tmp_dir, "persistent_data", "agnivision.db")
            with patch.dict(os.environ, {"AGNI_DB_PATH": fake_persistent_db}, clear=False):
                mgr = IndiaFirmsManager()
                target_file = get_india_events_file()
                expected_prefix = os.path.abspath(os.path.join(tmp_dir, "persistent_data")).replace("\\", "/")
                self.assertTrue(target_file.replace("\\", "/").startswith(expected_prefix))

                synthetic_events = [{"event_id": f"EVT-{i:06d}", "observations": []} for i in range(1, 3000)]
                saved = mgr.save_india_events(synthetic_events, total_observations=3000)
                self.assertTrue(saved)
                self.assertTrue(os.path.exists(target_file))

                # Reload in a fresh manager instance
                mgr2 = IndiaFirmsManager()
                loaded = mgr2.load_cached_india_events()
                self.assertEqual(len(loaded), 2999)
                self.assertEqual(loaded[0]["event_id"], "EVT-000001")
                self.assertEqual(loaded[-1]["event_id"], "EVT-002999")

    def test_07_persistent_cache_monotonicity_guard(self):
        """
        Safety check: save_india_events() must refuse to overwrite an existing
        larger persistent cache with a smaller event list.
        """
        with tempfile.TemporaryDirectory() as tmp_dir:
            fake_persistent_db = os.path.join(tmp_dir, "persistent_data", "agnivision.db")
            with patch.dict(os.environ, {"AGNI_DB_PATH": fake_persistent_db}, clear=False):
                mgr = IndiaFirmsManager()
                # Save 3,500 events
                large_events = [{"event_id": f"EVT-{i:06d}"} for i in range(1, 3501)]
                self.assertTrue(mgr.save_india_events(large_events, total_observations=3500))

                # Attempt to save only 2,951 events (e.g. accidental git baseline re-write)
                smaller_events = [{"event_id": f"EVT-{i:06d}"} for i in range(1, 2952)]
                rejected = mgr.save_india_events(smaller_events, total_observations=2951)
                self.assertFalse(rejected, "save_india_events must refuse to regress event count")

                # Verify file still has 3,500 events
                loaded = mgr.load_cached_india_events()
                self.assertEqual(len(loaded), 3500)


if __name__ == "__main__":
    unittest.main()
