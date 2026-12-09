"""Disposable services shared by the unittest and pytest API suites."""

import io
import json
import os
from concurrent.futures import ThreadPoolExecutor, wait
from contextlib import ExitStack, asynccontextmanager, contextmanager
from pathlib import Path
import shutil
import tempfile
from types import SimpleNamespace
from unittest.mock import patch

import geo_validation
import historical_baseline
import india_firms
import requests
import weather_service


def offline_open_meteo_get(url, *, params, timeout):
    """Return an Open-Meteo response in the same order as the requested locations."""
    if url != weather_service.OPEN_METEO_FORECAST_URL:
        raise AssertionError("Unexpected weather endpoint in test")

    locations = zip(str(params["latitude"]).split(","), str(params["longitude"]).split(","), strict=True)
    forecasts = [
        {
            "latitude": float(latitude),
            "longitude": float(longitude),
            "current": {
                "time": "2026-09-25T11:15",
                "interval": 900,
                "temperature_2m": 28.5,
                "precipitation": 0.2,
                "wind_speed_10m": 2.5,
                "wind_direction_10m": 240,
            },
        }
        for latitude, longitude in locations
    ]
    response = requests.Response()
    response.status_code = 200
    response.encoding = "utf-8"
    response.raw = io.BytesIO(json.dumps(forecasts[0] if len(forecasts) == 1 else forecasts).encode("utf-8"))
    return response


class AssetTestExecutor(ThreadPoolExecutor):
    """Keep worker results so test teardown can report background failures."""

    def __init__(self):
        super().__init__(max_workers=1)
        self._submitted = []

    def submit(self, fn, /, *args, **kwargs):
        future = super().submit(fn, *args, **kwargs)
        self._submitted.append(future)
        return future

    def wait_for_tasks(self):
        submitted, self._submitted = self._submitted, []
        wait(submitted)
        for future in submitted:
            future.result()


@asynccontextmanager
async def initialized_lifespan(app):
    # The enclosing fixture owns the services for context-managed clients too.
    yield


@contextmanager
def isolated_backend(main):
    """Install fresh stores before class setup and restore them even on failure."""
    with ExitStack() as stack:
        root = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        database = root / "persistent_data" / "test.db"
        stack.enter_context(patch.dict(os.environ, {
            "AGNI_DB_PATH": str(database),
            "AGNI_VERIFIED_EVENTS_PATH": str(root / "verified_events.json"),
            "FIRMS_AUTO_SYNC_ENABLED": "false",
            "NASA_FIRMS_MAP_KEY": "offline-fixture",
            "FIRMS_MAP_KEY": "offline-fixture",
        }))
        for name in ("AGNI_EVENTS_PATH", "AGNI_OBSERVATIONS_PATH", "AGNI_PERSISTENT_DATA_DIR"):
            os.environ.pop(name, None)

        def override(obj, name, value):
            return stack.enter_context(patch.object(obj, name, value))

        stack.enter_context(patch.object(requests.Session, "send",
                                        side_effect=AssertionError("External HTTP disabled in API tests")))
        override(main.app.router, "lifespan_context", initialized_lifespan)
        override(main, "ENV_FILE", str(root / ".env"))
        override(main, "VERIFICATION_FILE", str(root / "verified_events.json"))
        override(main, "ASSET_CACHE_FILE", str(root / "asset_cache.json"))
        override(main, "ASSET_CACHE", {})
        override(main, "ASSET_INFLIGHT", set())
        # Empty successful Overpass response. Keep asset parsing and caching real.
        stack.enter_context(patch.object(main, "query_overpass", return_value=({"elements": []}, None)))
        executor = AssetTestExecutor()
        override(main, "ASSET_EXECUTOR", executor)

        # National and demo seed snapshots are read-only inputs. All writers,
        # including the raw CSV and demo refresh path, target this fixture.
        demo_file = root / "demo.json"
        shutil.copyfile(india_firms.EASTERN_INDIA_FILE, demo_file)
        override(india_firms, "EASTERN_INDIA_FILE", str(demo_file))
        override(india_firms, "EXISTING_DIR", str(root))
        override(india_firms, "INDIA_DIR", str(root))
        override(india_firms, "INDIA_RAW_CSV_FILE", str(root / "firms.csv"))
        override(main, "india_firms_manager", india_firms.IndiaFirmsManager())
        demo_cache = {"timestamp": 0, "events": [], "fires": []}
        override(main, "DEMO_EVENTS_CACHE", demo_cache)
        override(main, "EVENTS_CACHE", demo_cache)
        override(main, "INDIA_EVENTS_CACHE", {"timestamp": 0, "events": [], "fires": []})
        override(main, "HOTSPOT_EVENT_LOOKUP", None)
        override(main, "_MAINTENANCE_STATUS", dict(main._MAINTENANCE_STATUS))

        geo_file = root / "geo_cache.json"
        geo_file.write_text('{"23.7957,86.4304":{"district":"Dhanbad","city":"Dhanbad"}}')
        override(geo_validation, "GEO_CACHE_FILE", str(geo_file))
        override(geo_validation, "_GEO_CACHE", {})
        override(geo_validation, "_INITIALIZED", False)
        baseline_dir = root / "historical"
        shutil.copytree(historical_baseline.CACHE_DIR, baseline_dir)
        for mode in historical_baseline.MONITORING_REGIONS:
            manager = historical_baseline.get_historical_baseline_manager(mode)
            fresh = historical_baseline.HistoricalBaselineManager(str(baseline_dir), mode)
            stack.enter_context(patch.dict(manager.__dict__, vars(fresh)))

        weather = weather_service.weather_service
        override(weather, "cache_file", str(root / "weather.json"))
        override(weather, "_cache", {})
        override(weather_service, "requests", SimpleNamespace(get=offline_open_meteo_get, Timeout=requests.Timeout))
        stack.enter_context(patch.object(weather, "get_weather_for_location", return_value={
            "available": True, "temperature_c": 28.5, "u10": 2.1, "v10": -1.4,
            "wind_speed_mps": 2.52, "precipitation_mm": 0.0, "source": "test fixture",
        }))

        for name in ("firms_db", "firms_ingestion_service", "firms_sync_scheduler", "VERIFIED_EVENTS"):
            override(main, name, getattr(main, name))
        # ExitStack runs shutdown and checks the futures before restoring mocks.
        stack.callback(executor.wait_for_tasks)
        stack.callback(executor.shutdown, wait=True)
        main.initialize_services(main.FIRMSDatabase(db_path=str(database), auto_seed=False))
        yield root


def module_fixture(main):
    """Both pytest and unittest call the standard module setup/teardown hooks."""
    stack = ExitStack()

    def set_up():
        stack.enter_context(isolated_backend(main))

    return set_up, stack.close
