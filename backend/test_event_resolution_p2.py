"""
backend/test_event_resolution_p2.py

Targeted regression tests for P2 Event Detail Resolution Fix:
- TEST 1: Existing cached event still resolves (e.g. EVT-000001, EVT-000029).
- TEST 2: October-style event absent from cache but present in SQLite resolves successfully (EVT-003450).
- TEST 3: Nonexistent event ID returns None / existing 404 behavior.
- TEST 4: History endpoint (/events/{event_id}/history) works for reconstructed event.
- TEST 5: Anomaly endpoint (/events/{event_id}/anomaly) works for reconstructed event.
- TEST 6: Evidence endpoint (/events/{event_id}/evidence) works for reconstructed event.
- TEST 7: Classification endpoint (/events/{event_id}/classification) works for reconstructed event.
- TEST 8: Assessment endpoint (/events/{event_id}/assessment) works for reconstructed event.
"""

import os
import tempfile
import unittest
from unittest.mock import patch
from fastapi.testclient import TestClient

import backend.main as main_mod
from backend.data.firms import FIRMSDatabase
from data.firms.normalizer import normalize_firms_record


from isolated_backend import module_fixture

setUpModule, tearDownModule = module_fixture(main_mod)


class TestEventResolutionP2(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        main_mod._ensure_events_cache()
        cls.client = TestClient(main_mod.app)

    def setUp(self):
        # Create an isolated temporary SQLite database for testing
        self.temp_db_fd, self.temp_db_path = tempfile.mkstemp(suffix=".db")
        os.close(self.temp_db_fd)
        self.db = FIRMSDatabase(db_path=self.temp_db_path, auto_seed=False)

        # Insert synthetic October observations tagged with EVT-003450 into SQLite
        self.sample_october_records = [
            {
                "latitude": 24.82094, "longitude": 73.09454,
                "acq_date": "2026-10-02", "acq_time": "2059",
                "acquisition_datetime": "2026-10-02T20:59:00Z",
                "brightness": 308.88, "bright_ti4": 308.88, "bright_ti5": 297.28,
                "frp": 1.36, "confidence": "nominal", "daynight": "N",
                "source": "VIIRS_NOAA20_NRT", "satellite": "NOAA-20", "instrument": "VIIRS",
                "version": "2.0NRT", "state": "Rajasthan", "domain": "LAND",
                "source_request_date": "2026-10-02",
                "event_id": "EVT-003450"
            },
            {
                "latitude": 24.81957, "longitude": 73.09230,
                "acq_date": "2026-10-04", "acq_time": "2106",
                "acquisition_datetime": "2026-10-04T21:06:00Z",
                "brightness": 312.49, "bright_ti4": 312.49, "bright_ti5": 299.00,
                "frp": 3.11, "confidence": "nominal", "daynight": "N",
                "source": "VIIRS_NOAA21_NRT", "satellite": "NOAA-21", "instrument": "VIIRS",
                "version": "2.0NRT", "state": "Rajasthan", "domain": "LAND",
                "source_request_date": "2026-10-02",
                "event_id": "EVT-003450"
            }
        ]
        norm = [normalize_firms_record(r, source=r["source"])[0] for r in self.sample_october_records]
        # Preserve the event_id and state in normalized dict
        for idx, n in enumerate(norm):
            if n:
                n["event_id"] = self.sample_october_records[idx]["event_id"]
                n["state"] = self.sample_october_records[idx]["state"]
        self.db.insert_hotspots([n for n in norm if n])

        self.orig_db = main_mod.firms_db
        main_mod.firms_db = self.db
        self.enterContext(patch.object(main_mod, "ASSET_CACHE", {}))

    def tearDown(self):
        try:
            main_mod.ASSET_EXECUTOR.wait_for_tasks()
        finally:
            main_mod.firms_db = self.orig_db
            try:
                os.remove(self.temp_db_path)
            except OSError:
                pass

    def test_01_existing_cached_event_still_resolves(self):
        """TEST 1: Existing cached events resolve without hitting SQLite."""
        # EVT-000029 landmark
        ev29 = main_mod.find_event("EVT-000029")
        self.assertIsNotNone(ev29)
        self.assertEqual(ev29["event_id"], "EVT-000029")

        # EVT-000001
        ev1 = main_mod.find_event("EVT-000001")
        self.assertIsNotNone(ev1)
        self.assertEqual(ev1["event_id"], "EVT-000001")

        # Via API
        resp = self.client.get("/events/EVT-000001")
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json()["event_id"], "EVT-000001")

    def test_02_october_event_absent_from_cache_resolves_via_sqlite(self):
        """TEST 2: October-style event absent from cache but present in SQLite resolves successfully."""
        ev = main_mod.find_event("EVT-003450")
        self.assertIsNotNone(ev)
        self.assertEqual(ev["event_id"], "EVT-003450")
        self.assertEqual(ev["observation_count"], 2)
        self.assertEqual(ev["state"], "Rajasthan")
        self.assertEqual(ev["event_type"], "Multi-Observation Event")
        self.assertIn("observations", ev)
        self.assertEqual(len(ev["observations"]), 2)

        # Via API endpoint GET /events/EVT-003450
        resp = self.client.get("/events/EVT-003450")
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(data["event_id"], "EVT-003450")
        self.assertEqual(data["observation_count"], 2)

        # Via API endpoint GET /api/v1/events/EVT-003450
        resp_v1 = self.client.get("/api/v1/events/EVT-003450")
        self.assertEqual(resp_v1.status_code, 200)
        self.assertEqual(resp_v1.json()["event_id"], "EVT-003450")

    def test_03_nonexistent_event_id_returns_none_and_404(self):
        """TEST 3: Nonexistent event ID returns None and HTTP 404."""
        ev = main_mod.find_event("EVT-999999")
        self.assertIsNone(ev)

        resp = self.client.get("/events/EVT-999999")
        self.assertEqual(resp.status_code, 404)
        self.assertIn("Persistent thermal event 'EVT-999999' not found.", resp.json()["detail"])

        resp_v1 = self.client.get("/api/v1/events/EVT-999999")
        self.assertEqual(resp_v1.status_code, 404)

    def test_04_history_endpoint_works_for_reconstructed_event(self):
        """TEST 4: History endpoint (/events/{event_id}/history) works for reconstructed event."""
        resp = self.client.get("/events/EVT-003450/history")
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(data["event_id"], "EVT-003450")
        self.assertIn("temporal_summary", data)
        self.assertIn("observations", data)
        self.assertEqual(len(data["observations"]), 2)

    def test_05_anomaly_endpoint_works_for_reconstructed_event(self):
        """TEST 5: Anomaly endpoint (/events/{event_id}/anomaly) works for reconstructed event."""
        resp = self.client.get("/events/EVT-003450/anomaly")
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(data["event_id"], "EVT-003450")
        self.assertIn("interpretation_summary", data)

    def test_06_evidence_endpoint_works_for_reconstructed_event(self):
        """TEST 6: Evidence endpoint (/events/{event_id}/evidence) works for reconstructed event."""
        resp = self.client.get("/events/EVT-003450/evidence")
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(data["event_id"], "EVT-003450")
        self.assertIn("summary", data)
        self.assertIn("thermal", data)
        self.assertIn("temporal", data)
        self.assertEqual(data["facility_context"]["status"], "UNAVAILABLE")

        main_mod.ASSET_EXECUTOR.wait_for_tasks()
        cached = self.client.get("/events/EVT-003450/evidence")
        self.assertEqual(cached.status_code, 200)
        self.assertEqual(cached.json()["facility_context"]["status"], "NOT_IDENTIFIED")

    def test_07_classification_endpoint_works_for_reconstructed_event(self):
        """TEST 7: Classification endpoint (/events/{event_id}/classification) works for reconstructed event."""
        resp = self.client.get("/events/EVT-003450/classification")
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(data["event_id"], "EVT-003450")
        self.assertIn("classification", data)

    def test_08_assessment_endpoint_works_for_reconstructed_event(self):
        """TEST 8: Assessment endpoint (/events/{event_id}/assessment) works for reconstructed event."""
        resp = self.client.get("/events/EVT-003450/assessment")
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(data["event_id"], "EVT-003450")
        self.assertIn("assessment", data)


if __name__ == "__main__":
    unittest.main()
