# 🔥 AGNIVISION-GIS

### Satellite-Based Thermal Event Monitoring and Assessment Platform

AGNIVISION-GIS is a geospatial platform developed by our team as part of the **Smart India Hackathon (SIH)**. It uses satellite-based thermal observations and supporting geographic information to help monitor, analyse, and assess potential fire and other thermal events.

---

## ✨ Key Features

- **Satellite Monitoring:** Retrieves thermal observations from NASA FIRMS VIIRS.
- **Event Detection:** Groups nearby observations across time into persistent thermal events.
- **Interactive Map:** Displays detections and events with geographic context.
- **Event Assessment:** Combines available satellite, weather, historical, and infrastructure evidence to classify events into six categories.
- **ML-Based Prediction:** Supports versioned Random Forest models when the required model files are available.
- **Human Verification:** Allows analysts to review events and record verification decisions.
- **Temporal Analysis:** Helps explore event activity and historical patterns.

## 🛠️ Tech Stack

| Area | Technologies |
|---|---|
| Frontend | React, Vite, JavaScript, CSS |
| Backend | Python, FastAPI |
| Database | SQLite |
| Machine Learning | Scikit-learn, Random Forest |
| Data Sources | NASA FIRMS, Open-Meteo, OpenStreetMap |
| Authentication | Supabase (optional configuration) |

## 🤖 Machine Learning Models

AGNIVISION supports multiple versions of Random Forest-based thermal event classifiers.

| Model | Features | Classes |
|---|---:|---:|
| V1 – Legacy production model | 25 | Not specified |
| V2 – Candidate B | 28 | 4 |
| V3 – Six-class model | 28 | 6 |

V2 and V3 use 400-estimator Random Forest classifiers. Their features combine satellite brightness and FRP, temporal activity, weather conditions, and geographic context.

**V3 event classes:**
- FOREST_FIRE
- AGRICULTURAL_FIRE
- GAS_FLARE
- INDUSTRIAL_FIRE
- OTHER_THERMAL_EVENT
- UNKNOWN

Model-based predictions require compatible model artifacts and the corresponding feature context registry.

## 📊 Data Sources

| Data Source | Purpose |
|---|---|
| [NASA FIRMS](https://firms.modaps.eosdis.nasa.gov/) | VIIRS satellite thermal observations |
| [Open-Meteo](https://open-meteo.com/) | Temperature, wind and precipitation data |
| [OpenStreetMap](https://www.openstreetmap.org/) / Overpass | Nearby industrial and infrastructure information |
| [World Bank Global Gas Flaring Tracker](https://www.worldbank.org/en/programs/gasflaringreduction/global-flaring-data) | Gas-flaring location context |
| [Global Energy Monitor](https://globalenergymonitor.org/projects/global-oil-gas-plant-tracker/) | Oil and gas facility context |
| [Natural Earth](https://www.naturalearthdata.com/) | State boundaries and regional lake geography |

These sources support satellite monitoring, geographic validation, historical analysis and ML feature generation.

## 🔄 How It Works

1. Satellite thermal observations are collected from NASA FIRMS.
2. Related observations are grouped into thermal events.
3. Weather, historical, and geographic context is added where available.
4. The platform generates an event assessment and ML prediction when a model is configured.
5. Users review events on the dashboard and can record human verification.

## 🚀 Run Locally

**Requirements:** Python 3.12, Node.js 22.12 or later, and npm.

### 1. Start the backend

From the project root, run these commands in PowerShell:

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

### 2. Start the frontend

Open a second terminal:

```powershell
cd frontend
npm ci
Copy-Item .env.example .env.local
npm run dev -- --host 127.0.0.1 --strictPort
```

Open **http://127.0.0.1:5173** in your browser. The backend health endpoint is available at **http://127.0.0.1:8001/health** and the API documentation at **http://127.0.0.1:8001/docs**.

> **Note:** The application can run without local ML model files, but model-based predictions require the corresponding authorised model files. Some map and weather information depends on external services.

## 👥 Our Team

AGNIVISION-GIS was built collaboratively by our team for the Smart India Hackathon. We worked together on the platform's research, design, development, and integration.

---

⭐ *Built with teamwork and a focus on using geospatial technology for real-world challenges.*
