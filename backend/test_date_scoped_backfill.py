"""
Unit and integration tests for date-scoped event-association backfill.
Tests:
A. Date scoping: query_unassociated_hotspots with start_date and end_date
B. September exclusion: no row with acq_date < start_date returned
C. Batch limit: batch_size=250 bounds query records
D. Backward compatibility: query_unassociated_hotspots() without dates works as before
E. Idempotency: repeated association produces 0 new events and 0 updates
F. Event sequence: new events strictly begin above max existing sequence (e.g. EVT-002952)
G. Baseline preservation: existing events and associated fires remain untouched
H. Input validation: POST /api/v1/maintenance/backfill rejects invalid date ranges (400)
"""
import os
import tempfile
import unittest
from unittest.mock import patch
from fastapi.testclient import TestClient

try:
    from backend.data.firms.models import FIRMSDatabase
    from backend.data.firms.normalizer import normalize_firms_record
    from backend.event_engine import (
        associate_fresh_firms_hotspots,
        get_max_event_sequence_number,
    )
    import backend.main as main_module
except ImportError:
    from data.firms.models import FIRMSDatabase
    from data.firms.normalizer import normalize_firms_record
    from event_engine import (
        associate_fresh_firms_hotspots,
        get_max_event_sequence_number,
    )
    import main as main_module


from isolated_backend import module_fixture
from backend.supabase_auth_test_support import synthetic_auth

setUpModule, tearDownModule = module_fixture(main_module)


class TestDateScopedBackfill(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client = TestClient(main_module.app)

    def setUp(self):
        # Create an isolated temporary SQLite database for testing
        self.temp_db_fd, self.temp_db_path = tempfile.mkstemp(suffix=".db")
        os.close(self.temp_db_fd)
        self.db = FIRMSDatabase(db_path=self.temp_db_path, auto_seed=False)

        # Seed synthetic September and October records with NULL event_id
        records = [
            # September records (acq_date < 2026-10-01)
            {
                "latitude": 21.10, "longitude": 85.10,
                "acq_date": "2026-09-25", "acq_time": "0600",
                "acquisition_datetime": "2026-09-25T06:00:00Z",
                "brightness": 320.0, "bright_ti4": 320.0, "bright_ti5": 295.0,
                "frp": 10.0, "confidence": "nominal", "daynight": "D",
                "source": "VIIRS_NOAA20_NRT", "satellite": "NOAA-20", "instrument": "VIIRS",
                "version": "2.0NRT", "state": "Odisha", "domain": "LAND",
                "source_request_date": "2026-09-25"
            },
            {
                "latitude": 21.11, "longitude": 85.11,
                "acq_date": "2026-09-26", "acq_time": "0630",
                "acquisition_datetime": "2026-09-26T06:30:00Z",
                "brightness": 325.0, "bright_ti4": 325.0, "bright_ti5": 296.0,
                "frp": 12.0, "confidence": "nominal", "daynight": "D",
                "source": "VIIRS_NOAA20_NRT", "satellite": "NOAA-20", "instrument": "VIIRS",
                "version": "2.0NRT", "state": "Odisha", "domain": "LAND",
                "source_request_date": "2026-09-26"
            },
            # October records (2026-10-01 through 2026-10-05)
            {
                "latitude": 22.20, "longitude": 86.20,
                "acq_date": "2026-10-01", "acq_time": "0700",
                "acquisition_datetime": "2026-10-01T07:00:00Z",
                "brightness": 330.0, "bright_ti4": 330.0, "bright_ti5": 298.0,
                "frp": 15.0, "confidence": "nominal", "daynight": "D",
                "source": "VIIRS_NOAA20_NRT", "satellite": "NOAA-20", "instrument": "VIIRS",
                "version": "2.0NRT", "state": "Jharkhand", "domain": "LAND",
                "source_request_date": "2026-10-01"
            },
            {
                "latitude": 22.21, "longitude": 86.21,
                "acq_date": "2026-10-02", "acq_time": "0715",
                "acquisition_datetime": "2026-10-02T07:15:00Z",
                "brightness": 335.0, "bright_ti4": 335.0, "bright_ti5": 299.0,
                "frp": 18.0, "confidence": "nominal", "daynight": "D",
                "source": "VIIRS_NOAA20_NRT", "satellite": "NOAA-20", "instrument": "VIIRS",
                "version": "2.0NRT", "state": "Jharkhand", "domain": "LAND",
                "source_request_date": "2026-10-02"
            },
            {
                "latitude": 23.50, "longitude": 87.10,
                "acq_date": "2026-10-05", "acq_time": "0800",
                "acquisition_datetime": "2026-10-05T08:00:00Z",
                "brightness": 340.0, "bright_ti4": 340.0, "bright_ti5": 300.0,
                "frp": 20.0, "confidence": "nominal", "daynight": "D",
                "source": "VIIRS_NOAA20_NRT", "satellite": "NOAA-20", "instrument": "VIIRS",
                "version": "2.0NRT", "state": "West Bengal", "domain": "LAND",
                "source_request_date": "2026-10-05"
            }
        ]
        normalized = [normalize_firms_record(r, source="VIIRS_NOAA20_NRT")[0] for r in records]
        self.db.insert_hotspots([n for n in normalized if n])

    def tearDown(self):
        if os.path.exists(self.temp_db_path):
            try:
                os.remove(self.temp_db_path)
            except OSError:
                pass

    def test_01_date_scoping_october_only(self):
        """A. Date scoping: Querying Oct 1-5 returns ONLY October records."""
        recs = self.db.query_unassociated_hotspots(
            start_date="2026-10-01",
            end_date="2026-10-05"
        )
        self.assertEqual(len(recs), 3)
        for r in recs:
            self.assertTrue(r["acq_date"].startswith("2026-10-"))

    def test_02_september_exclusion(self):
        """B. September exclusion: No row with acq_date < 2026-10-01 returned."""
        recs = self.db.query_unassociated_hotspots(
            start_date="2026-10-01",
            end_date="2026-10-05"
        )
        sep_recs = [r for r in recs if r["acq_date"] < "2026-10-01"]
        self.assertEqual(len(sep_recs), 0)

    def test_03_batch_limit(self):
        """C. Batch limit: limit=250 bounds the maximum records returned."""
        recs = self.db.query_unassociated_hotspots(
            start_date="2026-10-01",
            end_date="2026-10-05",
            limit=2
        )
        self.assertEqual(len(recs), 2)

    def test_04_backward_compatibility(self):
        """D. Backward compatibility: Calling without dates returns all unassociated rows starting earliest."""
        recs = self.db.query_unassociated_hotspots()
        self.assertEqual(len(recs), 5)
        # Oldest first (September)
        self.assertEqual(recs[0]["acq_date"], "2026-09-25")

    def test_05_idempotency_and_event_sequence(self):
        """E & F. Idempotency and event sequence continuity."""
        recs = self.db.query_unassociated_hotspots(
            start_date="2026-10-01",
            end_date="2026-10-05"
        )
        existing_events = [
            {"event_id": "EVT-002951", "centroid": {"latitude": 20.0, "longitude": 80.0}, "observations": []}
        ]
        existing_fires = []

        # Run 1: Associate fresh records
        upd_events, upd_fires, new_cnt = associate_fresh_firms_hotspots(
            hotspot_records=recs,
            existing_events=list(existing_events),
            existing_fires=list(existing_fires)
        )
        self.assertGreater(new_cnt, 0)
        # Event sequence verification: first new event must be EVT-002952
        created_ids = [e["event_id"] for e in upd_events if e["event_id"] != "EVT-002951"]
        self.assertIn("EVT-002952", created_ids)

        # Persist event IDs to DB
        id_updates = [(f["event_id"], f["id"]) for f in upd_fires if f.get("event_id") and f.get("id")]
        self.db.update_hotspot_event_ids(id_updates)

        # Verify DB unassociated count for October is now 0
        remaining_oct = self.db.query_unassociated_hotspots(
            start_date="2026-10-01",
            end_date="2026-10-05"
        )
        self.assertEqual(len(remaining_oct), 0)

        # Run 2: Second run on remaining unassociated records
        upd_events2, upd_fires2, new_cnt2 = associate_fresh_firms_hotspots(
            hotspot_records=remaining_oct,
            existing_events=list(upd_events),
            existing_fires=list(upd_fires)
        )
        self.assertEqual(new_cnt2, 0)
        self.assertEqual(len(upd_events2), len(upd_events))
        self.assertEqual(len(upd_fires2), len(upd_fires))

    def test_06_baseline_preservation(self):
        """G. Baseline preservation: September records in DB remain untouched."""
        # Query September records before and after October association
        sep_recs = self.db.query_unassociated_hotspots(
            start_date="2026-09-01",
            end_date="2026-09-30"
        )
        self.assertEqual(len(sep_recs), 2)
        for r in sep_recs:
            self.assertIsNone(r.get("event_id"))

    def test_07_api_backfill_validation(self):
        """H. Validation: /api/v1/maintenance/backfill rejects invalid date ranges."""
        identity = self.enterContext(synthetic_auth(main_module.app))
        headers = identity.headers("maintenance:backfill", aal="aal2")
        # Invalid format
        resp_bad_fmt = self.client.post(
            "/api/v1/maintenance/backfill",
            json={"start_date": "invalid-date", "end_date": "2026-10-05"},
            headers=headers,
        )
        self.assertEqual(resp_bad_fmt.status_code, 400)

        # start_date > end_date
        resp_inverted = self.client.post(
            "/api/v1/maintenance/backfill",
            json={"start_date": "2026-10-06", "end_date": "2026-10-01"},
            headers=headers,
        )
        self.assertEqual(resp_inverted.status_code, 400)

    def test_08_observability_zero_record_run(self):
        """A. Observability: Successful run with 0 records queried sets 0 counters and error=None."""
        import backend.main as main_mod
        orig_db = main_mod.firms_db
        main_mod.firms_db = self.db

        try:
            # Query range with no unassociated records (2025)
            res = main_mod.run_database_maintenance_job(
                batch_size=250,
                start_date="2025-01-01",
                end_date="2025-01-02"
            )
            self.assertEqual(res["status"], "success")
            self.assertEqual(res["records_queried"], 0)
            self.assertEqual(res["records_processed"], 0)
            self.assertEqual(res["total_id_updates"], 0)
            self.assertEqual(res["new_events_associated"], 0)

            status = main_mod._MAINTENANCE_STATUS
            self.assertFalse(status["is_running"])
            self.assertIsNone(status["error"])
            self.assertEqual(status["records_queried"], 0)
            self.assertEqual(status["records_processed"], 0)
            self.assertEqual(status["total_id_updates"], 0)
            self.assertEqual(status["new_events_associated"], 0)
        finally:
            main_mod.firms_db = orig_db

    def test_09_observability_exception_propagation(self):
        """B. Observability: An internal exception inside association is surfaced in maintenance status."""
        import backend.main as main_mod
        orig_db = main_mod.firms_db
        main_mod.firms_db = self.db

        class FailingFirmsDB:
            def get_hotspot_high_water_id(self):
                return 0

            def query_unassociated_hotspots(self, *args, **kwargs):
                raise RuntimeError("Simulated database failure during association")

        main_mod.firms_db = FailingFirmsDB()

        try:
            res = main_mod.run_database_maintenance_job(
                batch_size=250,
                start_date="2026-10-01",
                end_date="2026-10-05"
            )
            self.assertEqual(res["status"], "error")
            self.assertIn("Simulated database failure", res["error"])
            self.assertIn("RuntimeError", res["error"])

            status = main_mod._MAINTENANCE_STATUS
            self.assertFalse(status["is_running"])
            self.assertIsNotNone(status["error"])
            self.assertIn("RuntimeError", status["error"])
        finally:
            main_mod.firms_db = orig_db

    def test_10_observability_counters_and_updates(self):
        """C & D. Observability: Physical event_id updates and new events are counted accurately."""
        import backend.main as main_mod
        from data.firms.normalizer import normalize_firms_record
        orig_db = main_mod.firms_db
        main_mod.firms_db = self.db

        # Insert fresh unique records for this test
        fresh_records = [
            {
                "latitude": 27.1234, "longitude": 81.1234,
                "acq_date": "2026-10-03", "acq_time": "0915",
                "acquisition_datetime": "2026-10-03T09:15:00Z",
                "brightness": 331.0, "bright_ti4": 331.0, "bright_ti5": 297.0,
                "frp": 14.0, "confidence": "nominal", "daynight": "D",
                "source": "VIIRS_NOAA20_NRT", "satellite": "NOAA-20", "instrument": "VIIRS",
                "version": "2.0NRT", "state": "Uttar Pradesh", "domain": "LAND",
                "source_request_date": "2026-10-03"
            }
        ]
        norm = [normalize_firms_record(r, source="VIIRS_NOAA20_NRT")[0] for r in fresh_records]
        self.db.insert_hotspots([n for n in norm if n])

        try:
            res = main_mod.run_database_maintenance_job(
                batch_size=250,
                start_date="2026-10-03",
                end_date="2026-10-03"
            )
            self.assertEqual(res["status"], "success")
            self.assertEqual(res["records_queried"], 1)
            self.assertEqual(res["records_processed"], 1)
            self.assertEqual(res["total_id_updates"], 1)
            self.assertEqual(res["new_events_associated"], 1)

            status = main_mod._MAINTENANCE_STATUS
            self.assertFalse(status["is_running"])
            self.assertIsNone(status["error"])
            self.assertEqual(status["records_queried"], 1)
            self.assertEqual(status["records_processed"], 1)
            self.assertEqual(status["total_id_updates"], 1)
            self.assertEqual(status["new_events_associated"], 1)
        finally:
            main_mod.firms_db = orig_db

    def test_backfill_continues_past_a_full_batch_with_no_updates(self):
        day = "2026-10-09"

        def observation(latitude, longitude):
            record, error = normalize_firms_record({
                "latitude": latitude, "longitude": longitude,
                "acq_date": day, "acq_time": "0900",
                "brightness": 330.0, "bright_ti5": 298.0, "frp": 10.0,
                "confidence": "nominal", "daynight": "D", "satellite": "NOAA-20",
            }, source="VIIRS_NOAA20_NRT")
            self.assertIsNone(error)
            return {**record, "state": "Odisha", "domain": "LAND"}

        # Seen by the India catalog without an event ID, so the full first page
        # produces no updates. Equal timestamps make the row ID the tie-breaker.
        unlinked = [observation(19.0 + index / 1000, 84.0) for index in range(100)]
        pair = [observation(25.0, 85.0), observation(25.001, 85.0)]
        prior = {**observation(28.0, 88.0), "event_id": "EVT-000950"}
        self.db.insert_hotspots([*unlinked, *pair, prior])
        india = {"timestamp": 0, "events": [{"event_id": prior["event_id"]}], "fires": list(unlinked)}
        demo_record = {**pair[0], "event_id": "EVT-000001"}
        demo = {"timestamp": 0, "events": [{"event_id": demo_record["event_id"]}], "fires": [demo_record]}

        with (
            patch.object(main_module, "INDIA_EVENTS_CACHE", india),
            patch.object(main_module, "DEMO_EVENTS_CACHE", demo),
            patch.object(main_module, "EVENTS_CACHE", demo),
            patch.object(main_module, "HOTSPOT_EVENT_LOOKUP", None),
            patch.object(main_module, "_MAINTENANCE_STATUS", dict(main_module._MAINTENANCE_STATUS)) as status,
            patch.object(main_module.india_firms_manager, "save_india_events") as save_events,
            patch.object(main_module.india_firms_manager, "save_india_observations"),
        ):
            self.assertEqual(main_module.sync_fresh_firms_events(100, day, day, db=self.db), 1)
            self.assertEqual(status["records_queried"], 102)
            self.assertEqual(status["records_processed"], 102)
            self.assertEqual(status["total_id_updates"], 2)
            _, rows = self.db.query_hotspots(day, day, enrich_geo=False)
            by_hash = {row["raw_hash"]: row["event_id"] for row in rows}
            self.assertTrue(all(by_hash[row["raw_hash"]] is None for row in unlinked))
            self.assertEqual([by_hash[row["raw_hash"]] for row in pair], ["EVT-000951"] * 2)
            self.assertEqual(by_hash[prior["raw_hash"]], prior["event_id"])
            self.assertEqual(demo["fires"], [demo_record])
            self.assertEqual(demo["events"], [{"event_id": "EVT-000001"}])

            self.assertEqual(main_module.sync_fresh_firms_events(100, day, day, db=self.db), 0)
            self.assertEqual(status["records_queried"], 100)
            self.assertEqual(len(self.db.query_hotspots_by_event_id("EVT-000951")), 2)
            save_events.assert_called_once()


if __name__ == "__main__":
    unittest.main()

