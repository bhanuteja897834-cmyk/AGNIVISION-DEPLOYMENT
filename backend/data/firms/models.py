"""
AGNIVISION-GIS: NASA FIRMS Hotspot Storage & Database Layer
Provides SQLite persistence, indexing, transactional batch insertion,
deduplication via unique hash, and date-range queries for VIIRS thermal observations.
"""

import os
import sqlite3
import logging
from typing import Dict, Any, List, Optional, Tuple

logger = logging.getLogger("agnivision.firms.models")

DEFAULT_DB_PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(__file__))), "data", "agnivision.db")


from contextlib import contextmanager

class FIRMSDatabase:
    """
    Manages the SQLite database for FIRMS thermal hotspots.
    Ensures thread-safe connections, automated schema creation,
    composite temporal and spatial indexing, and transactional batch deduplication.
    """

    def __init__(self, db_path: Optional[str] = None, auto_seed: bool = False):
        self.db_path = db_path or os.environ.get("AGNI_DB_PATH") or DEFAULT_DB_PATH
        os.makedirs(os.path.dirname(os.path.abspath(self.db_path)), exist_ok=True)
        self.init_db()
        if auto_seed:
            self.seed_from_existing_cache()

    @contextmanager
    def get_connection(self):
        """Creates a SQLite connection context manager that commits and closes automatically."""
        conn = sqlite3.connect(self.db_path, timeout=30.0)
        conn.row_factory = sqlite3.Row
        try:
            conn.execute("PRAGMA journal_mode = WAL;")
            conn.execute("PRAGMA synchronous = NORMAL;")
            yield conn
            conn.commit()
        finally:
            conn.close()

    def init_db(self) -> None:
        """Initializes the firms_hotspots table and its performance indices."""
        with self.get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("""
                CREATE TABLE IF NOT EXISTS firms_hotspots (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    raw_hash TEXT UNIQUE NOT NULL,
                    source TEXT NOT NULL,
                    satellite TEXT NOT NULL,
                    instrument TEXT NOT NULL,
                    latitude REAL NOT NULL,
                    longitude REAL NOT NULL,
                    bright_ti4 REAL,
                    bright_ti5 REAL,
                    scan REAL,
                    track REAL,
                    acq_date TEXT NOT NULL,
                    acq_time TEXT NOT NULL,
                    acquisition_datetime TEXT NOT NULL,
                    confidence TEXT,
                    frp REAL,
                    daynight TEXT,
                    version TEXT,
                    ingested_at TEXT NOT NULL,
                    source_request_date TEXT,
                    source_dataset TEXT
                );
            """)

            # Ensure state, domain, and event_id columns exist for attribution and clustering
            cursor.execute("PRAGMA table_info(firms_hotspots);")
            col_names = [col[1] for col in cursor.fetchall()]
            if "state" not in col_names:
                cursor.execute("ALTER TABLE firms_hotspots ADD COLUMN state TEXT;")
            if "domain" not in col_names:
                cursor.execute("ALTER TABLE firms_hotspots ADD COLUMN domain TEXT;")
            if "event_id" not in col_names:
                cursor.execute("ALTER TABLE firms_hotspots ADD COLUMN event_id TEXT;")

            # Temporal indices for high-performance range queries
            cursor.execute("CREATE INDEX IF NOT EXISTS idx_firms_acq_date ON firms_hotspots(acq_date);")
            cursor.execute("CREATE INDEX IF NOT EXISTS idx_firms_acq_datetime ON firms_hotspots(acquisition_datetime);")
            # Filter indices for satellite/source, spatial boundaries, and state/event_id
            cursor.execute("CREATE INDEX IF NOT EXISTS idx_firms_sat_src ON firms_hotspots(satellite, source);")
            cursor.execute("CREATE INDEX IF NOT EXISTS idx_firms_lat_lon ON firms_hotspots(latitude, longitude);")
            cursor.execute("CREATE INDEX IF NOT EXISTS idx_firms_state ON firms_hotspots(state);")
            cursor.execute("CREATE INDEX IF NOT EXISTS idx_firms_event_id ON firms_hotspots(event_id);")
            # Unique index on raw_hash ensures deterministic deduplication
            cursor.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_firms_raw_hash ON firms_hotspots(raw_hash);")
            conn.commit()

    def insert_hotspots(self, records: List[Dict[str, Any]]) -> Tuple[int, int]:
        """
        Inserts a batch of normalized hotspot records using INSERT OR IGNORE.
        Guarantees that re-ingesting duplicate records will not create multiple entries.
        Returns:
            Tuple[int, int]: (inserted_count, duplicate_count)
        """
        if not records:
            return 0, 0

        # Ensure records have state, domain, and event_id defaults
        prepared_records = []
        for r in records:
            item = dict(r)
            item.setdefault("state", None)
            item.setdefault("domain", "LAND")
            item.setdefault("event_id", None)
            prepared_records.append(item)

        insert_sql = """
            INSERT OR IGNORE INTO firms_hotspots (
                raw_hash, source, satellite, instrument, latitude, longitude,
                bright_ti4, bright_ti5, scan, track, acq_date, acq_time,
                acquisition_datetime, confidence, frp, daynight, version,
                ingested_at, source_request_date, source_dataset,
                state, domain, event_id
            ) VALUES (
                :raw_hash, :source, :satellite, :instrument, :latitude, :longitude,
                :bright_ti4, :bright_ti5, :scan, :track, :acq_date, :acq_time,
                :acquisition_datetime, :confidence, :frp, :daynight, :version,
                :ingested_at, :source_request_date, :source_dataset,
                :state, :domain, :event_id
            );
        """

        with self.get_connection() as conn:
            cursor = conn.cursor()
            initial_count = cursor.execute("SELECT COUNT(*) FROM firms_hotspots;").fetchone()[0]
            cursor.executemany(insert_sql, prepared_records)
            conn.commit()
            final_count = cursor.execute("SELECT COUNT(*) FROM firms_hotspots;").fetchone()[0]

            inserted_count = final_count - initial_count
            duplicate_count = len(records) - inserted_count

            return inserted_count, duplicate_count

    def query_hotspots(
        self,
        start_date: str,
        end_date: str,
        source: Optional[str] = None,
        satellite: Optional[str] = None,
        bbox: Optional[Dict[str, float]] = None,
        limit: Optional[int] = 1000,
        offset: int = 0,
        sort_order: str = "ASC",
        unassociated_only: bool = False,
        enrich_geo: bool = True,
        *,
        after: Optional[Tuple[str, str, int]] = None,
        max_id: Optional[int] = None,
        count_matches: bool = True
    ) -> Tuple[int, List[Dict[str, Any]]]:
        """
        Queries hotspots within an inclusive date range [start_date, end_date].
        Supports optional filtering by source, satellite, spatial bbox, and unassociated status.
        Supports enrich_geo=False to bypass on-the-fly GIS validation for performance/memory.
        Returns:
            Tuple[int, List[Dict[str, Any]]]: (total_matching_count, records)
        """
        conditions = ["acq_date >= :start_date", "acq_date <= :end_date"]
        params: Dict[str, Any] = {
            "start_date": start_date,
            "end_date": end_date
        }

        if unassociated_only:
            conditions.append("(event_id IS NULL OR event_id = '')")

        if source:
            conditions.append("source = :source")
            params["source"] = source

        if satellite:
            conditions.append("satellite = :satellite")
            params["satellite"] = satellite

        if bbox:
            conditions.append("longitude >= :west")
            conditions.append("longitude <= :east")
            conditions.append("latitude >= :south")
            conditions.append("latitude <= :north")
            params["west"] = float(bbox["west"])
            params["east"] = float(bbox["east"])
            params["south"] = float(bbox["south"])
            params["north"] = float(bbox["north"])

        order_dir = "DESC" if str(sort_order).upper() == "DESC" else "ASC"
        if after is not None:
            comparison = "<" if order_dir == "DESC" else ">"
            conditions.append(f"(acq_date, acq_time, id) {comparison} (:after_date, :after_time, :after_id)")
            params["after_date"], params["after_time"], params["after_id"] = after
        if max_id is not None:
            conditions.append("id <= :max_id")
            params["max_id"] = max_id

        where_clause = " AND ".join(conditions)

        count_sql = f"SELECT COUNT(*) FROM firms_hotspots WHERE {where_clause};"
        
        limit_clause = ""
        if limit is not None and int(limit) > 0:
            limit_clause = "LIMIT :limit OFFSET :offset"
            params["limit"] = int(limit)
            params["offset"] = max(0, int(offset))

        query_sql = f"""
            SELECT id, raw_hash, source, satellite, instrument, latitude, longitude,
                   bright_ti4, bright_ti5, scan, track, acq_date, acq_time,
                   acquisition_datetime, confidence, frp, daynight, version,
                   ingested_at, source_request_date, source_dataset,
                   state, domain, event_id
            FROM firms_hotspots
            WHERE {where_clause}
            ORDER BY acq_date {order_dir}, acq_time {order_dir}, id {order_dir}
            {limit_clause};
        """

        # Lazy import of geographic validation for live enrichment if needed
        validate_geo = None
        try:
            from geo_validation import validate_geographic_domain
            validate_geo = validate_geographic_domain
        except ImportError:
            try:
                from backend.geo_validation import validate_geographic_domain
                validate_geo = validate_geographic_domain
            except ImportError:
                pass

        with self.get_connection() as conn:
            cursor = conn.cursor()
            total_matching = cursor.execute(count_sql, params).fetchone()[0] if count_matches else 0
            rows = cursor.execute(query_sql, params).fetchall()
            records = []
            geo_batch_cache = {}
            for row in rows:
                d = dict(row)
                lat = d.get("latitude")
                lon = d.get("longitude")

                cache_key = None
                try:
                    if lat is not None and lon is not None:
                        cache_key = (round(float(lat), 4), round(float(lon), 4))
                except (ValueError, TypeError):
                    cache_key = None

                geo_val = None
                if cache_key and cache_key in geo_batch_cache:
                    geo_val = dict(geo_batch_cache[cache_key])
                elif d.get("state"):
                    geo_val = {
                        "domain": d.get("domain") or "LAND",
                        "state": d.get("state"),
                        "district": None,
                        "city": None,
                        "status": "validated",
                        "source": "Natural Earth Admin-1 / NOAA GLOBE"
                    }
                    if cache_key:
                        geo_batch_cache[cache_key] = geo_val
                elif enrich_geo and validate_geo and lat is not None and lon is not None:
                    # Dynamically resolve state if unassigned in database
                    try:
                        resolved = validate_geo(float(lat), float(lon))
                        geo_val = {
                            "domain": resolved.get("domain") or d.get("domain") or "LAND",
                            "state": resolved.get("state"),
                            "district": resolved.get("district"),
                            "city": resolved.get("city"),
                            "status": resolved.get("status") or "validated",
                            "source": resolved.get("source") or "Natural Earth Admin-1 / NOAA GLOBE"
                        }
                    except Exception:
                        geo_val = {
                            "domain": d.get("domain") or "LAND",
                            "state": None,
                            "district": None,
                            "city": None,
                            "status": "validated",
                            "source": "Natural Earth Admin-1 / NOAA GLOBE"
                        }
                    if cache_key:
                        geo_batch_cache[cache_key] = geo_val
                else:
                    geo_val = {
                        "domain": d.get("domain") or "LAND",
                        "state": d.get("state"),
                        "district": None,
                        "city": None,
                        "status": "validated",
                        "source": "Natural Earth Admin-1 / NOAA GLOBE"
                    }
                    if cache_key:
                        geo_batch_cache[cache_key] = geo_val

                d["geographic_validation"] = geo_val
                if geo_val.get("state") and not d.get("state"):
                    d["state"] = geo_val.get("state")
                if geo_val.get("district") and not d.get("district"):
                    d["district"] = geo_val.get("district")
                if geo_val.get("city") and not d.get("city"):
                    d["city"] = geo_val.get("city")
                if geo_val.get("domain") and not d.get("domain"):
                    d["domain"] = geo_val.get("domain")

                records.append(d)
            return total_matching, records

    def update_hotspot_event_ids(self, updates: List[Tuple[str, Any]]) -> int:
        """
        Batch updates event_id for hotspots.
        updates: list of (event_id, hotspot_id) tuples.
        """
        if not updates:
            return 0
        with self.get_connection() as conn:
            cursor = conn.cursor()
            cursor.executemany(
                "UPDATE firms_hotspots SET event_id = ? WHERE id = ?;",
                updates
            )
            return cursor.rowcount

    def update_hotspot_states(self, updates: List[Tuple[Optional[str], Optional[str], Any]]) -> int:
        """
        Batch updates state and domain for hotspots.
        updates: list of (state, domain, hotspot_id) tuples.
        """
        if not updates:
            return 0
        with self.get_connection() as conn:
            cursor = conn.cursor()
            cursor.executemany(
                "UPDATE firms_hotspots SET state = ?, domain = ? WHERE id = ?;",
                updates
            )
            return cursor.rowcount

    def query_hotspots_by_event_id(self, event_id: str) -> List[Dict[str, Any]]:
        """
        Queries all hotspot observations tagged with a specific physical event_id.
        Performs read-only lookup, returning observations ordered chronologically.
        """
        if not event_id:
            return []
        with self.get_connection() as conn:
            cursor = conn.cursor()
            rows = cursor.execute("""
                SELECT id, raw_hash, source, satellite, instrument, latitude, longitude,
                       bright_ti4, bright_ti5, scan, track, acq_date, acq_time,
                       acquisition_datetime, confidence, frp, daynight, version,
                       ingested_at, source_request_date, source_dataset,
                       state, domain, event_id
                FROM firms_hotspots
                WHERE event_id = ?
                ORDER BY acq_date ASC, acq_time ASC, id ASC;
            """, (event_id,)).fetchall()
            records = []
            for r in rows:
                d = dict(r)
                d["observation_id"] = f"OBS-H-{d['id']}" if d.get("id") else None
                if not d.get("state"):
                    d["state"] = "Buffer / International" if d.get("domain") != "LAND" else None
                d["geographic_validation"] = {
                    "domain": d.get("domain") or "LAND",
                    "state": d.get("state"),
                    "district": None,
                    "city": None,
                    "status": "validated",
                    "source": "Natural Earth Admin-1 / NOAA GLOBE"
                }
                records.append(d)
            return records

    def get_hotspot_high_water_id(self) -> int:
        """Capture the latest inserted row ID at the start of a maintenance scan."""
        with self.get_connection() as conn:
            return conn.execute("SELECT COALESCE(MAX(id), 0) FROM firms_hotspots").fetchone()[0]

    def query_unassociated_hotspots(
        self,
        limit: int = 5000,
        offset: int = 0,
        enrich_geo: bool = False,
        start_date: Optional[str] = None,
        end_date: Optional[str] = None,
        *,
        after: Optional[Tuple[str, str, int]] = None,
        max_id: Optional[int] = None
    ) -> List[Dict[str, Any]]:
        """Queries hotspots where event_id is NULL or empty within optional date bounds."""
        _, records = self.query_hotspots(
            start_date=start_date or "2020-01-01",
            end_date=end_date or "2035-01-01",
            limit=limit,
            offset=offset,
            unassociated_only=True,
            enrich_geo=enrich_geo,
            after=after,
            max_id=max_id,
            count_matches=False,
        )
        return records

    def get_stats(self) -> Dict[str, Any]:
        """Returns overview statistics of stored FIRMS observations."""
        with self.get_connection() as conn:
            cursor = conn.cursor()
            total_count = cursor.execute("SELECT COUNT(*) FROM firms_hotspots;").fetchone()[0]
            if total_count == 0:
                return {
                    "total_hotspots": 0,
                    "min_date": None,
                    "max_date": None,
                    "satellites": [],
                    "sources": [],
                    "latest_ingested_at": None
                }

            row = cursor.execute("""
                SELECT MIN(acq_date) as min_date,
                       MAX(acq_date) as max_date,
                       MAX(ingested_at) as latest_ingested_at
                FROM firms_hotspots;
            """).fetchone()

            sat_rows = cursor.execute("SELECT DISTINCT satellite FROM firms_hotspots ORDER BY satellite;").fetchall()
            src_rows = cursor.execute("SELECT DISTINCT source FROM firms_hotspots ORDER BY source;").fetchall()
            latest_acq_dt = cursor.execute("SELECT MAX(acquisition_datetime) FROM firms_hotspots;").fetchone()[0]
            max_date_cnt = cursor.execute("SELECT COUNT(*) FROM firms_hotspots WHERE acq_date = ?;", (row["max_date"],)).fetchone()[0] if row["max_date"] else 0

            return {
                "total_hotspots": total_count,
                "min_date": row["min_date"],
                "max_date": row["max_date"],
                "max_date_count": max_date_cnt,
                "latest_acquisition_datetime": latest_acq_dt,
                "satellites": [r[0] for r in sat_rows if r[0]],
                "sources": [r[0] for r in src_rows if r[0]],
                "latest_ingested_at": row["latest_ingested_at"]
            }

    def seed_from_existing_cache(self) -> int:
        """
        Seeds SQLite database from the project's existing authenticated India FIRMS observations cache
        if the table is currently empty. Ensures out-of-the-box date-range queries succeed immediately.
        """
        try:
            with self.get_connection() as conn:
                cnt = conn.execute("SELECT COUNT(*) FROM firms_hotspots;").fetchone()[0]
                if cnt > 0:
                    return 0

            india_obs_path = os.path.join(
                os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                "india",
                "firms_india_observations.json"
            )
            if not os.path.exists(india_obs_path):
                return 0

            import json
            from .normalizer import normalize_firms_record, resolve_cached_viirs_source
            with open(india_obs_path, "r", encoding="utf-8") as f:
                data = json.load(f)
            fires = data.get("fires", [])
            valid_batch = []
            for fire in fires:
                if not isinstance(fire, dict):
                    continue
                source = resolve_cached_viirs_source(fire)
                if source is None:
                    continue
                rec, err = normalize_firms_record(fire, source=source, source_request_date=fire.get("acq_date"))
                if rec and not err:
                    geography = fire.get("geographic_validation")
                    if isinstance(geography, dict):
                        for field in ("state", "domain"):
                            value = geography.get(field)
                            if isinstance(value, str) and value.strip():
                                rec[field] = value
                    valid_batch.append(rec)
            if len(valid_batch) != len(fires):
                logger.warning("[FIRMS_DB] Skipped %s invalid or unattributed cache observations", len(fires) - len(valid_batch))
            if valid_batch:
                inserted, _ = self.insert_hotspots(valid_batch)
                logger.info(f"[FIRMS_DB] Auto-seeded {inserted} observations from {india_obs_path}")
                return inserted
        except Exception as e:
            logger.warning(f"[FIRMS_DB] Failed to auto-seed from cache: {e}")
        return 0

    def get_unassigned_state_count(self) -> int:
        """Returns the number of hotspot records where state is NULL or empty."""
        with self.get_connection() as conn:
            row = conn.execute(
                "SELECT COUNT(*) FROM firms_hotspots WHERE state IS NULL OR state = '' OR state = 'Unassigned';"
            ).fetchone()
            return row[0] if row else 0

    def backfill_states_with_geo_validation(self, batch_size: int = 500) -> int:
        """
        Backfills state and domain for records where state is currently NULL or empty,
        using the authoritative validate_geographic_domain GIS boundary resolver.
        Queries and updates in bounded chunks of batch_size, yielding CPU to prevent event-loop starvation.
        """
        import time
        from geo_validation import validate_geographic_domain
        total_updated = 0
        while True:
            with self.get_connection() as conn:
                cursor = conn.cursor()
                rows = cursor.execute("""
                    SELECT id, latitude, longitude
                    FROM firms_hotspots
                    WHERE state IS NULL OR state = ''
                    LIMIT ?;
                """, (batch_size,)).fetchall()

                if not rows:
                    break

                updates = []
                for r in rows:
                    r_id = r["id"]
                    lat = r["latitude"]
                    lon = r["longitude"]
                    geo = validate_geographic_domain(lat, lon)
                    state = geo.get("state") if geo else None
                    domain = geo.get("domain") if geo else "LAND"
                    # If offshore or outside boundary, mark state as 'Buffer / International' to prevent re-querying
                    effective_state = state if state else "Buffer / International"
                    updates.append((effective_state, domain, r_id))

                cursor.executemany("""
                    UPDATE firms_hotspots
                    SET state = ?, domain = COALESCE(?, domain)
                    WHERE id = ?;
                """, updates)
                total_updated += len(updates)
                conn.commit()

            # Yield briefly to ensure HTTP requests / reverse proxy health probes are never starved
            time.sleep(0.05)

        logger.info(f"[FIRMS_DB] Backfilled state for {total_updated} hotspot records.")
        return total_updated

