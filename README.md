# AGNIVISION-GIS: Satellite Thermal Intelligence & Verification Platform

AGNIVISION-GIS is a transparent, multi-source geospatial intelligence platform that ingests NASA FIRMS VIIRS satellite thermal detections, clusters discrete observations into persistent spatiotemporal thermal events, retrieves live atmospheric weather and wind telemetry from Open-Meteo, executes a 25-feature Random Forest thermal event classifier, synthesizes multi-source spatial and historical evidence into an explainable 6-class Event Assessment, and provides an operator-in-the-loop Human Verification station with automated AI snapshot preservation.

---

## 1. Quick Start

### Standard local backend (FastAPI / Python 3.14, port 8001)

Run these commands from the repository root. For a disposable Windows backend
on port 8002, follow the [isolated Windows workflow](supabase/development.md#isolated-windows-startup-and-health-check).

```bash
# 1. Navigate to backend
cd backend

# 2. Configure environment
# Create a local backend/.env and configure your NASA FIRMS MAP_KEY.

# 3. Install dependencies
pip install -r requirements.txt

# 4. Run one FastAPI worker on the local loopback address
python -m uvicorn main:app --host 127.0.0.1 --port 8001 --workers 1
```

### Frontend (React 19 / Vite 8)

In a separate terminal, start from the repository root. Set `VITE_API_BASE`
to `http://127.0.0.1:8001` for the standard backend or
`http://127.0.0.1:8002` for the isolated Windows backend. The frontend itself
uses `http://127.0.0.1:5173` in either workflow.

```bash
# 1. Navigate to frontend
cd frontend

# 2. Install dependencies (if not already installed)
npm install

# 3. Start Vite against the standard local backend
VITE_API_BASE=http://127.0.0.1:8001 npm run dev -- --host 127.0.0.1 --strictPort

# 4. Production build
npm run build
```

In PowerShell, start Vite from `frontend/` with these commands.

```powershell
$env:VITE_API_BASE = 'http://127.0.0.1:8001'
npm run dev -- --host 127.0.0.1 --strictPort
```

For the isolated workflow, set `VITE_API_BASE` to `http://127.0.0.1:8002`.
Restart Vite if you switch backends.

### Backend test discovery

From the repository root, run `python -m pytest` to discover the current backend
suite, or add `--collect-only` to list it without running tests. Pytest excludes
archived experiments under `backend/data` and scripts under `scratch`.
With the standard library runner, use
`python -m unittest discover -s backend -p "test_*.py"`.

---

## 2. Core Architecture & Pipeline

```
NASA FIRMS VIIRS NOAA-20 NRT Satellite Observations
                 ↓
Spatiotemporal Event Engine (3.0 km × 36h Clustering)
                 ↓
Geographic Validation (36 States & Inland Water Masks)
                 ↓
Open-Meteo Live Atmospheric Weather & Wind Telemetry
                 ↓
25-Feature Random Forest Classifier (AGRICULTURAL_BURNING / INDUSTRIAL_HEAT / WILDLAND_FIRE)
                 ↓
Historical Archival Baseline (India-Wide 0.1° Spatial Grid)
                 ↓
Contextual Infrastructure Proximity (OSM Overpass Indices)
                 ↓
Multi-Source Evidence Fusion Layer (6 Operational Categories)
                 ↓
Operator-in-the-Loop Human Verification & Ground-Truth Registry
                 ↓
Interactive Command-Center Workspace (Dark Tactical & Global Light Themes)
```

---

## 3. Scientific Invariants & Terminology

- **FIRMS Observation:** A single satellite sensor pixel detection (375m VIIRS resolution, Brightness Temperature $T_4$, Fire Radiative Power in MW, acquisition date/time UTC).
- **Persistent Thermal Event:** A coherent spatiotemporal cluster of proximate satellite detections across revisit passes (e.g. `EVT-000029` with 133 detections across 5 calendar days).
- **Active ML Model:** Pre-trained 400-estimator Random Forest model packaged in `backend/data/new_dataset/AGNIVISION_final_model.zip`, inferring 3 core thermal source classes:
  - `AGRICULTURAL_BURNING`
  - `INDUSTRIAL_HEAT`
  - `WILDLAND_FIRE`
- **The 25 ML Features (In Strict Order):**
  1. `brightness` (VIIRS Band I-4 brightness temp in Kelvin)
  2. `bright_t31` (VIIRS Band I-5/M-15 brightness temp in Kelvin)
  3. `frp` (Fire Radiative Power in MW)
  4. `detections_same_cell` (0.1° grid cell detection recurrence)
  5. `active_days_same_cell` (Distinct active calendar days in cell)
  6. `mean_frp_same_cell` (Mean FRP across detections in cell)
  7. `max_frp_same_cell` (Peak FRP across detections in cell)
  8. `frp_vs_local_mean` (Difference between FRP and local cell mean)
  9. `temperature_c` (2m ambient surface temperature in °C via Open-Meteo)
  10. `u10` (10m eastward wind vector component in m/s via Open-Meteo)
  11. `v10` (10m northward wind vector component in m/s via Open-Meteo)
  12. `wind_speed_mps` (10m wind speed magnitude in m/s via Open-Meteo)
  13. `precipitation_mm` (Surface precipitation in mm via Open-Meteo)
  14. `brightness_t31_delta` (Split-window temperature difference $T_4 - T_{31}$ in Kelvin)
  15. `log_frp` (Natural log transform $\ln(1 + \text{frp})$)
  16. `detections_per_active_day` (Persistence recurrence density ratio)
  17. `frp_max_minus_mean` (Spread of local radiative intensity)
  18. `acq_hour` (Observation acquisition hour UTC, 0–23)
  19. `month` (Observation acquisition calendar month, 1–12)
  20. `hour_sin` (Diurnal cycle harmonic sine component)
  21. `hour_cos` (Diurnal cycle harmonic cosine component)
  22. `month_sin` (Seasonal cycle harmonic sine component)
  23. `month_cos` (Seasonal cycle harmonic cosine component)
  24. `is_day` (Binary solar illumination flag: 1 = Day, 0 = Night)
  25. `sensor_source_encoded` (Platform encoding: 0 = NOAA-20, 1 = S-NPP, 2 = Other)
- **Multi-Source Event Assessment:** Multi-criteria evidence fusion combining the 3-class ML prediction with persistence duration, observation count, FRP magnitude, historical baseline anomaly, OSM infrastructure context, and geographic boundaries to produce 6 operational categories:
  1. `FOREST_FIRE`
  2. `AGRICULTURAL_FIRE`
  3. `GAS_FLARE`
  4. `INDUSTRIAL_FIRE`
  5. `OTHER_THERMAL_EVENT`
  6. `UNKNOWN`
- **Human Verification:** Independent analyst ground-truth review station (`verified_events.json`). Human verification records do NOT alter raw FIRMS observations or automated classification rules.
- **AI Snapshot Preservation:** Every analyst verification automatically captures the complete AI state (ML prediction, 3-class probabilities, 25 feature inputs, operational assessment, and multi-source evidence signals) for future model evaluation without data fabrication.

---

### Verification API data access

| Method and path | Access | Response |
| --- | --- | --- |
| `GET /verified-events` | Public | `ok`, `count`, and `events`. Each summary contains `event_id`, `verified`, `label`, `verified_at`, `updated_at`, and an `event` object with `latitude`, `longitude`, `acq_date`, and `acq_time`. Missing summary values are `null`. |
| `GET /events/{event_id}/verification` | Public | `event_id`, `status` (`VERIFIED` or `UNVERIFIED`), `verified`, `label`, `verified_at`, and `updated_at`. |
| `GET /events/{event_id}/verification/details` | `verification:read` | For auditing one analyst decision without fetching the complete dataset. Returns the public status fields plus `notes`, `system_classification_at_review`, `ai_snapshot`, `ai_snapshot_available`, `feature_vector_available`, and the full saved `record`. For an unverified event, `notes` is empty, the availability flags are false, and the remaining detail fields are `null`. Both per-event routes support `mode` and return 404 for an unknown event. |
| `GET /verified-events/dataset` | `verification:read` | All full `records` and the existing dataset counts and label distribution. |
| `POST /verify-event` | `verification:write` | Existing save confirmation with a public projection in `record`. Callers who also hold `verification:read` receive the full saved `record`. |

Analyst notes, saved AI snapshots, feature vectors, and dataset completeness counts require
`verification:read`. Verification responses that can contain full records use
`Cache-Control: private, no-store`.

### Supabase access token permissions

The [permission hook migration](supabase/migrations/20261209000000_agni_permissions_hook.sql)
installs `public.agni_custom_access_token_hook(event jsonb)`. Supabase Auth calls
it before issuing an access token. The hook copies allowlisted permissions from
`claims.app_metadata.agni_permissions` into the top-level `claims.agni_permissions`
array. It drops unknown strings and duplicates. Missing metadata, non-array
values, and arrays containing non-string values produce `[]`. The hook ignores
`user_metadata` and preserves the rest of the claims. Registration has no default
permissions. [Supabase Custom Access Token Hook](https://supabase.com/docs/guides/auth/auth-hooks/custom-access-token-hook)

| Assignment | Available permissions |
| --- | --- |
| Analyst | `verification:read`, `verification:write` |
| Operator | `firms:sync`, `maintenance:read`, `maintenance:backfill` |

Assign individual permissions explicitly. An account can hold permissions from
both rows. FastAPI independently verifies the ES256 signature using the configured
issuer's JWKS and reads the top-level claim for route authorization. React reads
the claim for UI presentation. Manual FIRMS sync and maintenance backfill still
require `aal2` in addition to the relevant permission.

#### Enable the hook in development

1. Confirm the development project reference and apply the migration to that
   project's database using your migration workflow. The function runs with
   invoker privileges and performs no table access. It grants `supabase_auth_admin`
   schema usage and function execution, and revokes function execution from
   `PUBLIC`, `anon`, `authenticated`, and `service_role`.
2. In the development project's Supabase Dashboard, go to **Authentication →
   Hooks**, choose **Custom Access Token**, select **Postgres**, select
   `public.agni_custom_access_token_hook`, and enable the hook. For a disposable
   local Supabase CLI stack, use the following setting in its `supabase/config.toml`.
   [Supabase Auth Hooks](https://supabase.com/docs/guides/auth/auth-hooks)

   ```toml
   [auth.hook.custom_access_token]
   enabled = true
   uri = "pg-functions://postgres/public/agni_custom_access_token_hook"
   ```

3. For the hosted development project, use an ES256 signing key and set
   FastAPI's `AGNI_SUPABASE_ISSUER` to its HTTPS project origin followed by
   `/auth/v1`. Set `VITE_SUPABASE_URL` and the public publishable or legacy anon
   key from that same project as described in the [frontend README](frontend/README.md).
   Keep the development and production projects, issuers, client keys, signing
   keys, and administrator credentials separate. Enable the hook independently in
   production after development acceptance.
4. With synthetic development accounts, verify that a new account has `[]` and
   that a new sign-in or refresh after assignment carries the expected top-level
   permissions. Check the protected routes for that account, including their MFA
   requirements.

#### Assign and revoke permissions

An authorized administrator should verify the target project and user UUID before
calling Supabase's Admin API from trusted server-side tooling. Configure the
admin client with the project's secret key or legacy service-role key from a
server-side secret store. Keep both key types out of React and every `VITE_*`
variable. Use only `app_metadata` for permission assignment and keep permission
management separate from users' MFA enrollment and challenges.
[Supabase user management](https://supabase.com/docs/guides/auth/managing-user-data)

This example sets the user's complete Agnivision permission list to the two
analyst permissions. Check the Admin API result before treating the change as
applied. [Supabase Admin API](https://supabase.com/docs/reference/javascript/auth-admin-updateuserbyid)

```js
const { error } = await admin.auth.admin.updateUserById(userId, {
  app_metadata: { agni_permissions: ["verification:read", "verification:write"] },
});
if (error) throw error;
```

To revoke access, repeat the update with the remaining permissions or `[]` to
revoke all Agnivision permissions. The next sign-in or refresh uses the updated
list. Already-issued access tokens can still authorize requests until their
`exp`, even if the affected refresh sessions are revoked. Use a short access
token lifetime appropriate for the environment and verify revocation with a
fresh token. [Supabase sessions](https://supabase.com/docs/guides/auth/sessions)

#### Roll back and validate

Disable the hook in **Authentication → Hooks** before removing the function in a
later migration. For a local CLI stack, turn off the hook in `supabase/config.toml`.
Newly issued tokens without the custom claim have no protected permissions in
Agnivision. Previously issued tokens with the claim keep those permissions until
they expire. Verify that a fresh token can sign in and receives a denial on
protected routes. [Supabase Auth Hooks](https://supabase.com/docs/guides/auth/auth-hooks)

The [SQL checks](supabase/validation/agni_permissions_hook.sql) exercise synthetic
events and role privileges through PostgreSQL. With the migration and Supabase
roles installed in a disposable local database, run the following command. Use
the local stack's port if it differs from `54322`.

```sh
psql -X -h 127.0.0.1 -p 54322 -U postgres -d postgres -v ON_ERROR_STOP=1 -f supabase/validation/agni_permissions_hook.sql
```

The checks run in a transaction that rolls back and exercise the hook's claim
output before signing. Hosted token issuance requires the separate development
checks above.

## 4. Key Demonstration Events

- **`EVT-000029` (Persistent Industrial Gas Flare):**
  - Location: Bokaro / Dhanbad, Jharkhand (23.76127°N, 86.39550°E)
  - Observations: 133 discrete detections across 5 calendar days (118.5h duration, peak FRP 6.88 MW)
  - ML Prediction (3-Class): `WILDLAND_FIRE` (51.34%), `AGRICULTURAL_BURNING` (33.61%), `INDUSTRIAL_HEAT` (15.05%)
  - Operational Assessment (6-Class): `GAS_FLARE` (HIGH confidence; 5-day stationary persistence in industrial corridor isolates flaring from uncontrolled fire)
  - Human Ground Truth: `INDUSTRIAL_HEAT`
- **`EVT-000002` (Episodic Agricultural Residue Burning):**
  - Location: Bhojpur / Arrah agricultural belt, West Bengal / Bihar border (22.37662°N, 87.28043°E)
  - Observations: 1 detection, 4.58 MW FRP on terrestrial agricultural land
  - ML Prediction (3-Class): `AGRICULTURAL_BURNING` (53.01%), `WILDLAND_FIRE` (43.19%), `INDUSTRIAL_HEAT` (3.80%)
  - Operational Assessment (6-Class): `AGRICULTURAL_FIRE` (MODERATE confidence; crop residue clearing)
  - Human Ground Truth: `ACTIVE_FIRE`
- **`EVT-000230` (Wildland / Forest Canopy Fire):**
  - Location: Dense forest zone, Jharkhand (16.82669°N, 79.29771°E)
  - Observations: 1 detection, 6.58 MW FRP, brightness 326.6 K
  - ML Prediction (3-Class): `WILDLAND_FIRE` (65.36%), `AGRICULTURAL_BURNING` (31.95%), `INDUSTRIAL_HEAT` (2.69%)
  - Operational Assessment (6-Class): `FOREST_FIRE` (MODERATE confidence; remote forest canopy)
  - Human Ground Truth: `WILDLAND_FIRE`
- **`EVT-000059` (Acute Industrial Fire):**
  - Location: Hazira Industrial Belt, Gujarat (21.1054°N, 72.6412°E)
  - Observations: 69 detections, 4 active days, peak FRP 22.73 MW ($>15.0$ MW threshold)
  - Operational Assessment (6-Class): `INDUSTRIAL_FIRE` (HIGH confidence; high-energy anomaly in refinery zone)
- **`EVT-000010` (Marginal / Other Thermal Event):**
  - Observations: 1 detection, low FRP 1.20 MW ($<2.0$ MW), brightness 303.6 K
  - Operational Assessment (6-Class): `OTHER_THERMAL_EVENT` (MODERATE confidence; sub-threshold benign thermal signature)

---

## 5. Important API Endpoints

| Endpoint | Method | Description |
| :--- | :--- | :--- |
| `/fires` | GET | Active FIRMS satellite thermal observations with risk scores |
| `/events` | GET | Spatiotemporally clustered persistent thermal events (Eastern India or all-India) |
| `/events/{id}` | GET | Full event metadata enriched with ML prediction & Event Assessment |
| `/events/{id}/history` | GET | Chronological pass-by-pass observation history |
| `/events/{id}/assessment` | GET | Multi-source explainable 6-class Event Assessment |
| `/ml/predict` | GET | Random Forest 25-feature ML inference for an event |
| `/ml/metadata` | GET | Active model specification, 400 estimators, and 25-feature schema |
| `/historical-baseline/summary` | GET | 30-day statistical baseline parameters |
| `/verify-event` | POST | Operator verification capturing complete live AI snapshot |
| `/verified-events` | GET | List of human-verified events with audit metadata and AI snapshots |
| `/assets` | GET | OpenStreetMap Overpass nearby infrastructure counts within radius |

---

### Backend deployment and persistent storage

Mount one Railway volume at `/app/persistent_data` before enabling writes. Set
these Railway runtime variables for each backend environment.

| Variable | Value |
| --- | --- |
| `AGNI_DB_PATH` | `/app/persistent_data/agnivision.db` |
| `AGNI_PERSISTENT_DATA_DIR` | `/app/persistent_data` |
| `AGNI_VERIFIED_EVENTS_PATH` | `/app/persistent_data/verified_events.json` |
| `WEB_CONCURRENCY` | `1` |

The first path selects SQLite. The directory sets the default location of the
FIRMS event and observation JSON files. Existing `AGNI_EVENTS_PATH` and
`AGNI_OBSERVATIONS_PATH` overrides take precedence, so either leave them unset
or point them into the mounted volume as well. Verification has its own
independent file path. Railway must provide `RAILWAY_VOLUME_MOUNT_PATH` for the
attached volume, and the backend checks that the verification path resolves
inside it. Mount the data volume at the data directory to keep the application
files under `/app/backend` visible.

Use exactly **one replica and one backend worker**, with no overlap between old
and new writers during deployment or rollback. Use the Dockerfile start command
or an equivalent Uvicorn command with `--workers 1`. The application rejects an
explicit `WEB_CONCURRENCY` value other than `1` before opening SQLite. Its JSON
lock is process-local. An independently launched worker or replica is outside
that lock, and the app cannot count other replicas or override a custom launch
command. The checked-in Compose service uses the same one-worker image and has
no volume by default. For durable Compose use, provision a volume and set the
same paths explicitly in your runtime configuration before starting it.

For local runs, an unset or empty `AGNI_VERIFIED_EVENTS_PATH` keeps the existing
`backend/verified_events.json` location. A nonempty override must be an absolute
path with an existing parent directory. Startup selects the file after loading
the environment. Local first runs may start with no file and create it on the
first save. Railway requires an explicitly provisioned, valid JSON file on its
mounted volume. Missing, malformed, or unreadable data disables verification
reads and authorized writes with `503 verification_store_unavailable`. Public
browsing routes outside verification remain available. Startup leaves existing
bytes untouched, and saves still validate the target before atomic replacement.

The root `.dockerignore` excludes `backend/verified_events.json` from the Docker
build context. This exclusion does not remove the private file from Git or its
history. The synthetic Docker context check is in
`scripts/test-docker-context.ps1` and requires an approved local Docker engine.

### Backup, migration, and recovery

1. Create or attach the Railway volume and configure the paths above. Schedule
   a maintenance window, keep writes closed, and drain the single backend
   process and scheduled sync before working with the files. Record the source
   and target paths and application revision.
2. Preserve and back up existing verification JSON and the active FIRMS event
   and observation datasets. Validate the copies privately and record checksums.
   Keep verification backups out of Git, build contexts, and public storage.
   Preserve any damaged original separately. For SQLite, use the Online Backup
   API or the `sqlite3` shell's `.backup` command to a fresh file and check it with
   `PRAGMA integrity_check;`. Copying a live WAL-mode main file alone can omit
   committed records.
3. For an existing installation, restore the verified historical dataset to
   `AGNI_VERIFIED_EVENTS_PATH` while the backend is stopped. Preserve existing
   destination data before replacing it. If restoring SQLite too, keep old WAL
   and SHM sidecars separate from the restored snapshot and use the captured
   FIRMS datasets from the same maintenance window.
4. For a brand-new installation, explicitly create the verification file at
   that path with valid JSON containing `[]`. A missing file on an existing
   installation is a recovery incident.
5. Confirm the provisioned file is readable by the backend user and passes
   verification JSON validation. If restoring, confirm it matches the verified
   backup before proceeding.
6. Restart the single backend process to load the provisioned file.
7. Confirm a verification read succeeds without recording private response
   contents. A green `/health` probe alone does not verify storage availability.
8. Confirm the expected historical record IDs, revisions, and notes are intact
   through an authorized read before reopening writes.

`/health` remains a process-liveness probe. It can be green when verification
storage is unavailable. Until there is a separate readiness signal, include a
status-only verification probe in deployment validation and discard the response
body. Consider a dedicated probe if automation needs to monitor this separately.
Its contract should expose a generic status and 200/503 only. Keep record data,
counts, paths, and exception details out of the response, and keep verification
readiness separate from public dashboard liveness.

## 6. System Limitations & Boundaries

- **No Live Cadastral Parcels:** Parcel-level agricultural field ownership boundaries are not integrated; agricultural events require operator confirmation.
- **Thermal Radiance vs Optical Photography:** Satellite VIIRS 375m pixels detect integrated mid-infrared radiance flux rather than optical fire photography.
- **Taxonomic Independence:** Human verification ground truth and automated ML classes operate on separate schemas and are never forced or auto-converted.
- **Infrastructure Proximity:** Proximity to mapped OSM industrial POIs provides spatial context; it does not constitute physical proof of smoke emission.
