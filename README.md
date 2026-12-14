# AGNIVISION-GIS: Satellite Thermal Intelligence & Verification Platform

AGNIVISION-GIS is a transparent, multi-source geospatial intelligence platform that ingests NASA FIRMS VIIRS satellite thermal detections, clusters discrete observations into persistent spatiotemporal thermal events, retrieves live atmospheric weather and wind telemetry from Open-Meteo, supports versioned Random Forest thermal-source classifiers with authorized local artifacts, synthesizes multi-source spatial and historical evidence into an explainable 6-class Event Assessment, and provides an operator-in-the-loop Human Verification station with automated AI snapshot preservation.

---

## Local setup

### Requirements

- **Python 3.12** is the reference runtime. The backend and tests were checked with Python 3.12.10. Install the [runtime requirements](backend/requirements.txt) using the [reference constraints](backend/constraints-local.txt) in a virtual environment.
- **Node.js 22.12 or newer** with npm is required. Node 24.19.0 was checked against the package lock. Use `npm ci` to install the locked versions.
- **SQLite** is included with Python. The local public workspace starts without a FIRMS key, Supabase account, seed dataset, or model files. Some views use optional online services for basemap tiles, weather and evidence.

### Start the backend

From the repository root on macOS or Linux:

```bash
python3.12 -m venv .venv
.venv/bin/python -m pip install -r backend/requirements.txt -c backend/constraints-local.txt
mkdir -p "$HOME/agnivision-local"
export AGNI_PERSISTENT_DATA_DIR="$HOME/agnivision-local"
export AGNI_DB_PATH="$AGNI_PERSISTENT_DATA_DIR/agnivision.db"
export AGNI_VERIFIED_EVENTS_PATH="$AGNI_PERSISTENT_DATA_DIR/verified_events.json"
export FIRMS_AUTO_SYNC_ENABLED=false
export WEB_CONCURRENCY=1
.venv/bin/python -m uvicorn backend.main:app --host 127.0.0.1 --port 8001 --workers 1
```

From the repository root in PowerShell:

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend/requirements.txt -c backend/constraints-local.txt
$data = Join-Path $HOME 'agnivision-local'
New-Item -ItemType Directory -Force -Path $data | Out-Null
$env:AGNI_PERSISTENT_DATA_DIR = $data
$env:AGNI_DB_PATH = Join-Path $data 'agnivision.db'
$env:AGNI_VERIFIED_EVENTS_PATH = Join-Path $data 'verified_events.json'
$env:FIRMS_AUTO_SYNC_ENABLED = 'false'
$env:WEB_CONCURRENCY = '1'
.\.venv\Scripts\python.exe -m uvicorn backend.main:app --host 127.0.0.1 --port 8001 --workers 1
```

Open `http://127.0.0.1:8001/health` to check process liveness. FastAPI creates and indexes the SQLite database on first launch and seeds it if it finds an applicable FIRMS observation cache. An empty database is valid. Use a new data directory for a first run. Verification records are independent of SQLite. A new local installation can leave the verification file absent until the first authorized save, or initialize it with an empty JSON array (`[]`) if it does not already exist.

For an isolated Windows run, [stage a disposable backend on port 8002](supabase/development.md#isolated-windows-startup-and-health-check). Use one worker per data directory because the verification lock is process-local.

### Start the frontend

In a second terminal, from the repository root:

```bash
cd frontend
npm ci
cp .env.example .env.local    # PowerShell: Copy-Item .env.example .env.local
npm run dev -- --host 127.0.0.1 --strictPort
```

Create `.env.local` only on a fresh checkout. Open `http://127.0.0.1:5173`. The example uses `VITE_API_BASE=http://127.0.0.1:8001`. Use `http://127.0.0.1:8002` for the isolated backend and restart Vite. Run `npm run build` in `frontend/` to produce a local static build. Vite embeds `VITE_*` settings at build time.

### Environment variables

Set the backend values in the shell as above. Variables read during FastAPI startup can also be set in an ignored `backend/.env` created from [the backend example](backend/.env.example).

| Variable | Local behavior |
| --- | --- |
| `AGNI_PERSISTENT_DATA_DIR` | Directory for the FIRMS event and observation caches. Choose a path outside the checkout. |
| `AGNI_DB_PATH` | Absolute path for SQLite. Its database and sidecars belong outside the checkout. |
| `AGNI_VERIFIED_EVENTS_PATH` | Absolute path for the private verification JSON. Its parent must exist. |
| `AGNI_EVENTS_PATH`, `AGNI_OBSERVATIONS_PATH` | Optional absolute JSON overrides. They take precedence over the persistent directory. |
| `FIRMS_MAP_KEY` or `NASA_FIRMS_MAP_KEY` | Optional backend-only key. Setting a key can trigger archive retrieval on startup even when scheduled FIRMS sync is disabled. |
| `FIRMS_AUTO_SYNC_ENABLED` | Set to `false` for local review without scheduled ingestion. |
| `WEB_CONCURRENCY` | Set to `1` and use `--workers 1`. |
| `AGNIVISION_DEFAULT_MODEL_VERSION` | Optional default for requests without a version. Set it before starting Python because the model loads at import. The default is `v3_28feature_6class`. |
| `AGNI_SUPABASE_ISSUER` | Optional HTTPS issuer ending in `/auth/v1` from the same project as the frontend. Leave blank for public browsing. |
| `VITE_API_BASE` | The local FastAPI origin used by the browser. |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` | Optional matching Supabase URL and public key. A legacy public `VITE_SUPABASE_ANON_KEY` is supported. Keep private keys outside Vite settings. |

### Authorized local data and models

Keep master copies in private storage. After the owner grants permission for local use, verify each artifact against a trusted manifest and put it at the ignored path below before starting Python. Joblib and pickle artifacts can execute code during deserialization. Use only trusted, compatible files.

| Local asset | Path relative to the repository |
| --- | --- |
| V2 four-class model | `backend/data/models/Candidate_B_28Features_BalancedSubsample.joblib` |
| Flat V3 six-class model | `backend/data/models/Candidate_V3_6Classes_28Features.joblib` |
| Context registry for V2 and V3 event and observation prediction | `backend/data/ml_context_registry.joblib` |
| Optional V1 legacy model | `backend/data/new_dataset/AGNIVISION_final_model.zip` |

Test approved estimators with their matching registry and documented dependency versions. A conforming raw vector only tests the estimator, since it bypasses registry-based feature extraction. An explicit V2 or V3 request uses that exact estimator. With missing or incompatible files, the API returns HTTP 200 with `status: unavailable` and no prediction. Requests without a version can use a legacy fallback and report which model served the result. `/ml/metadata?version=v2` and `?version=v3` distinguish an estimator load from the availability of observation dependencies. `/health` reports process liveness.

FIRMS snapshots, historical caches, local GIS layers and branding are subject to release approval. Without observations, catalogs can be empty. An unconfirmed historical archive is reported as unavailable. The Dashboard and Geo Map work without the optional `frontend/src/assets/indiaOverview.json` boundary layer. If tiles are unavailable too, maps can still display available observation markers.

### Run the local checks

In the project virtual environment, install pytest with `python -m pip install -c backend/constraints-local.txt pytest`. From the repository root, with no local model artifacts or credentials present, run:

```text
python -m pytest -q backend/test_exact_model_version.py backend/test_historical_baseline.py backend/test_historical_baseline_mode.py
```

Other backend regression groups can require seed data or approved real model artifacts. From `frontend/`, run the complete JavaScript suite with `node --test --test-isolation=none "test/*.test.js"` and build with `npm run build`.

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
Versioned Random Forest Classification (when an authorized model is available)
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
- **Legacy V1 model:** Optional 400-estimator Random Forest loaded from `backend/data/new_dataset/AGNIVISION_final_model.zip`, inferring 3 core thermal source classes:
  - `AGRICULTURAL_BURNING`
  - `INDUSTRIAL_HEAT`
  - `WILDLAND_FIRE`
- **V1 feature order:** V2 and flat V3 append three context distances to these 25 inputs.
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
- **Multi-Source Event Assessment:** Multi-criteria evidence fusion combining available ML evidence with persistence duration, observation count, FRP magnitude, historical baseline anomaly, OSM infrastructure context, and geographic boundaries to produce 6 operational categories:
  1. `FOREST_FIRE`
  2. `AGRICULTURAL_FIRE`
  3. `GAS_FLARE`
  4. `INDUSTRIAL_FIRE`
  5. `OTHER_THERMAL_EVENT`
  6. `UNKNOWN`
- **Human Verification:** Independent analyst ground-truth review station (`verified_events.json`). Human verification records do NOT alter raw FIRMS observations or automated classification rules.
- **AI Snapshot Preservation:** Verification records preserve the available prediction, probabilities, feature inputs, assessment, and evidence signals. Coverage depends on the information available at review time.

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

Verification decisions and revisions are keyed by `dataset` and `event_id`. Send
`mode=india` or `mode=eastern_india` on the public list and per-event reads, and
the matching `mode` in the write body. An omitted mode uses All-India. The
protected dataset endpoint accepts the same filter. Without a filter it retains
the full inventory, including legacy records whose dataset has yet to be confirmed.

Legacy records without a recognized `dataset` stay intact in the protected
inventory. They can be assigned only through an owner-reviewed migration. Before
changing stored records, back up the verification store with the writer stopped,
confirm each record's dataset from authoritative event and acquisition history,
and resolve any duplicate dataset/event pair. Keep unresolved records as-is and
preserve notes, snapshots, and existing revision identifiers. Verify the scoped
reads against a disposable copy before replacing any runtime file.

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
| `/fires` | GET | FIRMS satellite thermal observations with risk scores when available |
| `/events` | GET | Spatiotemporally clustered persistent thermal events (Eastern India or all-India) |
| `/events/{id}` | GET | Full event metadata enriched with ML prediction & Event Assessment |
| `/events/{id}/history` | GET | Chronological pass-by-pass observation history |
| `/events/{id}/assessment` | GET | Multi-source explainable 6-class Event Assessment |
| `/ml/predict` | GET | Versioned classification for an event or observation |
| `/ml/metadata` | GET | Estimator metadata and observation-dependency status |
| `/historical-baseline/summary` | GET | Historical statistics or a reason the archive is unavailable |
| `/verify-event` | POST | Protected analyst decision with the available assessment and prediction evidence |
| `/verified-events` | GET | Public verification summaries. Full records require the protected dataset route. |
| `/assets` | GET | OpenStreetMap Overpass nearby infrastructure counts within radius |

---

### Local storage maintenance

Keep SQLite, FIRMS caches, and verification records outside the repository. Stop the single backend writer before replacing or migrating JSON. Use SQLite's backup API or the shell's `.backup` command for a consistent database copy, then verify it with `PRAGMA integrity_check;`. Copying only the main file of a live WAL-mode database can omit recent writes. Back up and validate verification JSON privately before restoring it to another workspace. Investigate missing or malformed records on an existing installation before resuming writes.

## 6. System Limitations & Boundaries

- **No Live Cadastral Parcels:** Parcel-level agricultural field ownership boundaries are not integrated; agricultural events require operator confirmation.
- **Thermal Radiance vs Optical Photography:** Satellite VIIRS 375m pixels detect integrated mid-infrared radiance flux rather than optical fire photography.
- **Taxonomic Independence:** Human verification ground truth and automated ML classes operate on separate schemas and are never forced or auto-converted.
- **Infrastructure Proximity:** Proximity to mapped OSM industrial POIs provides spatial context; it does not constitute physical proof of smoke emission.

## GitHub publication checklist

- [ ] Select a source license and confirm the owner can publish the selected source and documentation.
- [ ] Use an explicit reviewed file list from the history-free candidate. Keep the original Git history out of publication. Ignore rules protect normally untracked files and do not sanitize existing history or raw directory copies.
- [ ] Review the export for private verification records, SQLite files and sidecars, backups, real environment files, credentials, caches and build output. The two `.env.example` templates may be included.
- [ ] Keep held weights, archives, sidecars, registries, demo datasets, GIS and branding assets out. Include an asset only when the owner has evidence of permission for the exact released material, with the required terms and attribution. Confirm destination LFS storage and payload delivery if an approved large file will be published.
- [ ] Install from the Python constraints and npm lock in a clean workspace. Verify SQLite initialization, process liveness, unavailable inference and historical states, the focused backend suite, the frontend suite and the production build.
- [ ] Record optional real-model checks separately. Use approved files and a matching context registry. Complete any required desktop and mobile checks using an approved local preview.
