import React, {
  Component,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from "react";

import "leaflet/dist/leaflet.css";
import "./App.css";
import "./components/Dashboard.css";

import Navbar from "./components/Navbar";
import DashboardNavigation from "./components/DashboardNavigation.jsx";
import { calculateDateRange } from "./utils/dateUtils.js";
import { mapCoordinates, parseMapCoordinates } from "./utils/geoMapView.js";
import { createViewHistory } from "./utils/viewNavigation.js";
import { normalizeTemporalEventId } from "./api/temporalExplorer.js";
import { useTemporalHistory } from "./hooks/useTemporalExplorerData.js";
import { useObservationFeed } from "./hooks/useObservationFeed.js";
import { readTemporalNumber } from "./utils/temporalExplorerView.js";
import { normalizeObservationTimeline } from "./utils/temporalExplorer.js";
import { useAuth } from "./auth/AuthProvider.jsx";
import { submitVerification, VerificationConflict } from "./api/protectedApi.js";

const Dashboard = lazy(() => import("./components/Dashboard.jsx"));
const GeoMap = lazy(() => import("./components/GeoMap.jsx"));
const VerificationView = lazy(() => import("./components/VerificationView.jsx"));
const TemporalExplorer = lazy(() => import("./components/TemporalExplorer.jsx"));
const EventEvaluation = lazy(() => import("./components/EventEvaluation.jsx"));
const HistoryView = lazy(() => import("./components/HistoryView.jsx"));

/* =========================================================
   ERROR BOUNDARY
========================================================= */

class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null, errorInfo: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, info) {
    console.error("AGNIVISION UI ERROR:", error, info);
    this.setState({ error, errorInfo: info });
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="fatal-screen">
          <div className="fatal-card" style={{ maxWidth: "850px", textAlign: "left" }}>
            <div className="fatal-icon" style={{ textAlign: "center" }}>⚠</div>
            <h2 style={{ textAlign: "center" }}>AGNIVISION-GIS</h2>
            <p style={{ textAlign: "center" }}>The dashboard encountered a display error.</p>
            <pre
              id="fatal-error-details"
              style={{
                background: "#090d16",
                color: "#f87171",
                padding: "16px",
                borderRadius: "6px",
                fontSize: "12px",
                overflowX: "auto",
                whiteSpace: "pre-wrap",
                lineHeight: 1.4,
                border: "1px solid #dc2626"
              }}
            >
              {String(this.state.error?.stack || this.state.error?.message || this.state.error)}
              {"\n\n"}
              {String(this.state.errorInfo?.componentStack || "")}
            </pre>
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{ display: "block", margin: "16px auto 0" }}
            >
              RELOAD DASHBOARD
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}


/* =========================================================
   HELPERS & CONSTANTS
========================================================= */

const API_BASE = import.meta.env.VITE_API_BASE || "";
const emptyVerifiedEvents = [];


function num(value, fallback = 0) {
  return readTemporalNumber(value) ?? fallback;
}

function riskClass(level) {
  switch (String(level || "").toLowerCase()) {
    case "critical":
      return "critical";
    case "high":
      return "high";
    case "moderate":
      return "moderate";
    case "low":
      return "low";
    default:
      return "unassessed";
  }
}

function assetLabel(type) {
  const labels = {
    building: "Architecture",
    industrial: "Industrial facility",
    hospital: "Hospital",
    school: "School",
    power: "Power infrastructure",
    road: "Road"
  };
  return labels[String(type || "").toLowerCase()] || "Mapped asset";
}

function assetIcon(type) {
  const icons = {
    building: "▦",
    industrial: "▥",
    hospital: "✚",
    school: "⌂",
    power: "ϟ",
    road: "═"
  };
  return icons[String(type || "").toLowerCase()] || "•";
}

function assetColor(type) {
  const colors = {
    building: "#64748b",
    industrial: "#ea580c",
    hospital: "#dc2626",
    school: "#ca8a04",
    power: "#7c3aed",
    road: "#0284c7"
  };
  return colors[String(type || "").toLowerCase()] || "#64748b";
}

function fireKey(fire) {
  return [
    fire?.latitude,
    fire?.longitude,
    fire?.acq_date,
    fire?.acq_time
  ].join("|");
}

function haversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (value) => (value * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/* =========================================================
   MAIN APP CONTROLLER
========================================================= */

function AppMain() {
  const auth = useAuth();
  const [theme, setTheme] = useState(() => {
    try {
      const saved = localStorage.getItem("agnivision_theme");
      if (saved === "light" || saved === "dark") return saved;
    } catch {
      // Ignore
    }
    return "light";
  });

  useEffect(() => {
    try {
      localStorage.setItem("agnivision_theme", theme);
    } catch {
      // Ignore
    }
  }, [theme]);

  const [viewHistory] = useState(() => createViewHistory(window));
  const [route, setRoute] = useState(viewHistory.read);
  const { tab: activeTab, eventId: temporalEventId, dataMode } = route;
  const updateRoute = useCallback((next) => {
    setRoute((current) => current.tab === next.tab && current.eventId === next.eventId &&
      current.dataMode === next.dataMode && current.inspection === next.inspection ? current : next);
  }, []);
  const navigate = useCallback((tab, eventId, inspection) => {
    updateRoute(viewHistory.navigate(tab, eventId, inspection));
  }, [updateRoute, viewHistory]);

  useEffect(() => {
    const restore = () => updateRoute(viewHistory.read());
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, [updateRoute, viewHistory]);
  const [mapTarget, setMapTarget] = useState(null);
  const consumeMapTarget = useCallback((target) => {
    setMapTarget((current) => current === target ? null : current);
  }, []);
  const [dashboardTheme, setDashboardTheme] = useState(() => {
    try {
      return localStorage.getItem("agnivision_dashboard_theme") === "light" ? "light" : "dark";
    } catch {
      return "dark";
    }
  });
  const [mapTheme, setMapTheme] = useState(() => {
    try {
      return localStorage.getItem("agnivision_map_theme") === "light" ? "light" : "dark";
    } catch {
      return "dark";
    }
  });
  const activeTheme = activeTab === "dashboard" ? dashboardTheme : activeTab === "map" ? mapTheme : theme;
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", activeTheme);
  }, [activeTheme]);
  useEffect(() => {
    try {
      localStorage.setItem("agnivision_dashboard_theme", dashboardTheme);
    } catch {
      // The current appearance still works when preferences cannot be persisted.
    }
  }, [dashboardTheme]);
  useEffect(() => {
    try {
      localStorage.setItem("agnivision_map_theme", mapTheme);
    } catch {
      // The map can retain its appearance for this visit.
    }
  }, [mapTheme]);
  const [dateRange, setDateRange] = useState(() => calculateDateRange("10D"));
  const { fires, total: observationTotal, loading, error: pageError, online: isOnline, retry: retryObservations } =
    useObservationFeed(API_BASE, dataMode, dateRange);

  const verificationScope = useMemo(() => ({ dataMode }), [dataMode]);
  const [verificationResult, setVerificationResult] = useState(null);
  const [verificationRefresh, setVerificationRefresh] = useState(0);
  const loadVerifiedEvents = useCallback(() => setVerificationRefresh((count) => count + 1), []);
  const currentVerification = verificationResult?.scope === verificationScope ? verificationResult : null;
  const verifiedEvents = currentVerification?.events ?? emptyVerifiedEvents;
  const loadingVerified = !currentVerification || currentVerification.loading;
  const verificationUnavailable = Boolean(currentVerification?.unavailable);

  const [incident, setIncident] = useState({ route: null, fire: null, pinned: false });

  const [assets, setAssets] = useState(null);
  const [loadingAssets, setLoadingAssets] = useState(false);
  const [assetError, setAssetError] = useState(false);

  const [baseLayer, setBaseLayer] = useState("standard");

  const [layers, setLayers] = useState({
    thermal: true,
    architecture: true,
    industrial: true,
    hospitals: true,
    schools: true,
    roads: true,
    power: true,
    zones: true
  });

  const [eventFilters, setEventFilters] = useState({
    low: true,
    moderate: true,
    high: true,
    critical: true,
    unassessed: true
  });

  const [verification, setVerification] = useState("ALL");
  const [verifiedLabel, setVerifiedLabel] = useState(null);
  const [verifyingEvent, setVerifyingEvent] = useState(false);
  const [verificationMessage, setVerificationMessage] = useState("");

  const [searchText, setSearchText] = useState("");
  const [searchNoMatch, setSearchNoMatch] = useState(false);
  const [dismissedMapLink, setDismissedMapLink] = useState(null);
  const savedInspection = route.inspection?.mode === dataMode ? route.inspection : null;
  const openingMapLink = activeTab === "map" && !savedInspection && dismissedMapLink !== route;
  const mapHistory = useTemporalHistory(dataMode, openingMapLink ? temporalEventId : "");
  const resolvedInspection = useMemo(() => {
    if (mapHistory.status !== "ready") return null;
    const row = normalizeObservationTimeline(mapHistory.data.observations).rows.find(({ observation }) =>
      mapCoordinates(observation.latitude, observation.longitude));
    const observation = row?.observation;
    if (!observation) return null;
    const id = mapHistory.data.event_id;
    return { mode: dataMode, observation: observation.event_id === id ? observation : { ...observation, event_id: id } };
  }, [dataMode, mapHistory.status, mapHistory.data]);
  const linkedInspection = savedInspection ?? resolvedInspection;
  const evaluationEventId = temporalEventId || (dataMode === "india" ? "EVT-000111" : "EVT-000029");
  const pendingMapInspection = activeTab === "map" && incident.route !== route;
  const selectedFire = pendingMapInspection ? linkedInspection?.observation ?? null : incident.fire;
  const pinnedInspection = pendingMapInspection ? Boolean(linkedInspection) : incident.pinned;
  const reviewSubject = auth.state?.access?.subject;
  const visibleMapReview = useRef(null);
  useLayoutEffect(() => {
    visibleMapReview.current = activeTab === "map" && selectedFire ? { selectedFire, dataMode, reviewSubject } : null;
    return () => { visibleMapReview.current = null; };
  }, [activeTab, selectedFire, dataMode, reviewSubject]);

  const assetCache = useRef(new Map());
  const assetControllerRef = useRef(null);


  /* -------------------------------------------------------
     LOAD VERIFIED EVENTS
  ------------------------------------------------------- */

  useEffect(() => {
    const controller = new AbortController();
    setVerificationResult((current) => ({
      scope: verificationScope,
      events: current?.scope === verificationScope ? current.events : emptyVerifiedEvents,
      loading: true,
    }));
    async function load() {
      try {
        const response = await fetch(`${API_BASE}/verified-events?mode=${encodeURIComponent(verificationScope.dataMode)}`,
          { signal: controller.signal });
        if (!response.ok) throw new Error("Verification dataset unavailable");
        const data = await response.json();
        if (!Array.isArray(data?.events)) throw new Error("Unexpected verification response");
        if (!controller.signal.aborted) setVerificationResult({ scope: verificationScope, events: data.events, loading: false });
      } catch {
        if (!controller.signal.aborted) setVerificationResult({ scope: verificationScope, unavailable: true, loading: false });
      }
    }
    load();
    return () => controller.abort();
  }, [verificationScope, verificationRefresh]);


  /* -------------------------------------------------------
     SELECT INCIDENT / OVERPASS ASSETS
  ------------------------------------------------------- */

  const selectIncident = useCallback(async (fire, entry, pinned = false) => {
    if (assetControllerRef.current) {
      assetControllerRef.current.abort();
    }

    setIncident({ route: entry, fire, pinned });
    setVerifiedLabel(null);
    setVerificationMessage("");
    setAssetError(false);

    const point = mapCoordinates(fire?.latitude, fire?.longitude);

    if (!point) {
      setAssets(null);
      setAssetError(true);
      setLoadingAssets(false);
      return;
    }

    const { lat, lon } = point;
    const key = fireKey(fire);
    const cached = assetCache.current.get(key);

    if (cached) {
      setAssets(cached);
    } else {
      setAssets(null);
    }

    setLoadingAssets(true);

    const controller = new AbortController();
    assetControllerRef.current = controller;
    const stopAt = Date.now() + 45000;

    try {
      while (!controller.signal.aborted && Date.now() < stopAt) {
        const response = await fetch(
          `${API_BASE}/assets?lat=${lat}&lon=${lon}&radius=5000`,
          { signal: controller.signal }
        );

        if (!response.ok) {
          throw new Error(`Asset API returned ${response.status}`);
        }

        const data = await response.json();
        if (controller.signal.aborted) return;

        if (data?.ok === false) {
          if (!cached) {
            setAssets(null);
            setAssetError(true);
          }
          return;
        }

        if (data?.ok !== true || !data.counts || Array.isArray(data.counts) ||
            typeof data.counts !== "object" || !Array.isArray(data.assets) ||
            data.assets.some((item) => !item || typeof item !== "object" || Array.isArray(item))) {
          throw new Error("OpenStreetMap returned invalid infrastructure data.");
        }

        if (data.status === "loading" && !data.cached) {
          await new Promise((resolve, reject) => {
            const stop = () => {
              clearTimeout(timer);
              reject(new DOMException("Aborted", "AbortError"));
            };
            const timer = setTimeout(() => {
              controller.signal.removeEventListener("abort", stop);
              resolve();
            }, 1800);
            controller.signal.addEventListener("abort", stop, { once: true });
          });
          continue;
        }

        const normalized = {
          counts: data.fallback ? { industrial: data.counts.industrial } : data.counts,
          assets: data.assets,
          cached: Boolean(data.cached),
          stale: Boolean(data.stale || data.refreshing),
          fallback: Boolean(data.fallback),
          warning: data.warning || null,
        };
        assetCache.current.set(key, normalized);
        setAssets(normalized);
        setAssetError(false);
        return;
      }

      if (!cached) {
        setAssetError(true);
      }
    } catch (error) {
      if (error?.name === "AbortError") return;
      console.error("OSM asset lookup failed:", error);
      if (!cached) {
        setAssets(null);
        setAssetError(true);
      }
    } finally {
      if (assetControllerRef.current === controller) {
        assetControllerRef.current = null;
      }
      if (!controller.signal.aborted) {
        setLoadingAssets(false);
      }
    }
  }, []);

  const closeIncident = useCallback(() => {
    assetControllerRef.current?.abort();
    assetControllerRef.current = null;
    setIncident({ route, fire: null, pinned: false });
    setAssets(null);
    setLoadingAssets(false);
    setAssetError(false);
    setVerifiedLabel(null);
    setVerificationMessage("");
  }, [route]);

  useLayoutEffect(() => {
    if (activeTab !== "map" || dismissedMapLink === route) return;
    if (linkedInspection) {
      setMapTarget(null);
      selectIncident(linkedInspection.observation, route, true);
    } else {
      closeIncident();
    }
  }, [activeTab, route, linkedInspection, selectIncident, closeIncident, dismissedMapLink]);

  const selectMapIncident = useCallback((fire) => {
    setDismissedMapLink(route);
    selectIncident(fire, route);
  }, [selectIncident, route]);

  function dismissMapIncident() {
    setDismissedMapLink(route);
    closeIncident();
  }

  function openMapObservation(observation, eventId = observation.event_id) {
    const id = normalizeTemporalEventId(eventId);
    const inspection = { observation, mode: dataMode };
    if (activeTab === "temporal") viewHistory.remember("temporal", id, inspection);
    const mapRecord = id && normalizeTemporalEventId(observation.event_id) !== id
      ? { ...observation, event_id: id } : observation;
    setMapTarget(null);
    navigate("map", id, { ...inspection, observation: mapRecord });
  }

  function openTemporal(eventId, observation) {
    const inspection = observation ? { observation, mode: dataMode } : null;
    if (activeTab === "map" && inspection) viewHistory.remember("map", eventId, inspection);
    if (activeTab === "evaluation" && !temporalEventId) viewHistory.remember("evaluation", evaluationEventId, null);
    navigate("temporal", eventId, inspection);
  }

  function openEvaluation(eventId, observation) {
    if (activeTab === "map" && selectedFire) {
      viewHistory.remember("map", selectedFire.event_id, { observation: selectedFire, mode: dataMode });
    } else if (activeTab === "temporal" && (observation || !temporalEventId)) {
      viewHistory.remember("temporal", eventId, observation ? { observation, mode: dataMode } : null);
    }
    navigate("evaluation", eventId);
  }

  function openBaseline(eventId) {
    if (activeTab === "evaluation" && !temporalEventId) viewHistory.remember("evaluation", evaluationEventId, null);
    navigate("history", eventId);
  }

  function navigateTab(tab) {
    if (activeTab === "evaluation" && tab === "history") return openBaseline(evaluationEventId);
    const eventId = normalizeTemporalEventId(selectedFire?.event_id);
    if (activeTab === "map" && eventId && eventId !== "N/A" && eventId !== "EVENT ID UNAVAILABLE") {
      if (tab === "temporal") return openTemporal(eventId, selectedFire);
      if (tab === "evaluation") return openEvaluation(eventId);
    }
    if (activeTab === "map" && tab !== "map" && selectedFire) {
      viewHistory.remember("map", eventId, { observation: selectedFire, mode: dataMode });
    }
    navigate(tab);
  }

  const selectTemporalEvent = useCallback((eventId) => navigate("temporal", eventId), [navigate]);
  const selectEvaluationEvent = useCallback((eventId) => navigate("evaluation", eventId), [navigate]);

  function handleInspectCoordinates(lat, lon) {
    const coordinates = mapCoordinates(lat, lon);
    if (!coordinates) return;
    if (activeTab === "map") closeIncident();
    setMapTarget(coordinates);
    navigate("map", "");
  }

  function changeDataMode(mode) {
    if (mode === dataMode) return;
    closeIncident();
    setMapTarget(null);
    updateRoute(viewHistory.selectDataset(mode));
  }

  /* -------------------------------------------------------
     VERIFY EVENT
  ------------------------------------------------------- */

  async function verifySelectedEvent(label) {
    if (!selectedFire || verifyingEvent || auth.block("verification:write")) return;
    const eventId = String(selectedFire.event_id ?? "").trim();
    if (!eventId) return;
    const review = visibleMapReview.current;

    const point = mapCoordinates(selectedFire.latitude, selectedFire.longitude);

    if (!point) {
      setVerificationMessage("Invalid event coordinates.");
      return;
    }

    const { lat: latitude, lon: longitude } = point;
    const counts = assets?.counts || {};
    const nearbyAssets = Array.isArray(assets?.assets) ? assets.assets : [];

    const nearestDistance = (type) => {
      const values = nearbyAssets
        .filter((asset) => String(asset?.type || "").toLowerCase() === type)
        .map((asset) => {
          const alat = num(asset?.latitude, null);
          const alon = num(asset?.longitude, null);
          if (alat === null || alon === null) return null;
          return haversineMeters(latitude, longitude, alat, alon);
        })
        .filter((value) => Number.isFinite(value));

      return values.length ? Math.round(Math.min(...values) * 10) / 10 : null;
    };

    const features = {
      brightness: readTemporalNumber(selectedFire.bright_ti4) ?? readTemporalNumber(selectedFire.brightness),
      frp: readTemporalNumber(selectedFire.frp),
      confidence: selectedFire?.confidence ?? null,
      persistence_days: readTemporalNumber(selectedFire.persistence_days),
      day_night: selectedFire?.daynight ?? selectedFire?.day_night ?? null,
      hospitals_5km: readTemporalNumber(counts.hospitals),
      schools_5km: readTemporalNumber(counts.schools),
      buildings_5km: readTemporalNumber(counts.buildings),
      roads_5km: readTemporalNumber(counts.roads),
      power_5km: readTemporalNumber(counts.power),
      industrial_5km: readTemporalNumber(counts.industrial),
      nearest_hospital_m: nearestDistance("hospital"),
      nearest_school_m: nearestDistance("school"),
      nearest_building_m: nearestDistance("building"),
      nearest_road_m: nearestDistance("road"),
      nearest_power_m: nearestDistance("power"),
      nearest_industrial_m: nearestDistance("industrial")
    };

    setVerifyingEvent(true);
    setVerificationMessage("");

    try {
      await submitVerification(auth.request, {
        event_id: eventId,
        expected_revision: null,
        latitude,
        longitude,
        acq_date: selectedFire?.acq_date ?? null,
        acq_time: selectedFire?.acq_time ?? null,
        source: "NASA FIRMS",
        features,
        label,
        mode: dataMode,
      });

      if (visibleMapReview.current === review) {
        setVerifiedLabel(label);
        setVerificationMessage("Event added to the learning dataset.");
      }
      loadVerifiedEvents();
    } catch (error) {
      if (error instanceof VerificationConflict) {
        loadVerifiedEvents();
        if (visibleMapReview.current === review) {
          setVerificationMessage("Another analyst saved this event. Open Evaluate Event to reload the saved decision.");
        }
      } else if (visibleMapReview.current === review) {
        setVerificationMessage(error.message || "Verification failed.");
      }
    } finally {
      setVerifyingEvent(false);
    }
  }


  /* -------------------------------------------------------
     SEARCH
  ------------------------------------------------------- */

  useEffect(() => {
    if (!searchText.trim()) {
      setSearchNoMatch(false);
    }
  }, [searchText]);

  useEffect(() => {
    setSearchNoMatch(false);
  }, [activeTab]);

  function runSearch(event) {
    event.preventDefault();

    const raw = searchText.trim();
    if (!raw) {
      setSearchNoMatch(false);
      return;
    }

    const coordinates = parseMapCoordinates(raw);
    if (coordinates) {
      setSearchNoMatch(false);
      handleInspectCoordinates(coordinates.lat, coordinates.lon);
      return;
    }

    const evtMatch = raw.match(/^EVT-\d+$/i);
    if (evtMatch) {
      setSearchNoMatch(false);
      openTemporal(evtMatch[0]);
      return;
    }

    // Find matching observation
    const query = raw.toLowerCase();
    const matchFire = fires.find((f) => {
      const state = String(f?.geographic_validation?.state || f?.state || "").toLowerCase();
      const city = String(f?.geographic_validation?.city || f?.city || "").toLowerCase();
      const date = String(f?.acq_date || "").toLowerCase();
      const domain = String(f?.geographic_validation?.domain || f?.domain || "").toLowerCase();
      return (
        state.includes(query) ||
        city.includes(query) ||
        date.includes(query) ||
        domain.includes(query)
      );
    });

    if (matchFire) {
      setSearchNoMatch(false);
      openMapObservation(matchFire);
      return;
    }

    setSearchNoMatch(true);
  }


  /* -------------------------------------------------------
     DERIVED FILTERED FIRES FOR MAP
  ------------------------------------------------------- */

  const verifiedEventIdSet = useMemo(() => {
    const set = new Set();
    for (const v of verifiedEvents) {
      const id = v?.event_id || v?.features?.event_id;
      if (id) set.add(String(id).toUpperCase());
    }
    return set;
  }, [verifiedEvents]);

  const filteredFires = useMemo(() => {
    return fires.filter((fire) => {
      const level = riskClass(fire?.risk_level);
      if (!eventFilters[level]) return false;

      if (verification && verification !== "ALL") {
        const isConfirmed = fire?.event_id && verifiedEventIdSet.has(String(fire.event_id).toUpperCase());
        if (verification === "CONFIRMED") return isConfirmed;
        if (verification === "NEW") return !isConfirmed && num(fire?.persistence_days, 1) <= 1;
        if (verification === "UNDER REVIEW" || verification === "NEEDS VERIFICATION") {
          return !isConfirmed && num(fire?.persistence_days, 1) > 1;
        }
      }

      return true;
    });
  }, [fires, eventFilters, verification, verifiedEventIdSet]);

  const helpers = {
    num,
    riskClass,
    assetLabel,
    assetIcon,
    assetColor
  };


  /* -------------------------------------------------------
     RENDER VIEW CONTENT
  ------------------------------------------------------- */

  const Navigation = activeTab === "dashboard" ? DashboardNavigation : Navbar;
  return (
    <div className="gis-app" data-view={activeTab} data-theme={activeTheme}>
      <Navigation
        activeTab={activeTab}
        setActiveTab={navigateTab}
        searchText={searchText}
        setSearchText={setSearchText}
        onSearch={runSearch}
        searchNoMatch={searchNoMatch}
        onDismissSearchNoMatch={() => setSearchNoMatch(false)}
        isOnline={isOnline}
        dataMode={dataMode}
        setDataMode={changeDataMode}
        theme={activeTheme}
        setTheme={activeTab === "dashboard" ? setDashboardTheme : activeTab === "map" ? setMapTheme : setTheme}
      />

      <div className="app-main-body">
        <Suspense fallback={<p className="dashboard-loading-state" role="status">Loading view…</p>}>
          {activeTab === "dashboard" && (
            <Dashboard
              fires={fires}
              observationTotal={observationTotal}
              loading={loading}
              error={pageError}
              verifiedEvents={verifiedEvents}
              loadingVerified={loadingVerified}
              verificationUnavailable={verificationUnavailable}
              onSelectObservation={openMapObservation}
              onInspectCoordinates={handleInspectCoordinates}
              selectedFire={selectedFire}
              dateRange={dateRange}
              setDateRange={setDateRange}
              dataMode={dataMode}
              onRetryObservations={retryObservations}
              onOpenMap={() => navigate("map")}
            />
          )}

          {activeTab === "verification" && (
            <VerificationView
              key={dataMode}
              dataMode={dataMode}
              fires={fires}
              verifiedEvents={verifiedEvents}
              loadingVerified={loadingVerified}
              onSelectObservation={openMapObservation}
              onInspectCoordinates={handleInspectCoordinates}
              onOpenEvaluation={openEvaluation}
              onOpenTemporal={openTemporal}
              onRefreshVerified={loadVerifiedEvents}
            />
          )}

          {activeTab === "map" && (
            <GeoMap
              filteredFires={filteredFires}
              incidentLoading={loading}
              incidentError={pageError}
              mapTarget={mapTarget}
              consumeMapTarget={consumeMapTarget}
              dateRange={dateRange}
              setDateRange={setDateRange}
              selectedFire={selectedFire}
              selectIncident={selectMapIncident}
              pinnedInspection={pinnedInspection}
              closeIncident={dismissMapIncident}
              mapLinkStatus={mapHistory.status === "ready" && !resolvedInspection ? "unlocated" : mapHistory.status}
              retryMapLink={mapHistory.retry}
              assets={assets}
              loadingAssets={loadingAssets}
              assetError={assetError}
              baseLayer={baseLayer}
              setBaseLayer={setBaseLayer}
              layers={layers}
              setLayers={setLayers}
              eventFilters={eventFilters}
              setEventFilters={setEventFilters}
              verification={verification}
              setVerification={setVerification}
              verifiedLabel={verifiedLabel}
              alreadyVerified={verifiedEventIdSet.has(String(selectedFire?.event_id || "").toUpperCase())}
              verifyingEvent={verifyingEvent}
              verificationMessage={verificationMessage}
              verifySelectedEvent={verifySelectedEvent}
              helpers={helpers}
              dataMode={dataMode}
              setDataMode={changeDataMode}
              onOpenEvaluation={openEvaluation}
              onOpenTemporal={openTemporal}
            />
          )}

          {activeTab === "temporal" && (
            <TemporalExplorer
              eventId={temporalEventId}
              onSelectEvent={selectTemporalEvent}
              linkedObservation={linkedInspection?.observation}
              dataMode={dataMode}
              onSelectObservation={openMapObservation}
              onOpenEvaluation={openEvaluation}
            />
          )}

          {activeTab === "evaluation" && (
            <EventEvaluation
              initialEventId={evaluationEventId}
              dataMode={dataMode}
              onSelectEvent={selectEvaluationEvent}
              onOpenTemporal={openTemporal}
              onOpenBaseline={openBaseline}
              verifiedEvents={verifiedEvents}
              onRefreshVerified={loadVerifiedEvents}
            />
          )}

          {activeTab === "history" && (
            <HistoryView
              initialEventId={temporalEventId}
              dataMode={dataMode}
              onSelectEvent={(eventId) => navigate("history", eventId)}
              onOpenTemporal={openTemporal}
              onOpenEvaluation={openEvaluation}
            />
          )}
        </Suspense>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AppMain />
    </ErrorBoundary>
  );
}

