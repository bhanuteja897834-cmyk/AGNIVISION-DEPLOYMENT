import csv
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
import datetime
from functools import partial
from hashlib import sha256
import io
import json
import logging
import math
import os
import sys
import threading
import time

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, HTTPException, Query, Response
from fastapi.middleware.cors import CORSMiddleware
import requests

# Ensure local backend modules are discoverable regardless of execution cwd
sys.path.append(os.path.dirname(os.path.abspath(__file__)))
from typing import Annotated, Optional
from uuid import uuid4
from geo_validation import validate_geographic_domain
from event_engine import (
    cluster_observations_into_events,
    get_event_history_payload,
    associate_fresh_firms_hotspots,
    build_event_object
)
from historical_baseline import HistoricalBaselineManager, HistoricalBaselineUnavailable, get_historical_baseline_manager, historical_baseline_manager
from anomaly_analysis import analyze_event_anomaly
from evidence_fusion import fuse_event_evidence
from classification_engine import classify_thermal_event
from india_firms import india_firms_manager
from weather_service import get_weather_for_location, enrich_observations_with_weather
from ml_model import ml_model_service
from event_assessment import assess_event

if __package__:
    from .auth_dependencies import require_permission
    from .supabase_auth import Principal
    from .verification_storage import (
        VerificationStorageUnavailable, read_verified_events, resolve_verification_path, write_verified_events,
    )
else:
    from auth_dependencies import require_permission
    from supabase_auth import Principal
    from verification_storage import (
        VerificationStorageUnavailable, read_verified_events, resolve_verification_path, write_verified_events,
    )

try:
    from data.firms import FIRMSDatabase, FIRMSIngestionService, FIRMSClient, DEFAULT_INDIA_BBOX, FIRMSAutoSyncScheduler, FIRMSSpatioTemporalClusteringService
except ImportError:
    from backend.data.firms import FIRMSDatabase, FIRMSIngestionService, FIRMSClient, DEFAULT_INDIA_BBOX, FIRMSAutoSyncScheduler, FIRMSSpatioTemporalClusteringService

# Load environment variables from backend/.env or current working directory
ENV_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env")
firms_db = None
firms_ingestion_service = None
firms_sync_scheduler = None
_historical_preload_thread = None
_lifespan_lock = threading.Lock()
firms_clustering_service = FIRMSSpatioTemporalClusteringService()

DEMO_EVENTS_CACHE = {
    "timestamp": 0.0,
    "events": [],
    "fires": []
}

INDIA_EVENTS_CACHE = {
    "timestamp": 0.0,
    "events": [],
    "fires": []
}

EVENTS_CACHE = DEMO_EVENTS_CACHE
EVENTS_CACHE_LOCK = threading.RLock()
_FRESH_FIRMS_INITIALIZED = False


def _ensure_events_cache():
    """
    Ensures both demo events cache (Eastern India 918 observations / 147 events)
    and India-wide events cache (2301 observations / 989 events) are initialized.
    Purely loads cached baseline data from disk; does not trigger event association.
    """
    with EVENTS_CACHE_LOCK:
        # 1. Authoritative Eastern India Demo Cache
        if not DEMO_EVENTS_CACHE.get("events"):
            demo_data = india_firms_manager.get_eastern_india_dataset()
            if demo_data and "fires" in demo_data:
                events, clustered_fires = cluster_observations_into_events(demo_data["fires"])
                for ev in events:
                    try:
                        ev["system_classification"] = classify_thermal_event(ev).get("classification", "UNKNOWN")
                    except Exception:
                        ev["system_classification"] = "UNKNOWN"
                DEMO_EVENTS_CACHE["timestamp"] = time.time()
                DEMO_EVENTS_CACHE["events"] = events
                DEMO_EVENTS_CACHE["fires"] = clustered_fires
                logger.info(f"[EVENT_ENGINE] Initialized {len(events)} demo events from Eastern India dataset.")

        # 2. Authentic India-wide Events Cache
        if not INDIA_EVENTS_CACHE.get("events"):
            cached_events = india_firms_manager.load_cached_india_events()
            cached_obs = india_firms_manager.load_cached_india_observations()
            if cached_events and cached_obs:
                INDIA_EVENTS_CACHE["timestamp"] = time.time()
                INDIA_EVENTS_CACHE["events"] = cached_events
                INDIA_EVENTS_CACHE["fires"] = cached_obs.get("fires", [])
                logger.info(f"[EVENT_ENGINE] Loaded {len(cached_events)} India-wide events from disk cache.")
            elif cached_obs:
                events, clustered_fires = cluster_observations_into_events(cached_obs.get("fires", []))
                for ev in events:
                    try:
                        ev["system_classification"] = classify_thermal_event(ev).get("classification", "UNKNOWN")
                    except Exception:
                        ev["system_classification"] = "UNKNOWN"
                INDIA_EVENTS_CACHE["timestamp"] = time.time()
                INDIA_EVENTS_CACHE["events"] = events
                INDIA_EVENTS_CACHE["fires"] = clustered_fires
                india_firms_manager.save_india_events(events, total_observations=len(clustered_fires))
                logger.info(f"[EVENT_ENGINE] Clustered and saved {len(events)} India-wide events.")

        # Synchronize legacy reference
        EVENTS_CACHE["timestamp"] = DEMO_EVENTS_CACHE["timestamp"]
        EVENTS_CACHE["events"] = DEMO_EVENTS_CACHE["events"]
        EVENTS_CACHE["fires"] = DEMO_EVENTS_CACHE["fires"]


_ensure_events_cache_only = _ensure_events_cache


HOTSPOT_EVENT_LOOKUP = None
HOTSPOT_EVENT_LOOKUP_LOCK = threading.RLock()


def _get_hotspot_event_lookup():
    """
    Builds or returns a cached spatial-temporal lookup mapping
    (acq_date, acq_time, lat_4dp, lon_4dp) and (acq_date, lat_4dp, lon_4dp) -> event association metadata.
    """
    global HOTSPOT_EVENT_LOOKUP
    if HOTSPOT_EVENT_LOOKUP is not None:
        return HOTSPOT_EVENT_LOOKUP
    with HOTSPOT_EVENT_LOOKUP_LOCK:
        if HOTSPOT_EVENT_LOOKUP is not None:
            return HOTSPOT_EVENT_LOOKUP
        _ensure_events_cache()
        lookup = {}
        # 1. Populate from India events cache (member observations)
        for ev in INDIA_EVENTS_CACHE.get("events") or []:
            eid = ev.get("event_id")
            if not eid:
                continue
            for f in ev.get("observations", []):
                d = f.get("acq_date")
                t = str(f.get("acq_time") or "").strip().zfill(4)
                try:
                    lat = round(float(f.get("latitude")), 4)
                    lon = round(float(f.get("longitude")), 4)
                except (ValueError, TypeError):
                    continue
                entry = {
                    "event_id": eid,
                    "observation_id": f.get("observation_id"),
                    "persistence_days": ev.get("persistence_days", 1),
                    "risk_level": f.get("risk_level") or ev.get("risk_level"),
                    "risk_score": f.get("risk_score") if f.get("risk_score") is not None else ev.get("risk_score"),
                    "event_type": ev.get("event_type") or f.get("event_type") or ("Single Observation Event" if ev.get("observation_count") == 1 else "Multi-Observation Event")
                }
                lookup[(d, t, lat, lon)] = entry
                if (d, lat, lon) not in lookup:
                    lookup[(d, lat, lon)] = entry

        # Supplement for standalone fires in INDIA_EVENTS_CACHE
        india_fires = INDIA_EVENTS_CACHE.get("fires") or []
        for f in india_fires:
            eid = f.get("event_id")
            if not eid:
                continue
            d = f.get("acq_date")
            t = str(f.get("acq_time") or "").strip().zfill(4)
            try:
                lat = round(float(f.get("latitude")), 4)
                lon = round(float(f.get("longitude")), 4)
            except (ValueError, TypeError):
                continue
            entry = {
                "event_id": eid,
                "observation_id": f.get("observation_id"),
                "persistence_days": f.get("persistence_days", 1),
                "risk_level": f.get("risk_level"),
                "risk_score": f.get("risk_score"),
                "event_type": f.get("event_type")
            }
            lookup.setdefault((d, t, lat, lon), entry)
            lookup.setdefault((d, lat, lon), entry)

        # 2. Also incorporate Eastern India demo cache
        demo_fires = DEMO_EVENTS_CACHE.get("fires") or []
        for f in demo_fires:
            eid = f.get("event_id")
            if not eid:
                continue
            d = f.get("acq_date")
            t = str(f.get("acq_time") or "").strip().zfill(4)
            try:
                lat = round(float(f.get("latitude")), 4)
                lon = round(float(f.get("longitude")), 4)
            except (ValueError, TypeError):
                continue
            entry = {
                "event_id": eid,
                "observation_id": f.get("observation_id"),
                "persistence_days": f.get("persistence_days", 1),
                "risk_level": f.get("risk_level"),
                "risk_score": f.get("risk_score"),
                "event_type": f.get("event_type") or "Multi-Observation Event"
            }
            lookup.setdefault((d, t, lat, lon), entry)
            lookup.setdefault((d, lat, lon), entry)

        HOTSPOT_EVENT_LOOKUP = lookup
        return HOTSPOT_EVENT_LOOKUP


def sync_fresh_firms_events(
    batch_size: int = 250,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    *,
    db: Optional[FIRMSDatabase] = None
) -> int:
    """
    BUG-01 Scalable Pipeline: Evaluates fresh unassociated NASA FIRMS satellite observations
    (WHERE event_id IS NULL) from SQLite firms_db, associates them with existing persistent
    events or creates new persistent EVT-XXXXXX events, updates event_id directly in firms_db,
    persists them to disk and refreshes the in-memory lookup.
    Supports optional start_date and end_date to target specific ingestion date ranges.
    """
    global HOTSPOT_EVENT_LOOKUP
    db = firms_db if db is None else db
    _ensure_events_cache()
    with EVENTS_CACHE_LOCK:
        india_events = INDIA_EVENTS_CACHE.get("events")
        if not india_events:
            logger.warning("[EVENT_ENGINE] sync_fresh_firms_events aborted: INDIA_EVENTS_CACHE is empty.")
            return 0
        try:
            # Scalable Pipeline: query records requiring association (WHERE event_id IS NULL)
            # and process them in bounded batches until all unassociated records are associated
            eff_batch_size = max(100, int(batch_size))
            total_new_events = 0
            total_id_updates = 0
            total_queried = 0
            total_processed = 0
            any_updated = False

            while True:
                db_hotspots = db.query_unassociated_hotspots(
                    limit=eff_batch_size,
                    start_date=start_date,
                    end_date=end_date,
                    enrich_geo=False
                )
                if not db_hotspots:
                    break

                total_queried += len(db_hotspots)
                _MAINTENANCE_STATUS["records_queried"] = total_queried

                existing_fires = INDIA_EVENTS_CACHE.get("fires") or []
                updated_events, updated_fires, new_cnt = associate_fresh_firms_hotspots(
                    hotspot_records=db_hotspots,
                    existing_events=india_events,
                    existing_fires=existing_fires
                )
                total_processed += len(db_hotspots)
                _MAINTENANCE_STATUS["records_processed"] = total_processed

                # Persist newly minted, linked, or baseline synchronized event_ids back into SQLite database
                lookup = _get_hotspot_event_lookup()
                hash_to_eid = {
                    f.get("raw_hash"): f.get("event_id")
                    for f in updated_fires
                    if f.get("raw_hash") and f.get("event_id")
                }
                id_updates = []
                for h in db_hotspots:
                    d = h.get("acq_date")
                    t = str(h.get("acq_time") or "").strip().zfill(4)
                    try:
                        lat = round(float(h.get("latitude")), 4)
                        lon = round(float(h.get("longitude")), 4)
                    except (ValueError, TypeError):
                        lat, lon = None, None

                    base_match = (lookup.get((d, t, lat, lon)) or lookup.get((d, lat, lon))) if (lat is not None and lon is not None) else None
                    if base_match and base_match.get("event_id"):
                        eid = base_match.get("event_id")
                    else:
                        eid = h.get("event_id") or hash_to_eid.get(h.get("raw_hash"))

                    hid = h.get("id")
                    if eid and hid:
                        id_updates.append((eid, hid))

                if id_updates:
                    db.update_hotspot_event_ids(id_updates)
                    total_id_updates += len(id_updates)
                    _MAINTENANCE_STATUS["total_id_updates"] = total_id_updates

                total_new_events += new_cnt
                _MAINTENANCE_STATUS["new_events_associated"] = total_new_events
                if new_cnt > 0 or len(updated_fires) > len(existing_fires):
                    any_updated = True
                    india_events = updated_events
                    INDIA_EVENTS_CACHE["events"] = updated_events
                    INDIA_EVENTS_CACHE["fires"] = updated_fires

                # If batch size returned fewer records than requested or no IDs were updated, break to avoid looping
                if len(db_hotspots) < eff_batch_size or not id_updates:
                    break

            if any_updated or total_id_updates > 0:
                final_fires = INDIA_EVENTS_CACHE.get("fires") or []
                final_events = INDIA_EVENTS_CACHE.get("events") or []
                india_firms_manager.save_india_events(final_events, total_observations=len(final_fires))
                india_firms_manager.save_india_observations(final_fires)
                with HOTSPOT_EVENT_LOOKUP_LOCK:
                    HOTSPOT_EVENT_LOOKUP = None
                logger.info(
                    f"[EVENT_ENGINE] Fresh FIRMS association pipeline complete: "
                    f"{total_new_events} new persistent events created, {len(final_events)} total persistent events, "
                    f"{len(final_fires)} total clustered observations, {total_id_updates} db records assigned event_id."
                )
            return total_new_events
        except Exception as e:
            logger.exception(f"[EVENT_ENGINE] Error in sync_fresh_firms_events: {type(e).__name__}: {e}")
            raise




def find_event(clean_id: str, mode: Optional[str] = None) -> Optional[dict]:
    """
    Finds a persistent thermal event by event_id across active or demo data modes.
    Guarantees that demo landmark events (EVT-000029, EVT-000001, EVT-000002) remain 100% stable,
    while authentic India-wide events (EVT-000001..EVT-000989) are fully accessible.
    """
    _ensure_events_cache()
    sel_mode = (mode or "").strip().lower()

    with EVENTS_CACHE_LOCK:
        # Landmark EVT-000029 (Dhanbad Coal Belt, 133 observations) is the authoritative human-verified
        # landmark preserved with 133 observations across all modes
        if clean_id == "EVT-000029":
            for ev in DEMO_EVENTS_CACHE.get("events") or []:
                if ev.get("event_id") == "EVT-000029":
                    return ev

        if sel_mode in ("eastern_india", "demo", "east"):
            for ev in DEMO_EVENTS_CACHE.get("events") or []:
                if ev.get("event_id") == clean_id:
                    return ev

        elif sel_mode in ("india", "all_india"):
            for ev in INDIA_EVENTS_CACHE.get("events") or []:
                if ev.get("event_id") == clean_id:
                    return ev
            # Fallback to demo cache if not found in India cache
            for ev in DEMO_EVENTS_CACHE.get("events") or []:
                if ev.get("event_id") == clean_id:
                    return ev

        else:
            # Mode unspecified:
            for ev in DEMO_EVENTS_CACHE.get("events") or []:
                if ev.get("event_id") == clean_id:
                    return ev
            for ev in INDIA_EVENTS_CACHE.get("events") or []:
                if ev.get("event_id") == clean_id:
                    return ev

    # 3. SQLite Fallback: Reconstruct on-demand if observations exist in firms_db
    try:
        if firms_db is not None:
            db_obs = firms_db.query_hotspots_by_event_id(clean_id)
            if db_obs:
                is_singleton = (len(db_obs) == 1)
                event_obj = build_event_object(clean_id, db_obs, is_singleton=is_singleton)
                try:
                    event_obj["system_classification"] = classify_thermal_event(event_obj).get("classification", "UNKNOWN")
                except Exception:
                    event_obj["system_classification"] = "Single Observation Event" if is_singleton else "ACTIVE_FIRE"
                return event_obj
    except Exception as e:
        logger.warning(f"[EVENT_ENGINE] SQLite fallback lookup failed for {clean_id}: {e}")

    return None

# =========================================================
# CONFIGURATION & ENVIRONMENT
# =========================================================

logger = logging.getLogger("agnivision")
if not logger.handlers:
    handler = logging.StreamHandler()
    formatter = logging.Formatter("%(asctime)s [%(levelname)s] %(name)s: %(message)s")
    handler.setFormatter(formatter)
    logger.addHandler(handler)
logger.setLevel(logging.INFO)


def get_firms_map_key() -> str:
    """Retrieve NASA FIRMS MAP_KEY from NASA_FIRMS_MAP_KEY or FIRMS_MAP_KEY."""
    return (os.environ.get("NASA_FIRMS_MAP_KEY") or os.environ.get("FIRMS_MAP_KEY") or "").strip()


def sanitize_log(message: str, key: str = "") -> str:
    """Sanitize strings to ensure the FIRMS MAP_KEY is never exposed in logs or errors."""
    if not message:
        return ""
    if key and key in message:
        message = message.replace(key, "[REDACTED_MAP_KEY]")
    active_key = get_firms_map_key()
    if active_key and active_key in message:
        message = message.replace(active_key, "[REDACTED_MAP_KEY]")
    return message


# =========================================================
# FASTAPI APP & CORS
# =========================================================

@asynccontextmanager
async def lifespan(application):
    if not _lifespan_lock.acquire(blocking=False):
        raise RuntimeError("Backend lifespan is already active or did not shut down cleanly.")
    try:
        startup_services()
        yield
    finally:
        # Only allow a new lifespan to replace the bindings after cleanup succeeds.
        shutdown_services()
        _lifespan_lock.release()


app = FastAPI(title="AGNIVISION-GIS Backend", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://localhost:5174",
        "http://localhost:5175",
        "http://localhost:5176",
        "http://127.0.0.1:5173",
        "http://127.0.0.1:5174",
        "http://127.0.0.1:5175",
        "http://127.0.0.1:5176",
        "http://10.44.86.31:5173",
        "http://10.44.86.31:5174",
        "http://10.44.86.31:5175",
        "http://10.44.86.31:8001",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
def health_check():
    """Lightweight health check for reverse proxy probes (Railway/Docker)."""
    return {"status": "ok", "service": "agnivision-backend", "timestamp": time.time()}


_MAINTENANCE_LOCK = threading.Lock()
_MAINTENANCE_STATUS = {
    "is_running": False,
    "last_run_at": None,
    "state_backfilled": 0,
    "records_queried": 0,
    "records_processed": 0,
    "total_id_updates": 0,
    "new_events_associated": 0,
    "error": None,
    "start_date": None,
    "end_date": None
}


def run_database_maintenance_job(
    batch_size: int = 250,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None
) -> dict:
    """
    Safely backfills missing administrative states in controlled batches (250 per batch)
    yielding between chunks, then evaluates unassociated FIRMS observations into events.
    Thread-safe and non-blocking to server boot.
    Supports optional start_date and end_date filtering for targeted event backfills.
    """
    global _MAINTENANCE_STATUS
    if not _MAINTENANCE_LOCK.acquire(blocking=False):
        return {"status": "busy", "message": "Database maintenance is already in progress"}

    try:
        _MAINTENANCE_STATUS["is_running"] = True
        _MAINTENANCE_STATUS["error"] = None
        _MAINTENANCE_STATUS["records_queried"] = 0
        _MAINTENANCE_STATUS["records_processed"] = 0
        _MAINTENANCE_STATUS["total_id_updates"] = 0
        _MAINTENANCE_STATUS["new_events_associated"] = 0
        _MAINTENANCE_STATUS["start_date"] = start_date
        _MAINTENANCE_STATUS["end_date"] = end_date

        # 1. State attribution backfill in small controlled batches (only when not date-scoped to specific event range)
        fixed_states = 0
        if not (start_date or end_date):
            fixed_states = firms_db.backfill_states_with_geo_validation(batch_size=batch_size)
        _MAINTENANCE_STATUS["state_backfilled"] = fixed_states

        # 2. Fresh FIRMS event association
        _ensure_events_cache()
        new_events = sync_fresh_firms_events(
            batch_size=batch_size,
            start_date=start_date,
            end_date=end_date
        )
        _MAINTENANCE_STATUS["new_events_associated"] = new_events
        _MAINTENANCE_STATUS["last_run_at"] = time.time()

        logger.info(
            f"[MAINTENANCE] Job completed successfully: {fixed_states} states attributed, "
            f"{new_events} new events associated (start_date={start_date}, end_date={end_date})."
        )
        return {
            "status": "success",
            "state_backfilled": fixed_states,
            "records_queried": _MAINTENANCE_STATUS.get("records_queried", 0),
            "records_processed": _MAINTENANCE_STATUS.get("records_processed", 0),
            "total_id_updates": _MAINTENANCE_STATUS.get("total_id_updates", 0),
            "new_events_associated": new_events,
            "start_date": start_date,
            "end_date": end_date,
            "timestamp": time.time()
        }
    except Exception as e:
        err_msg = f"{type(e).__name__}: {e}"
        _MAINTENANCE_STATUS["error"] = err_msg
        _MAINTENANCE_STATUS["last_run_at"] = time.time()
        logger.exception(f"[MAINTENANCE] Error during maintenance job: {err_msg}")
        return {
            "status": "error",
            "error": err_msg,
            "records_queried": _MAINTENANCE_STATUS.get("records_queried", 0),
            "records_processed": _MAINTENANCE_STATUS.get("records_processed", 0),
            "total_id_updates": _MAINTENANCE_STATUS.get("total_id_updates", 0),
            "new_events_associated": _MAINTENANCE_STATUS.get("new_events_associated", 0)
        }
    finally:
        _MAINTENANCE_STATUS["is_running"] = False
        _MAINTENANCE_LOCK.release()


@app.post(
    "/api/v1/maintenance/backfill",
    dependencies=[Depends(require_permission("maintenance:backfill", require_aal2=True))],
)
def trigger_database_maintenance(payload: Optional[dict] = None):
    """
    On-demand maintenance endpoint to trigger bounded, batched state and event backfill
    without blocking application startup.
    Supports optional 'start_date' and 'end_date' (YYYY-MM-DD) for date-scoped event backfill.
    """
    p = payload or {}
    batch_size = int(p.get("batch_size") or 250)
    start_date = p.get("start_date")
    end_date = p.get("end_date")

    if start_date:
        try:
            d_start = datetime.datetime.strptime(str(start_date).strip(), "%Y-%m-%d").date()
            start_date = d_start.strftime("%Y-%m-%d")
        except ValueError as e:
            raise HTTPException(status_code=400, detail=f"Invalid start_date format: must be YYYY-MM-DD ({e})")

    if end_date:
        try:
            d_end = datetime.datetime.strptime(str(end_date).strip(), "%Y-%m-%d").date()
            end_date = d_end.strftime("%Y-%m-%d")
        except ValueError as e:
            raise HTTPException(status_code=400, detail=f"Invalid end_date format: must be YYYY-MM-DD ({e})")

    if start_date and end_date and start_date > end_date:
        raise HTTPException(
            status_code=400,
            detail=f"start_date ({start_date}) must be prior or equal to end_date ({end_date})"
        )

    threading.Thread(
        target=run_database_maintenance_job,
        kwargs={"batch_size": batch_size, "start_date": start_date, "end_date": end_date},
        daemon=True
    ).start()
    date_info = f", start_date={start_date}, end_date={end_date}" if (start_date or end_date) else ""
    return {"status": "started", "message": f"Maintenance job initiated in background with batch_size={batch_size}{date_info}"}


@app.get(
    "/api/v1/maintenance/status",
    dependencies=[Depends(require_permission("maintenance:read"))],
)
def get_maintenance_status():
    """Returns the current status of background database maintenance."""
    return {"status": "success", "maintenance": _MAINTENANCE_STATUS}


# =========================================================
# RISK CALCULATION
# =========================================================

def calculate_risk(brightness, confidence):
    try:
        brightness = float(brightness)
    except (ValueError, TypeError):
        return 0

    confidence_map = {
        "l": 30,
        "n": 60,
        "h": 90,
        "low": 30,
        "nominal": 60,
        "high": 90
    }

    confidence_score = confidence_map.get(
        str(confidence).strip().lower(),
        0
    )

    intensity_score = max(
        0,
        min(
            100,
            (brightness - 300) * 2
        )
    )

    risk = (
        0.6 * intensity_score
        + 0.4 * confidence_score
    )

    return round(risk, 1)


# =========================================================
# CONFIDENCE LABEL
# =========================================================

def get_confidence_label(confidence):
    confidence_map = {
        "l": "Low",
        "n": "Nominal",
        "h": "High",
        "low": "Low",
        "nominal": "Nominal",
        "high": "High"
    }

    return confidence_map.get(
        str(confidence).strip().lower(),
        "Unknown"
    )


# =========================================================
# PERSISTENCE
# =========================================================

def calculate_persistence(fires):
    location_dates = {}

    for fire in fires:
        try:
            lat = float(fire["latitude"])
            lon = float(fire["longitude"])
        except (ValueError, TypeError, KeyError):
            continue

        date = fire.get("acq_date")
        if not date:
            continue

        lat_cell = round(lat, 2)
        lon_cell = round(lon, 2)
        key = (lat_cell, lon_cell)

        if key not in location_dates:
            location_dates[key] = set()

        location_dates[key].add(date)

    for fire in fires:
        try:
            lat = float(fire["latitude"])
            lon = float(fire["longitude"])
        except (ValueError, TypeError, KeyError):
            fire["persistence_days"] = 1
            continue

        lat_cell = round(lat, 2)
        lon_cell = round(lon, 2)
        key = (lat_cell, lon_cell)

        fire["persistence_days"] = len(
            location_dates.get(key, set())
        )


# =========================================================
# HOME
# =========================================================

@app.get("/")
def home():
    return {
        "message": "AGNIVISION backend is running"
    }


# =========================================================
# HUMAN VERIFICATION / TRAINING DATASET
# =========================================================

DEFAULT_VERIFICATION_FILE = os.path.join(
    os.path.dirname(os.path.abspath(__file__)),
    "verified_events.json"
)
VERIFICATION_FILE = DEFAULT_VERIFICATION_FILE

VERIFICATION_LOCK = threading.Lock()

VERIFICATION_LABELS = {
    "ACTIVE_FIRE",
    "INDUSTRIAL_HEAT",
    "AGRICULTURAL_BURNING",
    "WILDLAND_FIRE",
    "UNKNOWN"
}


VERIFIED_EVENTS = []


def load_verified_events():
    return read_verified_events(VERIFICATION_FILE)


def _disable_verification_store(error):
    global VERIFIED_EVENTS
    VERIFIED_EVENTS = None
    logger.error("[VERIFY] %s Restore a valid dataset and restart the backend.", error)


def _verification_unavailable_error():
    return HTTPException(
        status_code=503,
        detail={"code": "verification_store_unavailable", "message": "Verification storage is unavailable."},
    )


def _require_verification_store():
    if (
        VERIFIED_EVENTS is not None
        and os.environ.get("RAILWAY_SERVICE_ID")
        and not os.path.isfile(VERIFICATION_FILE)
    ):
        _disable_verification_store("The Railway verification file is missing or inaccessible.")
    if VERIFIED_EVENTS is None:
        raise _verification_unavailable_error()
    return VERIFIED_EVENTS


def _initialize_verification_store():
    global VERIFIED_EVENTS, VERIFICATION_FILE
    with VERIFICATION_LOCK:
        try:
            VERIFICATION_FILE = resolve_verification_path(DEFAULT_VERIFICATION_FILE)
            VERIFIED_EVENTS = load_verified_events()
        except VerificationStorageUnavailable as exc:
            _disable_verification_store(exc)


def save_verified_events(events):
    _require_verification_store()
    try:
        write_verified_events(VERIFICATION_FILE, events)
    except VerificationStorageUnavailable as exc:
        _disable_verification_store(exc)
        raise _verification_unavailable_error() from exc


def _verification_revision(record):
    if record.get("revision"):
        return record["revision"]
    # Old JSON records remain readable without rewriting the dataset on startup.
    serialized = json.dumps(record, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return sha256(serialized.encode("utf-8")).hexdigest()


def _verification_event_id(record):
    return record.get("event_id") or (record.get("features") or {}).get("event_id")


def _verification_write_index(event_id, latitude, longitude, acq_date, acq_time):
    records = _require_verification_store()
    # An exact event ID wins over any historical coordinate-only match.
    if event_id:
        for index, record in enumerate(records):
            existing_id = _verification_event_id(record)
            if existing_id and existing_id.strip().upper() == event_id:
                return index

    for index, record in enumerate(records):
        if event_id and _verification_event_id(record):
            continue
        event = record.get("event") or {}
        old_lat = _verification_coordinate(event.get("latitude"), 90)
        old_lon = _verification_coordinate(event.get("longitude"), 180)
        if (
            old_lat is not None and old_lon is not None
            and abs(old_lat - latitude) < 0.0001
            and abs(old_lon - longitude) < 0.0001
            and event.get("acq_date") == acq_date
            and event.get("acq_time") == acq_time
        ):
            return index
    return -1


def _check_verification_precondition(expected_revision, index):
    records = _require_verification_store()
    current = records[index] if index != -1 else None
    if current is None and expected_revision is None:
        return
    if current is not None and expected_revision == _verification_revision(current):
        return
    if current is None:
        reason = "missing"
        message = "The saved decision could no longer be matched. Reload it before continuing."
    elif expected_revision is None:
        reason = "already_exists"
        message = "Another analyst has already saved a decision for this event. Reload the saved decision."
    else:
        reason = "stale"
        message = "Another analyst changed this decision. Reload the saved decision before editing."
    raise HTTPException(
        status_code=409,
        detail={"code": "verification_conflict", "reason": reason, "message": message},
    )


def _verification_text(value):
    return value if isinstance(value, str) else None


def _verification_coordinate(value, maximum):
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        return None
    try:
        coordinate = float(value)
    except (ValueError, OverflowError):
        return None
    return coordinate if math.isfinite(coordinate) and abs(coordinate) <= maximum else None


def _public_review_fields(record):
    return {
        "label": _verification_text(record.get("label")),
        "verified_at": _verification_text(record.get("verified_at")),
        "updated_at": _verification_text(record.get("updated_at")),
    }


def _public_verification_summary(record):
    event = record.get("event")
    if not isinstance(event, dict):
        event = {}
    features = record.get("features")
    legacy_id = features.get("event_id") if isinstance(features, dict) else None
    acquisition_time = event.get("acq_time")
    if type(acquisition_time) is int:
        acquisition_time = str(acquisition_time)

    return {
        "event_id": (
            _verification_text(record.get("event_id"))
            or _verification_text(legacy_id)
            or _verification_text(event.get("event_id"))
        ),
        "verified": True,
        **_public_review_fields(record),
        "event": {
            "latitude": _verification_coordinate(event.get("latitude", record.get("lat")), 90),
            "longitude": _verification_coordinate(event.get("longitude", record.get("lon")), 180),
            "acq_date": _verification_text(event.get("acq_date")),
            "acq_time": _verification_text(acquisition_time),
        },
    }


@app.get("/verified-events")
def get_verified_events():
    """List the public summaries for human-verified thermal events."""
    with VERIFICATION_LOCK:
        events = [_public_verification_summary(record) for record in _require_verification_store()]

    return {"ok": True, "count": len(events), "events": events}


@app.get("/verified-events/dataset", dependencies=[Depends(require_permission("verification:read"))])
def get_verified_dataset(response: Response):
    """
    Step 5: Dedicated read-only ground-truth dataset endpoint for future model evaluation.
    Does NOT train or modify records.
    Segregates records with complete AI snapshots vs historical/incomplete records.
    """
    response.headers["Cache-Control"] = "private, no-store"
    with VERIFICATION_LOCK:
        records = [dict(r, revision=_verification_revision(r)) for r in _require_verification_store()]

    total = len(records)
    complete_ai = [r for r in records if r.get("ai_snapshot_available") is True]
    complete_fv = [r for r in records if r.get("feature_vector_available") is True]
    historical = [r for r in records if not r.get("ai_snapshot_available")]

    label_counts = {lbl: 0 for lbl in sorted(VERIFICATION_LABELS)}
    for r in records:
        lbl = r.get("label")
        if lbl in label_counts:
            label_counts[lbl] += 1
        else:
            label_counts[lbl] = label_counts.get(lbl, 0) + 1

    return {
        "ok": True,
        "total_records": total,
        "complete_ai_snapshots": len(complete_ai),
        "complete_feature_vectors": len(complete_fv),
        "historical_incomplete_records": len(historical),
        "human_label_distribution": label_counts,
        "records": records
    }


@app.post("/verify-event")
def verify_event(
    payload: dict,
    response: Response,
    principal: Annotated[Principal, Depends(require_permission("verification:write"))],
):
    with VERIFICATION_LOCK:
        _require_verification_store()

    if not isinstance(payload, dict):
        raise HTTPException(
            status_code=400,
            detail={"error": "Invalid request body", "message": "Payload must be a JSON object"}
        )

    raw_label = payload.get("label")
    if not raw_label or not str(raw_label).strip():
        raise HTTPException(
            status_code=400,
            detail={
                "error": "Missing verification label",
                "message": f"Verification label is required and must be one of {sorted(VERIFICATION_LABELS)}",
                "allowed_labels": sorted(VERIFICATION_LABELS)
            }
        )

    label = str(raw_label).strip().upper()
    if label not in VERIFICATION_LABELS:
        raise HTTPException(
            status_code=400,
            detail={
                "error": "Invalid verification label",
                "message": f"Verification label must be one of {sorted(VERIFICATION_LABELS)}",
                "allowed_labels": sorted(VERIFICATION_LABELS)
            }
        )

    # Extract event_id if provided
    raw_event_id = payload.get("event_id") or payload.get("features", {}).get("event_id")
    clean_id = str(raw_event_id).strip().upper() if raw_event_id else None

    # If event_id is specified, validate that it exists
    target_event = None
    if clean_id:
        target_event = find_event(clean_id, mode=payload.get("mode"))
        if not target_event:
            raise HTTPException(
                status_code=404,
                detail=f"Persistent thermal event '{clean_id}' not found."
            )

    # Extract or infer coordinates
    raw_lat = payload.get("latitude")
    raw_lon = payload.get("longitude")
    if raw_lat is None and target_event:
        raw_lat = target_event.get("centroid", {}).get("latitude")
    if raw_lon is None and target_event:
        raw_lon = target_event.get("centroid", {}).get("longitude")

    if raw_lat is None or raw_lon is None:
        raise HTTPException(
            status_code=400,
            detail="Either a valid event_id or valid (latitude, longitude) coordinates must be provided."
        )

    try:
        latitude = float(raw_lat)
        longitude = float(raw_lon)
    except (TypeError, ValueError):
        raise HTTPException(
            status_code=400,
            detail="latitude and longitude must be valid numbers"
        )

    features = payload.get("features", {})
    if not isinstance(features, dict):
        raise HTTPException(
            status_code=400,
            detail="features must be an object"
        )

    if "expected_revision" not in payload:
        raise HTTPException(
            status_code=428,
            detail={"code": "verification_precondition_required",
                    "message": "Send expected_revision as null for a new decision or the saved revision for an edit."},
        )
    expected_revision = payload["expected_revision"]
    if expected_revision is not None and (
        not isinstance(expected_revision, str) or not expected_revision or len(expected_revision) > 64
    ):
        raise HTTPException(
            status_code=400,
            detail={"code": "invalid_verification_revision", "message": "Invalid verification revision."},
        )
    write_key = (clean_id, latitude, longitude, payload.get("acq_date"), payload.get("acq_time"))
    with VERIFICATION_LOCK:
        _check_verification_precondition(expected_revision, _verification_write_index(*write_key))

    # Clean free-text notes
    notes = str(payload.get("notes") or features.get("analyst_notes") or "").strip()[:2000]
    # Update notes inside features for schema compatibility
    features["analyst_notes"] = notes
    if clean_id and "event_id" not in features:
        features["event_id"] = clean_id

    # System classification at time of review
    system_class = payload.get("system_classification_at_review")
    if not system_class and target_event:
        system_class = target_event.get("classification")

    source_context = str(payload.get("source_context") or features.get("source") or "AGNIVISION Event Evaluation Station")
    now_iso = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    # Step 5: Capture complete AI snapshot at the time of human verification
    ai_snapshot = None
    ai_snapshot_available = False
    feature_vector_available = False

    if target_event:
        # 1. ML inference
        ml_class = None
        ml_conf = None
        ml_probs = None
        features_used = None
        try:
            ml_pred = ml_model_service.predict_event(target_event)
            if isinstance(ml_pred, dict) and ml_pred.get("status") == "ready":
                ml_class = ml_pred.get("predicted_class")
                ml_conf = ml_pred.get("confidence")
                ml_probs = ml_pred.get("probabilities")
                features_used = ml_pred.get("features_used")
        except Exception as e:
            logger.warning(f"[VERIFY] Could not capture ML prediction for {clean_id}: {e}")

        # 2. Contextual OSM asset data & baseline
        asset_data = None
        try:
            c = target_event.get("centroid") or {}
            c_lat = c.get("latitude") or latitude
            c_lon = c.get("longitude") or longitude
            if c_lat is not None and c_lon is not None:
                key = asset_cache_key(float(c_lat), float(c_lon), 5000)
                with ASSET_CACHE_LOCK:
                    cached_asset = ASSET_CACHE.get(key)
                if cached_asset:
                    asset_data = cached_asset.get("data")
        except Exception:
            pass

        # 3. Multi-source event assessment
        assessment_label = None
        assessment_conf = None
        assessment_exp = None
        evidence_data = None
        try:
            mgr = get_historical_baseline_manager(payload.get("mode"))
            assessment_res = assess_event(target_event, asset_data=asset_data, baseline_manager=mgr)
            if isinstance(assessment_res, dict) and "assessment" in assessment_res:
                assessment_label = assessment_res.get("assessment")
                assessment_conf = assessment_res.get("assessment_confidence")
                assessment_exp = assessment_res.get("explanation")
                evidence_data = assessment_res.get("evidence")
        except Exception as e:
            logger.warning(f"[VERIFY] Could not capture assessment for {clean_id}: {e}")

        # Evaluate feature vector completeness (exact 13 features)
        fv_required = [
            "brightness", "bright_t31", "frp", "detections_same_cell",
            "active_days_same_cell", "mean_frp_same_cell", "max_frp_same_cell",
            "frp_vs_local_mean", "temperature_c", "u10", "v10",
            "wind_speed_mps", "precipitation_mm"
        ]
        feature_vector_available = bool(features_used and all(k in features_used for k in fv_required))
        ai_snapshot_available = bool(ml_class is not None or assessment_label is not None)

        if ai_snapshot_available:
            ai_snapshot = {
                "ml_class": ml_class,
                "ml_confidence": ml_conf,
                "ml_probabilities": ml_probs,
                "assessment": assessment_label,
                "assessment_confidence": assessment_conf,
                "assessment_explanation": assessment_exp,
                "evidence": evidence_data,
                "features_used": features_used
            }

    with VERIFICATION_LOCK:
        replaced_index = _verification_write_index(*write_key)
        _check_verification_precondition(expected_revision, replaced_index)
        revision = uuid4().hex
        next_records = list(VERIFIED_EVENTS)

        if replaced_index != -1:
            old_rec = VERIFIED_EVENTS[replaced_index]
            record = {
                "event_id": clean_id or old_rec.get("event_id"),
                "revision": revision,
                "label": label,
                "verified": True,
                "verified_at": old_rec.get("verified_at") or now_iso,
                "updated_at": now_iso,
                "notes": notes,
                "system_classification_at_review": system_class or old_rec.get("system_classification_at_review"),
                "source_context": source_context,
                "ai_snapshot_available": ai_snapshot_available if ai_snapshot is not None else old_rec.get("ai_snapshot_available", False),
                "feature_vector_available": feature_vector_available if ai_snapshot is not None else old_rec.get("feature_vector_available", False),
                "ai_snapshot": ai_snapshot if ai_snapshot is not None else old_rec.get("ai_snapshot"),
                "event": {
                    "latitude": latitude,
                    "longitude": longitude,
                    "acq_date": payload.get("acq_date") or old_rec.get("event", {}).get("acq_date"),
                    "acq_time": payload.get("acq_time") or old_rec.get("event", {}).get("acq_time"),
                    "source": payload.get("source") or old_rec.get("event", {}).get("source", "NASA FIRMS")
                },
                "features": features
            }
            next_records[replaced_index] = record
            replaced = True
        else:
            record = {
                "event_id": clean_id,
                "revision": revision,
                "label": label,
                "verified": True,
                "verified_at": now_iso,
                "updated_at": None,
                "notes": notes,
                "system_classification_at_review": system_class,
                "source_context": source_context,
                "ai_snapshot_available": ai_snapshot_available,
                "feature_vector_available": feature_vector_available,
                "ai_snapshot": ai_snapshot,
                "event": {
                    "latitude": latitude,
                    "longitude": longitude,
                    "acq_date": payload.get("acq_date"),
                    "acq_time": payload.get("acq_time"),
                    "source": payload.get("source", "NASA FIRMS")
                },
                "features": features
            }
            next_records.append(record)
            replaced = False

        save_verified_events(next_records)
        VERIFIED_EVENTS[:] = next_records
        dataset_count = len(next_records)

    response.headers["Cache-Control"] = "private, no-store"
    return {
        "ok": True,
        "status": "VERIFIED",
        "event_id": clean_id,
        "label": label,
        "replaced_existing": replaced,
        "revision": revision,
        "dataset_count": dataset_count,
        "record": record if "verification:read" in principal.permissions else _public_verification_summary(record),
        "saved_to": "verified_events.json"
    }


def _find_event_verification(event_id: str, mode: Optional[str]):
    with VERIFICATION_LOCK:
        _require_verification_store()

    clean_id = event_id.strip().upper()
    target_event = find_event(clean_id, mode=mode)
    if not target_event:
        raise HTTPException(
            status_code=404,
            detail=f"Persistent thermal event '{clean_id}' not found."
        )

    with VERIFICATION_LOCK:
        records = _require_verification_store()
        for rec in records:
            record_id = _verification_event_id(rec)
            if record_id and record_id.strip().upper() == clean_id:
                return clean_id, rec

        matching_rec = None
        for rec in records:
            if not _verification_event_id(rec):
                c = target_event.get("centroid") or {}
                e_lat = rec.get("event", {}).get("latitude")
                e_lon = rec.get("event", {}).get("longitude")
                if e_lat is not None and e_lon is not None and c.get("latitude") is not None:
                    if abs(float(e_lat) - float(c["latitude"])) < 0.03 and abs(float(e_lon) - float(c["longitude"])) < 0.03:
                        matching_rec = rec
                        break

    return clean_id, matching_rec


def _public_verification_status(event_id, record):
    verified = record is not None
    return {
        "event_id": event_id,
        "status": "VERIFIED" if verified else "UNVERIFIED",
        "verified": verified,
        **_public_review_fields(record if verified else {}),
    }


@app.get("/events/{event_id}/verification")
def get_event_verification(event_id: str, mode: Optional[str] = None):
    """Return public verification status, label, and timestamps for one event."""
    clean_id, record = _find_event_verification(event_id, mode)
    return _public_verification_status(clean_id, record)


@app.get("/events/{event_id}/verification/details", dependencies=[Depends(require_permission("verification:read"))])
def get_event_verification_details(event_id: str, response: Response, mode: Optional[str] = None):
    """Read a single analyst audit record, including review notes and the saved AI snapshot."""
    clean_id, record = _find_event_verification(event_id, mode)
    response.headers["Cache-Control"] = "private, no-store"
    fields = record if record is not None else {}
    features = fields.get("features")
    legacy_notes = features.get("analyst_notes") if isinstance(features, dict) else None
    return {
        **_public_verification_status(clean_id, record),
        "revision": _verification_revision(record) if record is not None else None,
        "notes": fields.get("notes") or legacy_notes or "",
        "system_classification_at_review": fields.get("system_classification_at_review"),
        "ai_snapshot": fields.get("ai_snapshot"),
        "ai_snapshot_available": fields.get("ai_snapshot_available", False),
        "feature_vector_available": fields.get("feature_vector_available", False),
        "record": record,
    }


# =========================================================
# GEOGRAPHIC DOMAIN VALIDATION
# =========================================================

@app.get("/geo-validate")
def geo_validate(lat: str = "", lon: str = "", resolve_detailed: bool = False):
    """
    Validate and classify the geographic & land-cover domain of an observation coordinate.
    Accepts latitude and longitude as query parameters.
    Returns domain, status, administrative attribution (state, district, city), and source.
    """
    return validate_geographic_domain(lat, lon, resolve_detailed=resolve_detailed)


# =========================================================
# ATMOSPHERIC WEATHER & WIND (OPEN-METEO)
# =========================================================

@app.get("/weather")
def get_weather_endpoint(lat: float, lon: float):
    """
    Step 1: Test/debug endpoint to retrieve authentic atmospheric weather
    and wind data from Open-Meteo for a given latitude and longitude.
    """
    return get_weather_for_location(lat, lon)


# =========================================================
# FIRMS FIRE DATA
# =========================================================

@app.get("/fires")
def get_fires(mode: Optional[str] = None, region: Optional[str] = None):
    selected_mode = (mode or region or "india").strip().lower()

    # PRESERVED EASTERN INDIA DEMO MODE (West 82, South 20, East 90, North 27)
    if selected_mode in ("eastern_india", "demo", "east"):
        total_start = time.time()
        demo_data = india_firms_manager.get_eastern_india_dataset()
        if demo_data and "fires" in demo_data:
            fires_list = demo_data["fires"]
            enrich_observations_with_weather(fires_list)
            return {
                "mode": "eastern_india",
                "region": "Eastern India Demo Region",
                "bbox": "82,20,90,27",
                "source": "VIIRS_NOAA20_NRT",
                "count": len(fires_list),
                "fires": fires_list,
                "timing": {
                    "total_seconds": round(time.time() - total_start, 2)
                }
            }

    # DEFAULT: INDIA-WIDE NATIONAL COVERAGE (Bounding box: West 67, South 7, East 98, North 38)
    if selected_mode == "india" or selected_mode not in ("eastern_india", "demo", "east"):
        total_start = time.time()
        india_data = india_firms_manager.load_cached_india_observations()
        if not india_data:
            map_key = get_firms_map_key()
            if not map_key:
                raise HTTPException(
                    status_code=500,
                    detail="FIRMS_MAP_KEY is missing or not configured on the server. Please set FIRMS_MAP_KEY in backend/.env"
                )
            india_data = india_firms_manager.fetch_and_cache_india_observations(
                map_key,
                validate_geo_func=validate_geographic_domain,
                calc_risk_func=calculate_risk,
                conf_label_func=get_confidence_label
            )

        fires_list = india_data.get("fires", [])
        enrich_observations_with_weather(fires_list)
        return {
            "mode": "india",
            "region": "India-wide National Coverage",
            "bbox": "67,7,98,38",
            "source": "VIIRS_NOAA20_NRT",
            "count": india_data.get("count", len(fires_list)),
            "observations_outside_eastern_bbox": india_data.get("observations_outside_eastern_bbox", 0),
            "retrieved_at": india_data.get("retrieved_at"),
            "fires": fires_list,
            "timing": {
                "total_seconds": round(time.time() - total_start, 2)
            }
        }

    # FALLBACK / FETCH EASTERN INDIA DEMO MODE (West 82, South 20, East 90, North 27)
    total_start = time.time()
    map_key = get_firms_map_key()

    if not map_key:
        logger.error("[FIRMS] FIRMS_MAP_KEY environment variable is not configured.")
        raise HTTPException(
            status_code=500,
            detail="FIRMS_MAP_KEY is missing or not configured on the server. Please set FIRMS_MAP_KEY in backend/.env"
        )

    # Source and bounding box: VIIRS NOAA-20 NRT, India bounding box (West 82, South 20, East 90, North 27, 10-day range)
    source = "VIIRS_NOAA20_NRT"
    bbox = "82,20,90,27"

    # NASA FIRMS Area API allows a maximum of 5 days per single query (day_range [1..5]).
    # To cover a full 10-day NRT window without gaps, we retrieve two contiguous 5-day intervals:
    # 1. 5 days starting 9 days ago (acq_dates t-9 through t-5)
    # 2. Most recent 5 days up to today (acq_dates t-4 through t)
    today = datetime.date.today()
    start_date_earlier = (today - datetime.timedelta(days=9)).strftime("%Y-%m-%d")

    target_urls = [
        f"https://firms.modaps.eosdis.nasa.gov/api/area/csv/{map_key}/{source}/{bbox}/5/{start_date_earlier}",
        f"https://firms.modaps.eosdis.nasa.gov/api/area/csv/{map_key}/{source}/{bbox}/5"
    ]

    firms_start = time.time()
    raw_texts = []

    for url in target_urls:
        redacted_url = sanitize_log(url, map_key)
        logger.info(f"[FIRMS] Fetching observations from: {redacted_url}")

        try:
            response = requests.get(url, timeout=15)
        except requests.Timeout:
            logger.error(f"[FIRMS] Request timed out after 15s when querying FIRMS ({redacted_url})")
            raise HTTPException(
                status_code=504,
                detail="NASA FIRMS request timed out after 15 seconds. NASA servers may be experiencing high latency."
            )
        except requests.RequestException as e:
            safe_error = sanitize_log(str(e), map_key)
            logger.error(f"[FIRMS] Network exception connecting to NASA FIRMS: {safe_error}")
            raise HTTPException(
                status_code=502,
                detail=f"Could not connect to NASA FIRMS: {safe_error}"
            )

        if response.status_code != 200:
            safe_body = sanitize_log(response.text[:300], map_key).strip()
            logger.error(f"[FIRMS] NASA API returned HTTP {response.status_code}: {safe_body}")

            if response.status_code == 400 and "invalid map_key" in response.text.lower():
                raise HTTPException(
                    status_code=401,
                    detail="NASA FIRMS rejected the MAP_KEY as invalid. Please verify FIRMS_MAP_KEY in backend/.env."
                )

            raise HTTPException(
                status_code=502,
                detail=f"NASA FIRMS API returned HTTP {response.status_code}: {safe_body}"
            )

        raw_text = response.text.strip()
        if raw_text.startswith("<!DOCTYPE") or raw_text.startswith("<html"):
            logger.error("[FIRMS] NASA FIRMS returned HTML instead of CSV.")
            raise HTTPException(
                status_code=502,
                detail="NASA FIRMS returned an unexpected HTML response instead of CSV data."
            )

        if raw_text:
            raw_texts.append(raw_text)

    firms_time = round(time.time() - firms_start, 2)

    # Empty FIRMS response handling
    if not raw_texts:
        logger.warning("[FIRMS] NASA FIRMS returned an empty response body.")
        return {
            "count": 0,
            "fires": [],
            "timing": {
                "firms_request_seconds": firms_time,
                "persistence_seconds": 0.0,
                "risk_calculation_seconds": 0.0,
                "total_seconds": round(time.time() - total_start, 2)
            }
        }

    raw_rows = []
    headers = []
    for raw_text in raw_texts:
        try:
            csv_file = io.StringIO(raw_text)
            reader = csv.reader(csv_file)
            batch_headers = [h.strip() for h in next(reader, [])]
            if not headers and batch_headers:
                headers = batch_headers
            for row in reader:
                if len(row) == len(batch_headers):
                    raw_rows.append(dict(zip(batch_headers, [col.strip() for col in row])))
        except Exception as e:
            logger.error(f"[FIRMS] Failed to parse CSV: {e}")
            raise HTTPException(
                status_code=502,
                detail="NASA FIRMS returned a malformed CSV response."
            )

    if not headers or "latitude" not in headers or "longitude" not in headers:
        logger.error(f"[FIRMS] Malformed CSV from NASA FIRMS. Header: {headers}")
        raise HTTPException(
            status_code=502,
            detail="NASA FIRMS returned malformed CSV data without coordinate columns."
        )

    # Deduplicate strictly across overlapping observation intervals
    seen = set()
    fires = []
    for fire in raw_rows:
        dedup_key = (
            fire.get("latitude"),
            fire.get("longitude"),
            fire.get("acq_date"),
            fire.get("acq_time"),
            fire.get("satellite"),
            fire.get("track"),
            fire.get("scan")
        )
        if dedup_key in seen:
            continue
        seen.add(dedup_key)

        # Preserve actual FIRMS observation fields across sensors (MODIS / VIIRS)
        # VIIRS provides bright_ti4 (4µm) and bright_ti5 (11µm); MODIS provides brightness
        if "brightness" not in fire and "bright_ti4" in fire:
            fire["brightness"] = fire["bright_ti4"]
        elif "bright_ti4" not in fire and "brightness" in fire:
            fire["bright_ti4"] = fire["brightness"]

        if "type" not in fire:
            fire["type"] = None

        fires.append(fire)

    # Geographic Domain Validation
    # Evaluates land-cover domain (LAND, INLAND_WATER, COASTAL_NEAR_SHORE, OFFSHORE_MARINE, UNKNOWN_UNRESOLVED)
    # Uses in-memory spatial index and reuse cache to prevent expensive or redundant reverse geocoding
    geo_start = time.time()
    batch_geo_cache = {}
    for fire in fires:
        lat_val = fire.get("latitude")
        lon_val = fire.get("longitude")
        try:
            cache_key = (round(float(lat_val), 4), round(float(lon_val), 4))
        except (ValueError, TypeError):
            cache_key = None

        if cache_key and cache_key in batch_geo_cache:
            fire["geographic_validation"] = dict(batch_geo_cache[cache_key])
        else:
            validation_result = validate_geographic_domain(lat_val, lon_val, resolve_detailed=False)
            fire["geographic_validation"] = validation_result
            if cache_key:
                batch_geo_cache[cache_key] = validation_result

    geo_time = round(time.time() - geo_start, 2)

    # Persistence calculation
    persistence_start = time.time()
    calculate_persistence(fires)
    persistence_time = round(time.time() - persistence_start, 2)

    # Risk calculation
    risk_start = time.time()
    for fire in fires:
        raw_confidence = fire.get("confidence") or ""
        fire["confidence_label"] = get_confidence_label(raw_confidence)

        base_risk = calculate_risk(
            fire.get("bright_ti4"),
            raw_confidence
        )

        persistence = fire.get("persistence_days", 1)
        if persistence >= 3:
            persistence_bonus = 20
        elif persistence == 2:
            persistence_bonus = 10
        else:
            persistence_bonus = 0

        final_risk = min(100, base_risk + persistence_bonus)
        fire["risk_score"] = round(final_risk, 1)

        if fire["risk_score"] >= 80:
            fire["risk_level"] = "Critical"
        elif fire["risk_score"] >= 60:
            fire["risk_level"] = "High"
        elif fire["risk_score"] >= 30:
            fire["risk_level"] = "Moderate"
        else:
            fire["risk_level"] = "Low"

    risk_time = round(time.time() - risk_start, 2)

    # Event Clustering
    # Groups discrete FIRMS observations into persistent spatiotemporal Events
    cluster_start = time.time()
    events, fires = cluster_observations_into_events(fires)
    cluster_time = round(time.time() - cluster_start, 2)

    for ev in events:
        try:
            ev["system_classification"] = classify_thermal_event(ev).get("classification", "UNKNOWN")
        except Exception:
            ev["system_classification"] = "UNKNOWN"

    with EVENTS_CACHE_LOCK:
        DEMO_EVENTS_CACHE["timestamp"] = time.time()
        DEMO_EVENTS_CACHE["events"] = events
        DEMO_EVENTS_CACHE["fires"] = fires
        EVENTS_CACHE["timestamp"] = time.time()
        EVENTS_CACHE["events"] = events
        EVENTS_CACHE["fires"] = fires

    total_time = round(time.time() - total_start, 2)

    # Asynchronously prefetch top-priority OSM assets in the background
    prefetch_assets(fires)

    # Persist Eastern India snapshot to disk for immutable demo stability
    india_firms_manager.save_eastern_india_snapshot(fires)

    # Enrich observations with authentic Open-Meteo atmospheric features
    enrich_observations_with_weather(fires)

    return {
        "count": len(fires),
        "fires": fires,
        "timing": {
            "firms_request_seconds": firms_time,
            "geo_validation_seconds": geo_time,
            "persistence_seconds": persistence_time,
            "risk_calculation_seconds": risk_time,
            "clustering_seconds": cluster_time,
            "total_seconds": total_time
        }
    }


@app.get("/fires/india")
def get_india_fires():
    """
    Dedicated endpoint for authentic India-wide NASA FIRMS VIIRS NOAA-20 NRT observations.
    Bounding box: West 67, South 7, East 98, North 38.
    """
    return get_fires(mode="india")


@app.get("/fires/modes")
def get_fires_modes():
    """
    Returns available FIRMS data modes and metadata:
    - eastern_india: Eastern India demo region (bbox 82,20,90,27, 918 observations)
    - india: Full-India national coverage (bbox 67,7,98,38, 2301 observations)
    """
    return india_firms_manager.get_status()


@app.get("/fires/demo")
def get_demo_fires():
    """
    Dedicated endpoint for the authoritative 918-observation Eastern India demo dataset.
    Bounding box: West 82, South 20, East 90, North 27.
    """
    return get_fires(mode="eastern_india")


# =========================================================
# EVENTS INTELLIGENCE LAYER
# =========================================================

@app.get("/events")
def get_events(
    mode: Optional[str] = None,
    page: Optional[int] = Query(None, ge=1, description="Page number for pagination (1-indexed)"),
    page_size: Optional[int] = Query(None, ge=1, le=500, description="Items per page (max 500)"),
    start_date: Optional[str] = Query(None, description="Filter events with detection >= start_date (YYYY-MM-DD)"),
    end_date: Optional[str] = Query(None, description="Filter events with detection <= end_date (YYYY-MM-DD)")
):
    """
    Retrieve persistent thermal events generated from NASA FIRMS observations
    via rule-based spatiotemporal clustering.
    Supports mode='eastern_india' (147 demo events) or mode='india' (989+ events).
    Supports optional server-side pagination and temporal date filtering for high performance.
    """
    _ensure_events_cache()
    selected_mode = (mode or "").strip().lower()
    with EVENTS_CACHE_LOCK:
        if selected_mode in ("eastern_india", "demo", "east"):
            ev_list = DEMO_EVENTS_CACHE["events"]
            fi_list = DEMO_EVENTS_CACHE["fires"]
        elif selected_mode in ("india", "all_india"):
            ev_list = INDIA_EVENTS_CACHE["events"]
            fi_list = INDIA_EVENTS_CACHE["fires"]
        else:
            if INDIA_EVENTS_CACHE["events"]:
                ev_list = INDIA_EVENTS_CACHE["events"]
                fi_list = INDIA_EVENTS_CACHE["fires"]
            else:
                ev_list = DEMO_EVENTS_CACHE["events"]
                fi_list = DEMO_EVENTS_CACHE["fires"]

        filtered_events = ev_list

        # Optional date filtering
        if start_date or end_date:
            def matches_date(ev):
                f_date = (ev.get("first_detected") or "")[:10]
                l_date = (ev.get("last_detected") or "")[:10]
                if start_date and l_date and l_date < start_date:
                    return False
                if end_date and f_date and f_date > end_date:
                    return False
                return True
            filtered_events = [e for e in filtered_events if matches_date(e)]

        total_matching = len(filtered_events)

        # Pagination support
        if page is not None:
            p_size = page_size if page_size is not None else 50
            start_idx = (page - 1) * p_size
            end_idx = start_idx + p_size
            paged_events = filtered_events[start_idx:end_idx]
            return {
                "count": total_matching,
                "total_observations": len(fi_list),
                "page": page,
                "page_size": p_size,
                "total_pages": max(1, (total_matching + p_size - 1) // p_size),
                "events": paged_events
            }

        return {
            "count": total_matching,
            "total_observations": len(fi_list),
            "events": filtered_events
        }


@app.get("/ml/predict")
def ml_predict(
    event_id: Optional[str] = None,
    lat: Optional[float] = None,
    lon: Optional[float] = None,
    brightness: Optional[float] = None,
    bright_t31: Optional[float] = None,
    frp: Optional[float] = None,
    mode: Optional[str] = None,
    model_version: Optional[str] = None
):
    """
    ML Model Inference Endpoint supporting:
      - V1: 25-feature production model (legacy fallback)
      - V2: 28-feature Candidate B model (enhanced with context distances)
    Returns: status, predicted_class, confidence, probabilities, features_used, model_version, and feature_schema_version.
    """
    if event_id:
        clean_id = event_id.strip().upper()
        target_event = find_event(clean_id, mode=mode)
        if not target_event:
            raise HTTPException(status_code=404, detail=f"Persistent thermal event '{clean_id}' not found.")
        result = ml_model_service.predict_event(target_event, model_version=model_version)
        result["event_id"] = clean_id
        return result

    if lat is not None and lon is not None:
        obs = {
            "latitude": lat,
            "longitude": lon,
            "brightness": brightness,
            "bright_t31": bright_t31,
            "frp": frp
        }
        return ml_model_service.predict_observation(obs, model_version=model_version)

    raise HTTPException(
        status_code=400,
        detail="Please provide either 'event_id' (e.g. ?event_id=EVT-000029) or coordinates ('lat' and 'lon')."
    )


@app.get("/ml/metadata")
def ml_metadata(version: Optional[str] = None):
    """
    Returns diagnostic inspection metadata for the trained Random Forest classifier.
    Pass version='v2' for the 28-feature Candidate B model metadata, or 'v1' for legacy production model.
    """
    return ml_model_service.get_model_metadata(version=version)


@app.get("/events/{event_id}")
@app.get("/api/v1/events/{event_id}")
def get_event_by_id(event_id: str, mode: Optional[str] = None):
    """
    Retrieve details, aggregated metadata, and all member observations for a specific persistent thermal event.
    Enriched safely with ML Random Forest classification prediction.
    """
    clean_id = event_id.strip().upper()
    target_event = find_event(clean_id, mode=mode)
    if not target_event:
        raise HTTPException(status_code=404, detail=f"Persistent thermal event '{clean_id}' not found.")
    
    event_copy = dict(target_event)
    try:
        event_copy["ml_prediction"] = ml_model_service.predict_event(
            target_event,
            model_version="v2"
        )
        if ml_model_service.is_ready("v2"):
            event_copy["ml_prediction_v2"] = ml_model_service.predict_event(target_event, model_version="v2")
        if ml_model_service.is_ready("v3"):
            event_copy["ml_prediction_v3"] = ml_model_service.predict_event(target_event, model_version="v3")
    except Exception as e:
        logger.warning(f"[ML_MODEL] Could not compute ML prediction for event {clean_id}: {e}")
        event_copy["ml_prediction"] = {"status": "unavailable", "reason": str(e)}

    # Contextual OSM asset data if available
    asset_data = None
    centroid = target_event.get("centroid") or {}
    c_lat = centroid.get("latitude")
    c_lon = centroid.get("longitude")
    if c_lat is not None and c_lon is not None:
        try:
            key = asset_cache_key(float(c_lat), float(c_lon), 5000)
            with ASSET_CACHE_LOCK:
                cached_asset = ASSET_CACHE.get(key)
            if cached_asset:
                asset_data = cached_asset.get("data")
        except (ValueError, TypeError):
            pass

    # Safely attach multi-source event assessment
    try:
        mgr = get_historical_baseline_manager(mode)
        event_copy["event_assessment"] = assess_event(target_event, asset_data=asset_data, baseline_manager=mgr)
    except Exception as e:
        logger.warning(f"[ASSESSMENT] Could not compute assessment for event {clean_id}: {e}")
        event_copy["event_assessment"] = None

    return event_copy


@app.get("/events/{event_id}/assessment")
def get_event_assessment(event_id: str, mode: Optional[str] = None):
    """
    Step 3: Evidence-Based Event Assessment Layer
    Synthesizes ML prediction, FIRMS thermal radiance, persistence, historical anomaly,
    and contextual OSM infrastructure into an explainable assessment.
    """
    clean_id = event_id.strip().upper()
    target_event = find_event(clean_id, mode=mode)
    if not target_event:
        raise HTTPException(status_code=404, detail=f"Persistent thermal event '{clean_id}' not found.")

    mgr = get_historical_baseline_manager(mode)
    _ensure_historical_baseline(mgr)

    asset_data = None
    centroid = target_event.get("centroid") or {}
    c_lat = centroid.get("latitude")
    c_lon = centroid.get("longitude")
    if c_lat is not None and c_lon is not None:
        try:
            key = asset_cache_key(float(c_lat), float(c_lon), 5000)
            with ASSET_CACHE_LOCK:
                cached_asset = ASSET_CACHE.get(key)
            if cached_asset:
                asset_data = cached_asset.get("data")
        except (ValueError, TypeError):
            pass

    return assess_event(target_event, asset_data=asset_data, baseline_manager=mgr)


@app.get("/events/{event_id}/history")
def get_event_history(event_id: str, mode: Optional[str] = None):
    """
    Retrieve the chronological observation history and spatiotemporal summaries
    for a specific persistent thermal event.
    """
    clean_id = event_id.strip().upper()
    target_event = find_event(clean_id, mode=mode)
    if not target_event:
        raise HTTPException(status_code=404, detail=f"Persistent thermal event '{clean_id}' not found.")
    return get_event_history_payload(target_event)


@app.get("/events/{event_id}/anomaly")
def get_event_anomaly(event_id: str, mode: Optional[str] = None):
    """
    Step 6: Event-vs-Historical-Baseline Anomaly Analysis
    Compares the selected persistent thermal event against the 0.1° historical baseline.
    """
    mgr = get_historical_baseline_manager(mode)
    _ensure_historical_baseline(mgr)
    clean_id = event_id.strip().upper()
    target_event = find_event(clean_id, mode=mode)
    if not target_event:
        raise HTTPException(status_code=404, detail=f"Persistent thermal event '{clean_id}' not found.")
    return analyze_event_anomaly(target_event, mgr)


@app.get("/events/{event_id}/evidence")
def get_event_evidence(event_id: str, mode: Optional[str] = None):
    """
    Step 7: Evidence Fusion / Source Assessment
    Collects, organizes, and assesses the strength and limitations of all evidence
    available for the selected persistent thermal event across 7 dimensions.
    """
    clean_id = event_id.strip().upper()
    target_event = find_event(clean_id, mode=mode)
    if not target_event:
        raise HTTPException(status_code=404, detail=f"Persistent thermal event '{clean_id}' not found.")

    # 1. Step 6 Historical Anomaly Analysis (reusing existing baseline engine)
    mgr = get_historical_baseline_manager(mode)
    anomaly_result = None
    try:
        if mgr.is_loaded:
            anomaly_result = analyze_event_anomaly(target_event, mgr)
        else:
            map_key = get_firms_map_key()
            if map_key:
                mgr.load_or_fetch(map_key)
                if mgr.is_loaded:
                    anomaly_result = analyze_event_anomaly(target_event, mgr)
    except Exception as e:
        logger.warning(f"[EVIDENCE_FUSION] Historical baseline anomaly query error: {sanitize_log(str(e))}")

    # 2. Contextual OSM facility lookup
    centroid = target_event.get("centroid") or {}
    c_lat = centroid.get("latitude")
    c_lon = centroid.get("longitude")
    asset_data = None

    if c_lat is not None and c_lon is not None:
        try:
            lat_f = float(c_lat)
            lon_f = float(c_lon)
            key = asset_cache_key(lat_f, lon_f, 5000)
            with ASSET_CACHE_LOCK:
                cached_asset = ASSET_CACHE.get(key)
            if cached_asset:
                asset_data = cached_asset.get("data")
            else:
                with ASSET_CACHE_LOCK:
                    inflight = key in ASSET_INFLIGHT
                if not inflight:
                    ASSET_EXECUTOR.submit(fetch_and_cache_assets, lat_f, lon_f, 5000)
        except (ValueError, TypeError):
            pass

    # 3. Fuse evidence profile
    return fuse_event_evidence(target_event, anomaly_result=anomaly_result, asset_data=asset_data)


@app.get("/events/{event_id}/classification")
def get_event_classification(event_id: str, mode: Optional[str] = None):
    """
    Step 8: Thermal Event Classification Engine
    Produces a transparent, deterministic rule-based source classification
    for a persistent thermal event.
    """
    clean_id = event_id.strip().upper()
    target_event = find_event(clean_id, mode=mode)
    if not target_event:
        raise HTTPException(status_code=404, detail=f"Persistent thermal event '{clean_id}' not found.")

    # 1. Historical Anomaly lookup
    mgr = get_historical_baseline_manager(mode)
    anomaly_result = None
    try:
        if mgr.is_loaded:
            anomaly_result = analyze_event_anomaly(target_event, mgr)
        else:
            map_key = get_firms_map_key()
            if map_key:
                mgr.load_or_fetch(map_key)
                if mgr.is_loaded:
                    anomaly_result = analyze_event_anomaly(target_event, mgr)
    except Exception as e:
        logger.warning(f"[CLASSIFICATION] Historical baseline anomaly query error: {sanitize_log(str(e))}")

    # 2. Contextual OSM facility lookup
    centroid = target_event.get("centroid") or {}
    c_lat = centroid.get("latitude")
    c_lon = centroid.get("longitude")
    asset_data = None

    if c_lat is not None and c_lon is not None:
        try:
            lat_f = float(c_lat)
            lon_f = float(c_lon)
            key = asset_cache_key(lat_f, lon_f, 5000)
            with ASSET_CACHE_LOCK:
                cached_asset = ASSET_CACHE.get(key)
            if cached_asset:
                asset_data = cached_asset.get("data")
            else:
                with ASSET_CACHE_LOCK:
                    inflight = key in ASSET_INFLIGHT
                if not inflight:
                    ASSET_EXECUTOR.submit(fetch_and_cache_assets, lat_f, lon_f, 5000)
        except (ValueError, TypeError):
            pass

    # 3. Fuse evidence profile
    evidence_profile = fuse_event_evidence(target_event, anomaly_result=anomaly_result, asset_data=asset_data)

    # 4. Classify event
    return classify_thermal_event(
        event=target_event,
        evidence_profile=evidence_profile,
        anomaly_result=anomaly_result,
        asset_data=asset_data
    )


# =========================================================
# OPENSTREETMAP ASSETS
# =========================================================

OVERPASS_ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
]

ASSET_CACHE = {}
ASSET_CACHE_TTL = 600  # 10 minutes
ASSET_CACHE_FILE = os.path.join(
    os.path.dirname(os.path.abspath(__file__)),
    "asset_cache.json"
)

ASSET_CACHE_LOCK = threading.Lock()
ASSET_INFLIGHT = set()
ASSET_EXECUTOR = None


def empty_asset_counts():
    return {
        "hospitals": 0,
        "schools": 0,
        "buildings": 0,
        "roads": 0,
        "power": 0,
        "industrial": 0
    }


def asset_cache_key(lat, lon, radius):
    return (round(lat, 3), round(lon, 3), radius)


def asset_cache_key_string(key):
    return f"{key[0]:.3f},{key[1]:.3f},{key[2]}"


def load_asset_cache():
    if not os.path.exists(ASSET_CACHE_FILE):
        return

    try:
        with open(ASSET_CACHE_FILE, "r", encoding="utf-8") as f:
            raw = json.load(f)

        with ASSET_CACHE_LOCK:
            for key_string, entry in raw.items():
                lat, lon, radius = key_string.split(",")
                ASSET_CACHE[(float(lat), float(lon), int(radius))] = entry
    except Exception as e:
        logger.warning(f"[ASSETS] Cache load skipped: {e}")


def save_asset_cache():
    try:
        with ASSET_CACHE_LOCK:
            raw = {
                asset_cache_key_string(key): value
                for key, value in ASSET_CACHE.items()
            }

        temp_file = ASSET_CACHE_FILE + ".tmp"
        with open(temp_file, "w", encoding="utf-8") as f:
            json.dump(raw, f)
        os.replace(temp_file, ASSET_CACHE_FILE)
    except Exception as e:
        logger.warning(f"[ASSETS] Cache save skipped: {e}")




def build_asset_query(lat, lon, radius):
    return f"""
    [out:json][timeout:25];

    (
        nwr["amenity"="hospital"]
            (around:{radius},{lat},{lon});

        nwr["amenity"="school"]
            (around:{radius},{lat},{lon});

        nwr["building"]
            (around:{radius},{lat},{lon});

        nwr["power"="substation"]
            (around:{radius},{lat},{lon});

        nwr["power"="plant"]
            (around:{radius},{lat},{lon});

        nwr["industrial"]
            (around:{radius},{lat},{lon});

        nwr["highway"~"^(primary|secondary|tertiary)$"]
            (around:{radius},{lat},{lon});
    );

    out center;
    """


def query_overpass(lat, lon, radius):
    query = build_asset_query(lat, lon, radius)

    headers = {
        "User-Agent": "AGNIVISION-GIS/1.0",
        "Accept": "application/json"
    }

    last_error = None

    for overpass_url in OVERPASS_ENDPOINTS:
        try:
            response = requests.post(
                overpass_url,
                data=query,
                headers=headers,
                timeout=7
            )

            if response.status_code == 200:
                try:
                    return response.json(), None
                except ValueError:
                    last_error = "Invalid JSON response"
            else:
                last_error = f"HTTP {response.status_code}"

        except requests.RequestException as e:
            last_error = str(e)

    return None, last_error


LOCAL_OSM_DF_PATHS = [
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "osm_industrial_facilities.joblib"),
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "ml_training_v2", "context", "osm_industrial_facilities.parquet"),
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "context", "osm_industrial_facilities.parquet"),
]
_LOCAL_OSM_DF = None
_LOCAL_OSM_DF_LOCK = threading.Lock()


def _get_local_osm_df():
    global _LOCAL_OSM_DF
    with _LOCAL_OSM_DF_LOCK:
        if _LOCAL_OSM_DF is not None:
            return _LOCAL_OSM_DF
        for path in LOCAL_OSM_DF_PATHS:
            if os.path.exists(path):
                try:
                    if path.endswith(".joblib"):
                        import joblib
                        _LOCAL_OSM_DF = joblib.load(path)
                    else:
                        import pandas as pd
                        _LOCAL_OSM_DF = pd.read_parquet(path)
                    logger.info(f"[ASSETS] Loaded local OSM industrial dataframe: {len(_LOCAL_OSM_DF)} rows")
                    return _LOCAL_OSM_DF
                except Exception as e:
                    logger.warning(f"[ASSETS] Failed loading local OSM dataframe {path}: {e}")
        return None


def get_local_osm_fallback(lat, lon, radius=5000):
    """
    Safe offline/local fallback when Overpass is unavailable, slow, or times out.
    Queries the pre-compiled static OSM industrial facilities spatial index.

    SAFETY & ACCURACY GUARANTEES:
    - Queries the validated 47,660 OSM industrial facilities index.
    - Preserves 5km radius semantics.
    - Only populates industrial count and facilities supported by the local index.
    - Does NOT fabricate buildings, hospitals, schools, roads, or power-grid counts;
      those unsupported categories strictly remain 0.
    """
    counts = empty_asset_counts()
    assets = []

    try:
        from ml_context import context_registry_manager, to_km_coords_single
        if context_registry_manager.is_ready:
            radius_km = float(radius) / 1000.0
            q = to_km_coords_single(float(lat), float(lon))
            indices = context_registry_manager._osm_tree.query_ball_point(q[0], radius_km)
            counts["industrial"] = len(indices)

            df = _get_local_osm_df()
            if df is not None and len(indices) > 0:
                for idx in indices[:50]:
                    try:
                        row = df[idx] if isinstance(df, list) else df.iloc[idx]
                        name = str(row.get("name", "") if isinstance(row, dict) else row["name"]).strip()
                        if name == "nan":
                            name = ""
                        feat = str(row.get("feature_type", "industrial") if isinstance(row, dict) else row.get("feature_type", "industrial"))
                        if not name:
                            name = feat.replace("landuse:", "").replace("man_made:", "").capitalize() or "Industrial Facility"
                        assets.append({
                            "type": "industrial",
                            "name": name,
                            "latitude": float(row["latitude"]),
                            "longitude": float(row["longitude"])
                        })
                    except Exception:
                        continue
    except Exception as e:
        logger.warning(f"[ASSETS] Local OSM fallback query failed: {e}")

    return {
        "ok": True,
        "center": {
            "latitude": lat,
            "longitude": lon
        },
        "radius_m": radius,
        "counts": counts,
        "assets": assets,
        "source": "OpenStreetMap / Local Offline Fallback",
        "cached": False,
        "fallback": True
    }


def parse_asset_response(lat, lon, radius, data):
    elements = data.get("elements", [])
    assets = []
    counts = empty_asset_counts()

    for element in elements:
        tags = element.get("tags", {})

        asset_lat = element.get("lat")
        asset_lon = element.get("lon")

        if asset_lat is None:
            center = element.get("center", {})
            asset_lat = center.get("lat")
            asset_lon = center.get("lon")

        if asset_lat is None or asset_lon is None:
            continue

        asset_type = "other"

        if tags.get("amenity") == "hospital":
            asset_type = "hospital"
            counts["hospitals"] += 1
        elif tags.get("amenity") == "school":
            asset_type = "school"
            counts["schools"] += 1
        elif "industrial" in tags:
            asset_type = "industrial"
            counts["industrial"] += 1
        elif tags.get("power") in ["substation", "plant"]:
            asset_type = "power"
            counts["power"] += 1
        elif tags.get("highway"):
            asset_type = "road"
            counts["roads"] += 1
        elif "building" in tags:
            asset_type = "building"
            counts["buildings"] += 1

        assets.append({
            "type": asset_type,
            "name": tags.get("name", "Unnamed"),
            "latitude": asset_lat,
            "longitude": asset_lon
        })

    # Keep all infrastructure, cap dense building markers for browser performance
    buildings = [a for a in assets if a["type"] == "building"]
    important_assets = [a for a in assets if a["type"] != "building"]

    assets = important_assets + buildings[:250]

    return {
        "ok": True,
        "center": {
            "latitude": lat,
            "longitude": lon
        },
        "radius_m": radius,
        "counts": counts,
        "assets": assets,
        "source": "OpenStreetMap / Overpass",
        "cached": False
    }


def fetch_and_cache_assets(lat, lon, radius=5000):
    key = asset_cache_key(lat, lon, radius)

    with ASSET_CACHE_LOCK:
        if key in ASSET_INFLIGHT:
            return
        ASSET_INFLIGHT.add(key)

    try:
        logger.info(f"[ASSETS] Background fetch started: {key}")
        data, error = query_overpass(lat, lon, radius)

        if data is not None:
            result = parse_asset_response(lat, lon, radius, data)
            logger.info(f"[ASSETS] Overpass query succeeded: {key} -> {result['counts']}")
        else:
            logger.warning(f"[ASSETS] Overpass unavailable ({error}). Engaging local OSM fallback: {key}")
            result = get_local_osm_fallback(lat, lon, radius)
            logger.info(f"[ASSETS] Local fallback used: {key} -> {result['counts']}")

        with ASSET_CACHE_LOCK:
            ASSET_CACHE[key] = {
                "timestamp": time.time(),
                "data": result
            }

        save_asset_cache()
        logger.info(f"[ASSETS] Cached: {key} -> {result['counts']}")

    finally:
        with ASSET_CACHE_LOCK:
            ASSET_INFLIGHT.discard(key)


def prefetch_assets(fires, radius=5000):
    candidates = []

    for fire in fires:
        try:
            lat = float(fire["latitude"])
            lon = float(fire["longitude"])
            risk = float(fire.get("risk_score", 0))
        except (ValueError, TypeError, KeyError):
            continue

        candidates.append((risk, lat, lon))

    # Only prefetch the five highest-risk events to prevent Overpass overload
    candidates.sort(reverse=True)
    candidates = candidates[:5]

    for _, lat, lon in candidates:
        key = asset_cache_key(lat, lon, radius)

        with ASSET_CACHE_LOCK:
            cached = ASSET_CACHE.get(key)
            fresh = (
                cached is not None
                and time.time() - cached["timestamp"] < ASSET_CACHE_TTL
            )
            already_running = key in ASSET_INFLIGHT

        if fresh or already_running:
            continue

        ASSET_EXECUTOR.submit(
            fetch_and_cache_assets,
            lat,
            lon,
            radius
        )


@app.get("/assets")
def get_assets(
    lat: float,
    lon: float,
    radius: int = 5000
):
    key = asset_cache_key(lat, lon, radius)

    with ASSET_CACHE_LOCK:
        cached = ASSET_CACHE.get(key)
        inflight = key in ASSET_INFLIGHT

    if cached:
        age = time.time() - cached["timestamp"]
        result = cached["data"].copy()
        result["cached"] = True
        result["cache_age_seconds"] = round(age)

        if age >= ASSET_CACHE_TTL and not inflight:
            ASSET_EXECUTOR.submit(
                fetch_and_cache_assets,
                lat,
                lon,
                radius
            )
            result["refreshing"] = True

        return result

    if not inflight:
        ASSET_EXECUTOR.submit(
            fetch_and_cache_assets,
            lat,
            lon,
            radius
        )

    return {
        "ok": True,
        "status": "loading",
        "center": {
            "latitude": lat,
            "longitude": lon
        },
        "radius_m": radius,
        "counts": empty_asset_counts(),
        "assets": [],
        "source": "OpenStreetMap / Overpass",
        "cached": False
    }


# =========================================================
# HISTORICAL BASELINE FOUNDATION (STEP 5)
# =========================================================

def _ensure_historical_baseline(mgr: Optional[HistoricalBaselineManager] = None):
    """Try the local cache before fetching. The manager records unavailable data."""
    target_mgr = mgr or historical_baseline_manager
    if not target_mgr.is_loaded:
        try:
            target_mgr.load_or_fetch(get_firms_map_key())
        except HistoricalBaselineUnavailable:
            pass


def initialize_services(db: FIRMSDatabase):
    """Bind the API, ingestion service, and scheduler to the same database."""
    global firms_db, firms_ingestion_service, firms_sync_scheduler
    firms_db = db
    firms_ingestion_service = FIRMSIngestionService(db=db)
    firms_sync_scheduler = FIRMSAutoSyncScheduler(ingestion_service=firms_ingestion_service)
    firms_sync_scheduler.post_sync_hook = partial(sync_fresh_firms_events, db=db)
    _initialize_verification_store()
    load_asset_cache()


def startup_services():
    """Start background services on server startup."""
    global ASSET_EXECUTOR, _historical_preload_thread
    load_dotenv(dotenv_path=ENV_FILE)
    if os.environ.get("WEB_CONCURRENCY", "1").strip() != "1":
        raise RuntimeError("Verification storage requires WEB_CONCURRENCY=1 and one backend replica.")
    initialize_services(FIRMSDatabase(auto_seed=True))
    ASSET_EXECUTOR = ThreadPoolExecutor(max_workers=2)

    try:
        firms_sync_scheduler.start()
    except Exception as e:
        logger.error(f"[FIRMS_SYNC] Failed to start automatic sync scheduler: {e}")

    map_key = get_firms_map_key()
    if map_key:
        baseline_manager = historical_baseline_manager

        def _bg_load():
            try:
                baseline_manager.load_or_fetch(map_key)
            except Exception as e:
                logger.warning(f"[HISTORICAL] Background baseline preload warning: {sanitize_log(str(e), map_key)}")

        _historical_preload_thread = threading.Thread(
            target=_bg_load, name="agnivision-historical-preload", daemon=True
        )
        _historical_preload_thread.start()


def shutdown_services():
    """Drain owned workers before releasing services, even after partial startup."""
    global firms_db, firms_ingestion_service, firms_sync_scheduler
    global ASSET_EXECUTOR, _historical_preload_thread
    try:
        if firms_sync_scheduler is not None:
            firms_sync_scheduler.stop()
            firms_sync_scheduler = None
    finally:
        try:
            if _historical_preload_thread is not None:
                if _historical_preload_thread.is_alive():
                    _historical_preload_thread.join()
                _historical_preload_thread = None
        finally:
            if ASSET_EXECUTOR is not None:
                ASSET_EXECUTOR.shutdown(wait=True, cancel_futures=True)
                ASSET_EXECUTOR = None

    firms_ingestion_service = None
    firms_db = None


@app.get("/historical-baseline/summary")
def get_historical_baseline_summary(mode: Optional[str] = None):
    mgr = get_historical_baseline_manager(mode)
    _ensure_historical_baseline(mgr)
    return mgr.get_summary()


@app.get("/historical-baseline/daily")
def get_historical_baseline_daily(mode: Optional[str] = None):
    mgr = get_historical_baseline_manager(mode)
    _ensure_historical_baseline(mgr)
    return mgr.get_daily()


@app.get("/historical-baseline/grid")
def get_historical_baseline_grid(mode: Optional[str] = None):
    mgr = get_historical_baseline_manager(mode)
    _ensure_historical_baseline(mgr)
    return mgr.get_grid()


@app.get("/historical-baseline/status")
def get_historical_baseline_status(mode: Optional[str] = None):
    mgr = get_historical_baseline_manager(mode)
    _ensure_historical_baseline(mgr)
    return mgr.get_status()


# Events intelligence layer initializes lazily on-demand when requested by endpoints


# =========================================================
# NASA FIRMS TEMPORAL HOTSPOT DATA PIPELINE ENDPOINTS
# =========================================================

@app.get("/api/v1/hotspots")
def get_temporal_hotspots(
    start_date: str,
    end_date: str,
    source: Optional[str] = None,
    satellite: Optional[str] = None,
    bbox: Optional[str] = None,
    limit: int = 1000,
    offset: int = 0,
    sort: str = "ASC"
):
    """
    Retrieves authentic NASA FIRMS hotspot observations strictly within the inclusive date range [start_date, end_date].
    Supports optional filtering by source, satellite, bounding box (W,S,E,N), and pagination.
    """
    if not start_date or not end_date:
        raise HTTPException(
            status_code=400,
            detail="Both 'start_date' and 'end_date' query parameters are required (format: YYYY-MM-DD)."
        )

    try:
        d_start = datetime.datetime.strptime(str(start_date).strip(), "%Y-%m-%d").date()
        d_end = datetime.datetime.strptime(str(end_date).strip(), "%Y-%m-%d").date()
    except ValueError as e:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid date format: must be YYYY-MM-DD ({e})"
        )

    if d_start > d_end:
        raise HTTPException(
            status_code=400,
            detail=f"start_date ({start_date}) must be prior or equal to end_date ({end_date})"
        )

    bbox_dict = None
    if bbox:
        try:
            parts = [float(p.strip()) for p in bbox.split(",")]
            if len(parts) == 4:
                bbox_dict = {"west": parts[0], "south": parts[1], "east": parts[2], "north": parts[3]}
            else:
                raise ValueError("bbox must contain 4 comma-separated coordinates: west,south,east,north")
        except Exception as e:
            raise HTTPException(
                status_code=400,
                detail=f"Invalid bbox parameter '{bbox}': {e}"
            )

    safe_limit = max(1, min(int(limit), 10000))
    safe_offset = max(0, int(offset))

    total_matching, records = firms_db.query_hotspots(
        start_date=d_start.strftime("%Y-%m-%d"),
        end_date=d_end.strftime("%Y-%m-%d"),
        source=source,
        satellite=satellite,
        bbox=bbox_dict,
        limit=safe_limit,
        offset=safe_offset,
        sort_order=sort
    )

    lookup = _get_hotspot_event_lookup()
    for rec in records:
        d = rec.get("acq_date")
        t = str(rec.get("acq_time") or "").strip().zfill(4)
        try:
            lat = round(float(rec.get("latitude")), 4)
            lon = round(float(rec.get("longitude")), 4)
        except (ValueError, TypeError):
            lat, lon = None, None

        match = None
        if lat is not None and lon is not None:
            match = lookup.get((d, t, lat, lon)) or lookup.get((d, lat, lon))

        if match:
            rec["event_id"] = match.get("event_id")
            rec["observation_id"] = match.get("observation_id") or (f"OBS-H-{rec.get('id')}" if rec.get("id") else None)
            rec["persistence_days"] = match.get("persistence_days", 1)
            rec["event_type"] = match.get("event_type")
            if match.get("risk_level") and not rec.get("risk_level"):
                rec["risk_level"] = match.get("risk_level")
            if match.get("risk_score") is not None and rec.get("risk_score") is None:
                rec["risk_score"] = match.get("risk_score")
        else:
            rec["event_id"] = rec.get("event_id") or None
            rec["observation_id"] = f"OBS-H-{rec.get('id')}" if rec.get("id") else None
            rec["persistence_days"] = 1
            rec["event_type"] = None

    return {
        "status": "success",
        "start_date": d_start.strftime("%Y-%m-%d"),
        "end_date": d_end.strftime("%Y-%m-%d"),
        "total": total_matching,
        "total_matching": total_matching,
        "limit": safe_limit,
        "offset": safe_offset,
        "count": len(records),
        "hotspots": records,
        "observations": records
    }


@app.get("/api/v1/hotspots/clusters")
def get_temporal_hotspot_clusters(
    start_date: str = Query(..., description="Start date (YYYY-MM-DD) inclusive"),
    end_date: str = Query(..., description="End date (YYYY-MM-DD) inclusive"),
    spatial_radius_km: float = Query(3.0, ge=0.1, le=50.0, description="Spatial proximity radius in km"),
    min_observations: int = Query(1, ge=1, le=1000, description="Minimum observations to form a cluster"),
    source: Optional[str] = Query(None, description="Filter by FIRMS source"),
    satellite: Optional[str] = Query(None, description="Filter by satellite"),
    bbox: Optional[str] = Query(None, description="Optional bounding box 'west,south,east,north'")
):
    """
    Stage 3 Spatio-Temporal Intelligence:
    Aggregates discrete FIRMS hotspot detections into spatial clusters,
    computes temporal persistence, and classifies FRP thermal intensity.
    """
    try:
        d_start = datetime.datetime.strptime(str(start_date).strip(), "%Y-%m-%d").date()
        d_end = datetime.datetime.strptime(str(end_date).strip(), "%Y-%m-%d").date()
    except ValueError as e:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid date format. Expected YYYY-MM-DD: {e}"
        )

    if d_start > d_end:
        raise HTTPException(
            status_code=400,
            detail=f"start_date ({start_date}) must be prior or equal to end_date ({end_date})"
        )

    bbox_dict = None
    if bbox:
        try:
            parts = [float(x.strip()) for x in bbox.split(",")]
            if len(parts) == 4:
                bbox_dict = {"west": parts[0], "south": parts[1], "east": parts[2], "north": parts[3]}
            else:
                raise ValueError("bbox must contain 4 comma-separated coordinates: west,south,east,north")
        except Exception as e:
            raise HTTPException(
                status_code=400,
                detail=f"Invalid bbox parameter '{bbox}': {e}"
            )

    # Fetch observations across requested range (up to 10,000 observations)
    _, records = firms_db.query_hotspots(
        start_date=d_start.strftime("%Y-%m-%d"),
        end_date=d_end.strftime("%Y-%m-%d"),
        source=source,
        satellite=satellite,
        bbox=bbox_dict,
        limit=10000,
        offset=0,
        sort_order="ASC"
    )

    result = firms_clustering_service.cluster_hotspots(
        observations=records,
        start_date=d_start.strftime("%Y-%m-%d"),
        end_date=d_end.strftime("%Y-%m-%d"),
        spatial_radius_km=spatial_radius_km,
        min_observations=min_observations
    )

    lookup = _get_hotspot_event_lookup()
    rec_event_map = {}
    for rec in records:
        d = rec.get("acq_date")
        t = str(rec.get("acq_time") or "").strip().zfill(4)
        try:
            lat = round(float(rec.get("latitude")), 4)
            lon = round(float(rec.get("longitude")), 4)
        except (ValueError, TypeError):
            lat, lon = None, None
        if lat is not None and lon is not None:
            m = lookup.get((d, t, lat, lon)) or lookup.get((d, lat, lon))
            if m and rec.get("id") is not None:
                rec_event_map[rec.get("id")] = m

    for clu in result.get("clusters", []):
        obs_ids = clu.get("observation_ids", [])
        matched_entries = [rec_event_map[oid] for oid in obs_ids if oid in rec_event_map and rec_event_map[oid].get("event_id")]
        if matched_entries:
            clu["event_id"] = matched_entries[0].get("event_id")
            clu["event_type"] = matched_entries[0].get("event_type")
        else:
            clu["event_id"] = None
            clu["event_type"] = None

    return result



@app.get("/api/v1/hotspots/sync/status")
def get_temporal_hotspots_sync_status():
    """
    Returns the operational status of the automatic NASA FIRMS periodic synchronization service (Stage 2C).
    Includes last sync execution metrics, next scheduled execution time, and error states.
    """
    return firms_sync_scheduler.get_status()


@app.post(
    "/api/v1/hotspots/sync",
    dependencies=[Depends(require_permission("firms:sync", require_aal2=True))],
)
def sync_temporal_hotspots(payload: Optional[dict] = None):
    """
    Triggers an on-demand synchronization of NASA FIRMS observations into SQLite.
    Accepts either 'days' (e.g. recent 3 days) or specific 'start_date' and 'end_date'.
    Protected by concurrency locks to prevent overlap with automatic sync.
    """
    payload = payload or {}
    start_date = payload.get("start_date")
    end_date = payload.get("end_date")
    days = payload.get("days")
    sources = payload.get("sources")
    bbox = payload.get("bbox")

    key = get_firms_map_key()
    if not key:
        raise HTTPException(
            status_code=500,
            detail="NASA_FIRMS_MAP_KEY is missing or not configured on the server. Please configure NASA_FIRMS_MAP_KEY in backend/.env"
        )

    res = firms_sync_scheduler.trigger_sync(
        is_manual=True,
        days=int(days) if days else None,
        start_date=start_date,
        end_date=end_date,
        sources=sources,
        bbox=bbox
    )

    if res.get("status") == "busy":
        raise HTTPException(
            status_code=409,
            detail="A FIRMS synchronization job is already in progress. Please retry after completion."
        )

    if res.get("status") == "error":
        raise HTTPException(status_code=400, detail=res.get("error"))

    if res.get("status") in ("success", "partial_error"):
        new_cnt = sync_fresh_firms_events()
        res["new_persistent_events"] = new_cnt

    return res


@app.get("/api/v1/hotspots/stats")
def get_temporal_hotspots_stats():
    """Returns overview statistics of stored NASA FIRMS temporal observations in SQLite."""
    return {
        "status": "success",
        "database": firms_db.db_path,
        "stats": firms_db.get_stats()
    }


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8001, workers=1)
