"""
Unit tests for AGNIVISION-GIS Historical Baseline Foundation (Step 5).
Covers test cases A through S using isolated mock / test data only.
"""

import datetime
import json
import os
import tempfile
import unittest
from unittest.mock import patch, MagicMock

from fastapi.testclient import TestClient

import sys
sys.path.append(os.path.dirname(os.path.abspath(__file__)))

import historical_baseline
from anomaly_analysis import analyze_event_anomaly
from historical_baseline import (
    query_sp_availability,
    select_baseline_period,
    generate_request_batches,
    validate_and_normalize_record,
    compute_daily_baseline,
    compute_overall_baseline,
    compute_spatial_grid_baseline,
    HistoricalBaselineManager,
    MONITORING_REGION,
    TARGET_BASELINE_DAYS
)
import main


from isolated_backend import module_fixture

setUpModule, tearDownModule = module_fixture(main)


class TestHistoricalBaseline(unittest.TestCase):

    # A. Data availability response parsing
    @patch("requests.get")
    def test_a_data_availability_parsing(self, mock_get):
        mock_resp = MagicMock()
        mock_resp.status_code = 200
        mock_resp.text = "data_id,min_date,max_date\nVIIRS_NOAA20_SP,2018-04-01,2026-06-30\n"
        mock_get.return_value = mock_resp

        result = query_sp_availability("test_key")
        self.assertEqual(result["data_id"], "VIIRS_NOAA20_SP")
        self.assertEqual(result["min_date"], "2018-04-01")
        self.assertEqual(result["max_date"], "2026-06-30")

    # B. Historical date selection
    def test_b_historical_date_selection(self):
        start, end = select_baseline_period("2018-04-01", "2026-06-30", target_days=30)
        self.assertEqual(end, datetime.date(2026, 6, 30))
        self.assertEqual(start, datetime.date(2026, 6, 1))
        self.assertEqual((end - start).days + 1, 30)

    # C. 5-day request batching
    def test_c_request_batching(self):
        start = datetime.date(2026, 6, 1)
        end = datetime.date(2026, 6, 30)
        batches = generate_request_batches(start, end, max_batch_days=5)

        self.assertEqual(len(batches), 6)
        self.assertEqual(batches[0]["start_date"], "2026-06-01")
        self.assertEqual(batches[0]["day_range"], 5)
        self.assertEqual(batches[0]["end_date"], "2026-06-05")
        self.assertEqual(batches[-1]["start_date"], "2026-06-26")
        self.assertEqual(batches[-1]["day_range"], 5)
        self.assertEqual(batches[-1]["end_date"], "2026-06-30")

    # D. Cache reuse with no key.
    def test_d_cache_reuse(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            mgr = HistoricalBaselineManager(cache_dir=tmpdir)
            write_baseline_cache(mgr)
            with patch.object(historical_baseline.requests, "get") as fetch:
                mgr.load_or_fetch("")
            fetch.assert_not_called()
            self.assertTrue(mgr.is_loaded)
            self.assertEqual(mgr.get_summary()["statistics"]["observation_count"], 1)

    # E. Coordinate validation
    def test_e_coordinate_validation(self):
        p_start = datetime.date(2026, 6, 1)
        p_end = datetime.date(2026, 6, 30)

        # Valid coordinate in 82–90E, 20–27N
        valid_row = {
            "latitude": "23.5",
            "longitude": "85.5",
            "bright_ti4": "330.5",
            "acq_date": "2026-06-15"
        }
        rec, err = validate_and_normalize_record(valid_row, p_start, p_end)
        self.assertIsNotNone(rec)
        self.assertIsNone(err)

        # Coordinate out of bounds (below south bound)
        oob_row = {
            "latitude": str(MONITORING_REGION["south"] - 5.0),
            "longitude": "85.5",
            "bright_ti4": "330.5",
            "acq_date": "2026-06-15"
        }
        rec2, err2 = validate_and_normalize_record(oob_row, p_start, p_end)
        self.assertIsNone(rec2)
        self.assertEqual(err2, "out_of_bounds")

        # Invalid coordinate (non-numeric)
        inv_row = {
            "latitude": "bad_lat",
            "longitude": "85.5",
            "bright_ti4": "330.5",
            "acq_date": "2026-06-15"
        }
        rec3, err3 = validate_and_normalize_record(inv_row, p_start, p_end)
        self.assertIsNone(rec3)
        self.assertEqual(err3, "invalid_coordinates")

    # F. Date validation
    def test_f_date_validation(self):
        p_start = datetime.date(2026, 6, 1)
        p_end = datetime.date(2026, 6, 30)

        # Date outside period
        out_row = {
            "latitude": "23.5",
            "longitude": "85.5",
            "bright_ti4": "330.5",
            "acq_date": "2026-07-05"
        }
        rec, err = validate_and_normalize_record(out_row, p_start, p_end)
        self.assertIsNone(rec)
        self.assertEqual(err, "invalid_date_time")

    # G. Duplicate handling
    def test_g_duplicate_handling(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            mgr = HistoricalBaselineManager(cache_dir=tmpdir)
            p_start = datetime.date(2026, 6, 1)
            p_end = datetime.date(2026, 6, 5)

            raw_rows = [
                {"latitude": "23.5", "longitude": "85.5", "bright_ti4": "330.0", "acq_date": "2026-06-01", "acq_time": "0600", "satellite": "N20"},
                {"latitude": "23.5", "longitude": "85.5", "bright_ti4": "330.0", "acq_date": "2026-06-01", "acq_time": "0600", "satellite": "N20"}
            ]

            valid = []
            seen = set()
            duplicates = 0
            for r in raw_rows:
                rec, err = validate_and_normalize_record(r, p_start, p_end)
                if not err:
                    key = (rec["latitude"], rec["longitude"], rec["acq_date"], rec["acq_time"], rec["satellite"])
                    if key in seen:
                        duplicates += 1
                    else:
                        seen.add(key)
                        valid.append(rec)

            self.assertEqual(len(valid), 1)
            self.assertEqual(duplicates, 1)

    # H. Missing FRP
    def test_h_missing_frp(self):
        p_start = datetime.date(2026, 6, 1)
        p_end = datetime.date(2026, 6, 30)
        row = {
            "latitude": "23.5",
            "longitude": "85.5",
            "bright_ti4": "330.5",
            "frp": "",
            "acq_date": "2026-06-15"
        }
        rec, err = validate_and_normalize_record(row, p_start, p_end)
        self.assertIsNotNone(rec)
        self.assertIsNone(rec["frp"])

    # I. Missing brightness
    def test_i_missing_brightness(self):
        p_start = datetime.date(2026, 6, 1)
        p_end = datetime.date(2026, 6, 30)
        row = {
            "latitude": "23.5",
            "longitude": "85.5",
            "bright_ti4": "",
            "acq_date": "2026-06-15"
        }
        rec, err = validate_and_normalize_record(row, p_start, p_end)
        self.assertIsNone(rec)
        self.assertEqual(err, "invalid_brightness")

    # J. Zero-observation day
    def test_j_zero_observation_day(self):
        p_start = datetime.date(2026, 6, 1)
        p_end = datetime.date(2026, 6, 2)
        # Observations only on June 1
        obs = [
            {"latitude": 23.5, "longitude": 85.5, "bright_ti4": 330.0, "frp": 2.5, "acq_date": "2026-06-01"}
        ]
        status_map = {"2026-06-01": True, "2026-06-02": True}
        daily = compute_daily_baseline(p_start, p_end, obs, status_map)

        self.assertEqual(len(daily), 2)
        self.assertEqual(daily[0]["date"], "2026-06-01")
        self.assertEqual(daily[0]["status"], "valid_with_observations")
        self.assertEqual(daily[0]["observation_count"], 1)

        self.assertEqual(daily[1]["date"], "2026-06-02")
        self.assertEqual(daily[1]["status"], "zero_observations")
        self.assertEqual(daily[1]["observation_count"], 0)
        self.assertIsNone(daily[1]["brightness_ti4"])
        self.assertIsNone(daily[1]["frp"])

    # K. Unavailable-data day
    def test_k_unavailable_data_day(self):
        p_start = datetime.date(2026, 6, 1)
        p_end = datetime.date(2026, 6, 2)
        obs = []
        status_map = {"2026-06-01": True, "2026-06-02": False}
        daily = compute_daily_baseline(p_start, p_end, obs, status_map)

        self.assertEqual(daily[1]["status"], "unavailable")
        self.assertIsNone(daily[1]["observation_count"])
        self.assertIsNone(daily[1]["brightness_ti4"])

    # L. Daily aggregation
    def test_l_daily_aggregation(self):
        p_start = datetime.date(2026, 6, 1)
        p_end = datetime.date(2026, 6, 1)
        obs = [
            {"latitude": 23.5, "longitude": 85.5, "bright_ti4": 300.0, "frp": 2.0, "acq_date": "2026-06-01"},
            {"latitude": 23.6, "longitude": 85.6, "bright_ti4": 340.0, "frp": 4.0, "acq_date": "2026-06-01"}
        ]
        daily = compute_daily_baseline(p_start, p_end, obs, {"2026-06-01": True})
        d0 = daily[0]
        self.assertEqual(d0["observation_count"], 2)
        self.assertEqual(d0["brightness_ti4"]["mean"], 320.0)
        self.assertEqual(d0["brightness_ti4"]["max"], 340.0)
        self.assertEqual(d0["frp"]["mean"], 3.0)
        self.assertEqual(d0["frp"]["max"], 4.0)

    # M. Overall aggregation
    def test_m_overall_aggregation(self):
        daily = [
            {"status": "valid_with_observations"},
            {"status": "zero_observations"},
            {"status": "unavailable"}
        ]
        obs = [
            {"latitude": 23.5, "longitude": 85.5, "bright_ti4": 320.0, "frp": 2.0},
            {"latitude": 23.6, "longitude": 85.6, "bright_ti4": 340.0, "frp": 4.0}
        ]
        summary = {}
        overall = compute_overall_baseline(daily, obs, summary)

        self.assertEqual(overall["observation_count"], 2)
        self.assertEqual(overall["brightness_ti4"]["mean"], 330.0)
        self.assertEqual(overall["frp"]["mean"], 3.0)
        self.assertEqual(summary["valid_days"], 2)
        self.assertEqual(summary["days_with_observations"], 1)
        self.assertEqual(summary["zero_observation_days"], 1)
        self.assertEqual(summary["unavailable_days"], 1)

    # N. Spatial grid aggregation
    def test_n_spatial_grid_aggregation(self):
        obs = [
            {"latitude": 20.72, "longitude": 85.34, "bright_ti4": 330.0, "frp": 2.0},
            {"latitude": 20.78, "longitude": 85.39, "bright_ti4": 340.0, "frp": 4.0}
        ]
        grid = compute_spatial_grid_baseline(obs, grid_res=0.1)
        self.assertEqual(grid["total_populated_cells"], 1)
        cell = grid["cells"][0]
        self.assertEqual(cell["observation_count"], 2)
        self.assertEqual(cell["mean_bright_ti4"], 335.0)
        self.assertEqual(cell["mean_frp"], 3.0)

    # O. No overlap with current NRT window
    def test_o_no_overlap_with_nrt_window(self):
        nrt_start = "2026-09-16"
        start, end = select_baseline_period("2018-04-01", "2026-09-20", target_days=30, nrt_start_date_str=nrt_start)
        self.assertLess(end, datetime.date(2026, 9, 16))
        self.assertEqual(end, datetime.date(2026, 9, 15))

    def test_unconfirmed_day_is_not_a_zero_day(self):
        day = datetime.date(2026, 6, 1)
        daily = compute_daily_baseline(day, day, [], {})
        self.assertEqual(daily[0]["status"], "unavailable")
        self.assertIsNone(daily[0]["observation_count"])

    def test_keyless_manager_reports_unavailable_with_a_missing_or_corrupt_cache(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            cache_dir = os.path.join(tmpdir, "missing")
            mgr = HistoricalBaselineManager(cache_dir=cache_dir)
            expected = {"status": "unavailable", "reason": historical_baseline.MISSING_KEY_REASON}
            with patch.object(historical_baseline.requests, "get") as fetch:
                mgr.load_or_fetch("")
                self.assertFalse(os.path.exists(cache_dir))
                _, path = mgr.get_cache_file_paths("2026-06-01", "2026-06-30")
                with open(path, "w", encoding="utf-8") as stream:
                    stream.write("not JSON")
                mgr.load_or_fetch("")
            fetch.assert_not_called()
            for method in (mgr.get_summary, mgr.get_daily, mgr.get_grid, mgr.get_status):
                self.assertEqual(method(), expected)

    def test_event_anomaly_keeps_the_manager_unavailable_reason(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            mgr = HistoricalBaselineManager(cache_dir=tmpdir)
            with patch.object(historical_baseline.requests, "get") as fetch:
                mgr.load_or_fetch("")
                result = analyze_event_anomaly({"event_id": "EVT-SYNTHETIC"}, mgr)
            fetch.assert_not_called()
            self.assertEqual(result["status"], "UNAVAILABLE")
            self.assertEqual(result["reason"], historical_baseline.MISSING_KEY_REASON)
            self.assertNotIn("baseline_metrics", result)

    def test_header_only_csv_confirms_zero_but_error_body_does_not(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            mgr = HistoricalBaselineManager(cache_dir=tmpdir)
            responses = [
                MagicMock(status_code=200, text="latitude,longitude,bright_ti4,acq_date"),
                MagicMock(status_code=200, text="FIRMS quota exceeded"),
            ]
            dates = {"min_date": "2026-06-01", "max_date": "2026-06-06"}
            with (
                patch.object(historical_baseline, "query_sp_availability", return_value=dates),
                patch.object(historical_baseline.requests, "get", side_effect=responses),
            ):
                mgr.load_or_fetch("synthetic-key")
            self.assertTrue(mgr.is_loaded)
            self.assertEqual([d["observation_count"] for d in mgr.get_daily()["days"]], [0, 0, 0, 0, 0, None])
            self.assertEqual(mgr.get_summary()["quality"]["valid_days"], 5)
            self.assertEqual(mgr.get_summary()["quality"]["unavailable_days"], 1)
            self.assertEqual(mgr.get_summary()["statistics"]["observation_count"], 0)

    def test_no_confirmed_days_do_not_produce_a_cache_or_statistics(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            mgr = HistoricalBaselineManager(cache_dir=tmpdir)
            with (
                patch.object(historical_baseline, "query_sp_availability", return_value={
                    "min_date": "2026-06-01", "max_date": "2026-06-01",
                }),
                patch.object(historical_baseline.requests, "get", return_value=MagicMock(status_code=502)),
            ):
                mgr.load_or_fetch("synthetic-key")
            self.assertEqual(mgr.get_summary()["status"], "unavailable")
            self.assertFalse(os.listdir(tmpdir))

    def test_day_with_only_invalid_observations_is_unconfirmed(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            mgr = HistoricalBaselineManager(cache_dir=tmpdir)
            body = "latitude,longitude,bright_ti4,acq_date\n23.5,85.5,invalid,2026-06-01"
            with (
                patch.object(historical_baseline, "query_sp_availability", return_value={
                    "min_date": "2026-06-01", "max_date": "2026-06-02",
                }),
                patch.object(historical_baseline.requests, "get", return_value=MagicMock(status_code=200, text=body)),
            ):
                mgr.load_or_fetch("synthetic-key")
            self.assertEqual([day["observation_count"] for day in mgr.get_daily()["days"]], [None, 0])
            self.assertEqual(mgr.get_summary()["quality"]["valid_days"], 1)

    def test_availability_error_does_not_include_the_response_body(self):
        with patch.object(historical_baseline.requests, "get", return_value=MagicMock(
            status_code=200, text="unexpected upstream body synthetic-key",
        )):
            with self.assertRaisesRegex(RuntimeError, r"^Unexpected data availability CSV format\.$"):
                query_sp_availability("synthetic-key")


def write_baseline_cache(manager):
    start, end = datetime.date(2026, 6, 1), datetime.date(2026, 6, 3)
    observations = [
        {"latitude": 23.5, "longitude": 85.5, "bright_ti4": 330.0, "frp": 2.5, "acq_date": start.isoformat()}
    ]
    daily = compute_daily_baseline(start, end, observations, {
        start.isoformat(): True, "2026-06-02": True, end.isoformat(): False,
    })
    quality = {"period_start": start.isoformat(), "period_end": end.isoformat(), "requested_days": 3}
    overall = compute_overall_baseline(daily, observations, quality)
    _, filename = manager.get_cache_file_paths(start.isoformat(), end.isoformat())
    with open(filename, "w", encoding="utf-8") as stream:
        json.dump({
            "quality_summary": quality,
            "overall_statistics": overall,
            "daily_statistics": daily,
            "spatial_grid": compute_spatial_grid_baseline(observations),
        }, stream)


class TestHistoricalBaselineAPI(unittest.TestCase):
    def setUp(self):
        import main

        self.manager = HistoricalBaselineManager(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(main, "get_historical_baseline_manager", return_value=self.manager))
        self.key = self.enterContext(patch.object(main, "get_firms_map_key", return_value=""))
        self.http = self.enterContext(patch.object(
            historical_baseline.requests.Session, "send", side_effect=AssertionError("Network disabled in baseline tests"),
        ))
        # No application lifespan or database is needed for these four routes.
        self.client = TestClient(main.app)
        self.addCleanup(self.client.close)
        self.addCleanup(self.http.assert_not_called)

    def payloads(self):
        result = {}
        for name in ("summary", "daily", "grid", "status"):
            response = self.client.get(f"/historical-baseline/{name}")
            self.assertEqual(response.status_code, 200)
            result[name] = response.json()
        return result

    def assert_unavailable(self, reason):
        for name, response in self.payloads().items():
            with self.subTest(endpoint=name):
                self.assertEqual(response, {"status": "unavailable", "reason": reason})

    def test_keyless_missing_cache_has_consistent_unavailable_payloads(self):
        self.assert_unavailable(historical_baseline.MISSING_KEY_REASON)
        self.assertFalse(os.listdir(self.manager.cache_dir))

    def test_invalid_cache_does_not_publish_empty_statistics(self):
        _, path = self.manager.get_cache_file_paths("2026-06-01", "2026-06-30")
        for invalid in ("{invalid JSON", json.dumps({
            "quality_summary": {"period_start": "2026-06-01", "period_end": "2026-06-30"},
            "overall_statistics": {"observation_count": 0}, "daily_statistics": [],
            "spatial_grid": {"cells": [], "total_populated_cells": 0},
        })):
            with self.subTest(invalid=invalid):
                with open(path, "w", encoding="utf-8") as stream:
                    stream.write(invalid)
                self.assert_unavailable(historical_baseline.MISSING_KEY_REASON)

    def test_cold_status_loads_valid_cache_without_a_key(self):
        write_baseline_cache(self.manager)
        self.assertEqual(self.client.get("/historical-baseline/status").json()["status"], "ready")
        data = self.payloads()
        self.assertEqual(data["summary"]["statistics"]["observation_count"], 1)
        self.assertEqual(data["grid"]["total_populated_cells"], 1)
        self.assertEqual(
            [(day["status"], day["observation_count"]) for day in data["daily"]["days"]],
            [("valid_with_observations", 1), ("zero_observations", 0), ("unavailable", None)],
        )

    def test_retrieval_failure_has_the_same_public_contract(self):
        self.key.return_value = "synthetic-key"
        with patch.object(historical_baseline, "query_sp_availability", side_effect=RuntimeError("synthetic-key")):
            self.assert_unavailable(historical_baseline.RETRIEVAL_FAILURE_REASON)


if __name__ == "__main__":
    unittest.main()
