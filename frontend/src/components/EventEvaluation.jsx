import React, { useState, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import {
  MapContainer,
  TileLayer,
  CircleMarker,
  Popup,
  Rectangle,
  useMap
} from "react-leaflet";
import { usePaginatedEvents } from "../hooks/usePaginatedEvents";
import "./EventEvaluation.css";

import { useAuth } from "../auth/AuthProvider.jsx";
import { getVerificationDetails, submitVerification, VerificationConflict } from "../api/protectedApi.js";

import DashboardIcon from "./DashboardIcon.jsx";
import { normalizeTemporalEventId } from "../api/temporalExplorer.js";
import { useTemporalHistory } from "../hooks/useTemporalExplorerData.js";
import { mapCoordinates } from "../utils/geoMapView.js";
import { formatObservationDate, formatObservationDateTime, formatObservationTime, observationTimestamp } from "../utils/temporalExplorer.js";
import { readTemporalNumber } from "../utils/temporalExplorerView.js";
import {
  evaluationAssetCount, evaluationCentroid, evaluationComparison, evaluationMeasure,
  evaluationSeries, evaluationUrls, isExactEvaluationPrediction, probabilityPercent, useEvaluationResource,
} from "./eventEvaluationData.js";
import BaselineUnavailable from "./BaselineUnavailable.js";

const API_BASE = import.meta.env?.VITE_API_BASE || "";

/* =========================================================
   UTILITIES & HELPERS
========================================================= */

function haversineKm(lat1, lon1, lat2, lon2) {
  if (lat1 == null || lon1 == null || lat2 == null || lon2 == null) return 0;
  const R = 6371.0;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function formatShortDate(dateStr) {
  if (!dateStr) return "";
  const parts = String(dateStr).split("T")[0].split("-");
  if (parts.length === 3) {
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const y = parts[0];
    const m = parseInt(parts[1], 10) - 1;
    const d = parseInt(parts[2], 10);
    if (m >= 0 && m < 12) return `${months[m]} ${d}, ${y}`;
  }
  return dateStr;
}

function formatDateTimeLabel(observation) {
  return observation ? formatObservationDateTime(observationTimestamp(observation)) : "Unavailable";
}

function formatIsoDateTime(iso) {
  if (typeof iso !== "string") return "Unavailable";
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return formatShortDate(iso);
  return formatObservationDateTime(observationTimestamp({ acquisition_datetime: iso }));
}

function riskColor(level) {
  switch (String(level || "").toLowerCase()) {
    case "critical":
      return "#dc2626";
    case "high":
      return "#ea580c";
    case "moderate":
      return "#ca8a04";
    case "low":
      return "#16a34a";
    default:
      return "#64748b";
  }
}

function RecenterMap({ lat, lon, zoom = 12 }) {
  const map = useMap();
  useEffect(() => {
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      map.setView([lat, lon], zoom, { animate: true });
    }
  }, [lat, lon, zoom, map]);
  return null;
}

function EvaluationGauge({ title, unit, current, reference, deviation }) {
  const geometry = evaluationComparison(current, reference, deviation, unit);
  return (
    <div className="anomaly-bar-card">
      <div className="anomaly-bar-header">
        <strong>{title}</strong>
        <span>Event {evaluationMeasure(current, unit)} · Reference {evaluationMeasure(reference, unit)}</span>
      </div>
      {geometry ? (
        <>
          <div className="anomaly-bar-track" aria-hidden="true">
            <div className="gauge-track-inner">
              {geometry.band && <div className="gauge-band-std"
                style={{ left: geometry.band.from + "%", width: geometry.band.width + "%" }} />}
              <div className="gauge-tick-baseline" style={{ left: geometry.reference + "%" }} />
              <div className="gauge-marker-event" style={{ left: geometry.event + "%" }} />
            </div>
          </div>
          <div className="anomaly-bar-footer">
            {geometry.band && <span className="legend-item"><span className="legend-dot std-band" /> Reference mean ±1σ</span>}
            <span className="legend-item">Reference mean line</span>
            <span className="legend-item"><span className="legend-dot event-marker" /> Event mean</span>
          </div>
        </>
      ) : <span className="eval-muted">Comparison unavailable without both measurements.</span>}
    </div>
  );
}

function EvidenceStatus({ available, limited = false }) {
  return <span className={"avail-pill " + (available ? "yes" : "no")}>
    {available ? (limited ? "Limited coverage" : "Available") : "Unavailable"}
  </span>;
}

/* =========================================================
   COMPACT PURE SVG TIME-SERIES CHARTS (REAL DATA ONLY)
========================================================= */

function CompactThermalChart({ observations, metric }) {
  const container = useRef(null);
  const [width, setWidth] = useState(380);
  const segments = useMemo(() => evaluationSeries(observations, metric), [observations, metric]);
  const points = useMemo(() => segments.flat(), [segments]);
  useEffect(() => {
    const element = container.current;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 80) setWidth(Math.round(entry.contentRect.width));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const brightness = metric === "brightness";
  const title = brightness ? "VIIRS T4 brightness temperature" : "Fire radiative power";
  const unit = brightness ? "K" : "MW";
  const color = brightness ? "#e7a64b" : "#ef7b7a";
  let min = Infinity, max = -Infinity, sum = 0;
  for (const { value } of points) {
    min = Math.min(min, value);
    max = Math.max(max, value);
    sum += value;
  }
  const low = brightness ? Math.floor(min - 4) : Math.min(0, Math.floor(min));
  const high = brightness ? Math.ceil(max + 4) : Math.max(1, Math.ceil(max * 1.15));
  const mean = points.length ? (sum / points.length).toFixed(brightness ? 1 : 2) : null;
  const plotWidth = width - 68;
  const x = (index) => 52 + plotWidth * (observations.length <= 1 ? 0.5 : index / (observations.length - 1));
  const y = (value) => 96 - (value - low) / (high - low) * 80;

  return (
    <div className="compact-chart-card" ref={container}>
      <div className="compact-chart-header"><strong>{title}</strong>
        {mean !== null && <span className="compact-chart-avg">Mean {mean} {unit}</span>}
      </div>
      {points.length ? (
        <>
          <svg viewBox={"0 0 " + width + " 112"} width="100%" className="compact-svg-chart"
            role="img" aria-label={title + " by observation sequence in " + unit}>
            {[low, high].map((tick) => (
              <g key={tick}>
                <line x1={52} y1={y(tick)} x2={width - 16} y2={y(tick)} stroke="var(--eval-line)" strokeDasharray="2 2" />
                <text x={45} y={y(tick) + 3} fill="var(--eval-muted)" fontSize="10" textAnchor="end">{tick} {unit}</text>
              </g>
            ))}
            <line x1={52} y1={y(Number(mean))} x2={width - 16} y2={y(Number(mean))} stroke={color} strokeDasharray="4 4" />
            {segments.filter((segment) => segment.length > 1).map((segment) => (
              <polyline key={segment[0].index} points={segment.map(({ index, value }) => x(index) + "," + y(value)).join(" ")}
                fill="none" stroke={color} strokeWidth="1.5" />
            ))}
            {points.map(({ index, observation, value }) => (
              <circle key={index} cx={x(index)} cy={y(value)} r={3} fill={color}>
                <title>{"Observation " + (index + 1) + " · " + formatDateTimeLabel(observation) + " · " + value + " " + unit}</title>
              </circle>
            ))}
          </svg>
          <p className="eval-muted">Observation sequence · Gaps indicate missing measurements.</p>
        </>
      ) : <p className="eval-muted">No measurements reported.</p>}
    </div>
  );
}

/* =========================================================
   MAIN EVENT EVALUATION COMPONENT
========================================================= */

export default function EventEvaluation({
  initialEventId = "EVT-000029",
  dataMode = "india",
  onSelectEvent,
  onOpenTemporal,
  onOpenBaseline,
  verifiedEvents = [],
  onRefreshVerified
}) {
  const auth = useAuth();
  const verifyBlock = auth.block("verification:write");
  const readBlock = auth.block("verification:read");
  const subject = auth.state.access?.subject;
  const [editTarget, setEditTarget] = useState(null);
  const [verificationConflict, setVerificationConflict] = useState(false);
  const [loadingDetails, setLoadingDetails] = useState(false);
  const detailsRequest = useRef(null);

  // Server-side pagination hook (50 items per page across all 4,668+ persistent events)
  const {
    events: eventsList,
    page: eventCatalogPage,
    totalPages: eventCatalogTotalPages,
    totalEvents: catalogTotalEvents,
    loading: loadingEvents,
    goToPage: goToEventCatalogPage,
    nextPage: nextEventCatalogPage,
    prevPage: prevEventCatalogPage,
    hasNext: hasNextEventPage,
    hasPrev: hasPrevEventPage,
    error: catalogError,
    refetch: retryCatalog
  } = usePaginatedEvents({ dataMode, pageSize: 50 });

  const selectedEventId = normalizeTemporalEventId(initialEventId);
  useEffect(() => {
    const handleSelectEvent = (event) => {
      const id = normalizeTemporalEventId(event.detail);
      if (id) onSelectEvent?.(id);
    };
    window.addEventListener("agnivision-select-event", handleSelectEvent);
    return () => window.removeEventListener("agnivision-select-event", handleSelectEvent);
  }, [onSelectEvent]);

  // Map Basemap layer
  const [mapBaseLayer, setMapBaseLayer] = useState("satellite"); // "standard" | "satellite"

  // Human Verification Form state
  const [selectedLabel, setSelectedLabel] = useState("ACTIVE_FIRE");
  const [analystNotes, setAnalystNotes] = useState("");
  const [submittingVerif, setSubmittingVerif] = useState(false);
  const [verifSuccessMsg, setVerifSuccessMsg] = useState("");
  const [verifErrorMsg, setVerifErrorMsg] = useState("");
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const confirmDialog = useRef(null);
  useEffect(() => {
    const dialog = confirmDialog.current;
    if (showConfirmModal === selectedEventId && dialog && !dialog.open) dialog.showModal();
    return () => { if (dialog?.open) dialog.close(); };
  }, [showConfirmModal, selectedEventId]);

  const [jumpInput, setJumpInput] = useState("");

  function handleJumpToEventSubmit(event) {
    event.preventDefault();
    const id = normalizeTemporalEventId(jumpInput);
    if (!id) return;
    const sequence = /^EVT-(\d+)$/.exec(id);
    if (sequence && !eventsList.some((item) => item.event_id === id)) {
      goToEventCatalogPage(Math.ceil(Number(sequence[1]) / 50));
    }
    onSelectEvent?.(id);
    setJumpInput("");
  }

  const [selectedMlVersion, setSelectedMlVersion] = useState("v2");
  const [showMlFeatures, setShowMlFeatures] = useState(false);
  const history = useTemporalHistory(dataMode, selectedEventId);
  const historyData = history.data ?? null;
  const loadingHistory = history.status === "loading";
  const historyError = {
    "not-found": "No event with this ID was found in the selected dataset.",
    "http-error": "Event history request failed (HTTP " + history.httpStatus + ").",
    "invalid-response": "The service returned invalid history for this event.",
    "network-error": "Could not connect to the event history service.",
  }[history.status];
  const urls = evaluationUrls(API_BASE, selectedEventId, dataMode, selectedMlVersion);
  const { data: baselineSummary, loading: loadingBaseline, error: baselineError, retry: retryBaseline } =
    useEvaluationResource(urls.baseline, "baseline");
  const { data: anomalyData, loading: loadingAnomaly, error: anomalyError, retry: retryAnomaly } =
    useEvaluationResource(urls.anomaly, "anomaly", selectedEventId);
  const { data: evidenceData, loading: loadingEvidence, error: evidenceError, retry: retryEvidence } =
    useEvaluationResource(urls.evidence, "evidence", selectedEventId);
  const { data: classificationData, loading: loadingClassification, error: classificationError, retry: retryClassification } =
    useEvaluationResource(urls.classification, "classification", selectedEventId);
  const { data: assessmentData, loading: loadingAssessment, error: assessmentError, retry: retryAssessment } =
    useEvaluationResource(urls.assessment, "assessment", selectedEventId);
  const { data: mlPredictionData, loading: loadingMlPrediction, error: mlPredictionError, retry: retryPrediction } =
    useEvaluationResource(urls.prediction, "prediction", selectedEventId, selectedMlVersion);

  const isV3Model = selectedMlVersion === "v3";
  const historyPrediction = isV3Model ? historyData?.ml_prediction_v3 : historyData?.ml_prediction_v2;
  const exactPrediction = isExactEvaluationPrediction(mlPredictionData, selectedMlVersion);
  const mlSource = exactPrediction ? mlPredictionData :
    !mlPredictionError && isExactEvaluationPrediction(historyPrediction, selectedMlVersion) ? historyPrediction : null;
  const modelStatus = exactPrediction
    ? "Model artifact available. Inference returned a prediction for this event."
    : loadingMlPrediction
      ? "Checking inference. Model artifact availability unconfirmed."
      : "Requested model unavailable for this event. Model artifact availability unconfirmed.";
  const mlClass = mlSource?.predicted_class ?? null;
  const mlConfidence = mlSource?.confidence ?? null;
  const mlProbabilities = mlSource?.probabilities ?? null;
  const mlFeaturesUsed = mlSource?.features_used ?? null;
  const featureCount = mlFeaturesUsed ? Object.keys(mlFeaturesUsed).length : 28;

  const CANONICAL_CLASSES_V2 = ["AGRICULTURAL_FIRE", "FOREST_FIRE", "GAS_FLARE", "INDUSTRIAL_FIRE"];
  const CANONICAL_CLASSES_V3 = ["AGRICULTURAL_FIRE", "FOREST_FIRE", "GAS_FLARE", "INDUSTRIAL_FIRE", "OTHER_THERMAL_EVENT", "UNKNOWN"];

  const formatClassName = (rawClass) => {
    if (!rawClass) return "Unavailable";
    const mapping = {
      AGRICULTURAL_FIRE: "AGRICULTURAL FIRE",
      FOREST_FIRE: "FOREST FIRE",
      GAS_FLARE: "GAS FLARE",
      INDUSTRIAL_FIRE: "INDUSTRIAL FIRE",
      OTHER_THERMAL_EVENT: "OTHER THERMAL EVENT",
      UNKNOWN: "UNKNOWN",
      AGRICULTURAL_BURNING: "AGRICULTURAL BURNING",
      INDUSTRIAL_HEAT: "INDUSTRIAL HEAT",
      WILDLAND_FIRE: "WILDLAND FIRE"
    };
    return mapping[rawClass] || rawClass.replace(/_/g, " ").toUpperCase();
  };

  // Derived event fields
  const eventMeta = historyData || {};
  const centroid = useMemo(() => evaluationCentroid(historyData), [historyData]);
  const [tileFailure, setTileFailure] = useState(false);
  const assetUrl = centroid ? API_BASE + "/assets?" + new URLSearchParams({
    lat: String(centroid.lat), lon: String(centroid.lon), radius: "5000",
  }) : null;
  const { data: assets, loading: loadingAssets, error: assetError, retry: retryAssets } =
    useEvaluationResource(assetUrl, "assets");
  const confidence = probabilityPercent(mlConfidence);

  const observations = useMemo(() => {
    return Array.isArray(historyData?.observations) ? historyData.observations : [];
  }, [historyData]);

  const mappedObservations = useMemo(() => observations.flatMap((observation, index) => {
    const point = mapCoordinates(observation.latitude, observation.longitude);
    return point ? [{ observation, index, point }] : [];
  }), [observations]);
  const mapCenter = centroid ?? mappedObservations[0]?.point;
  const centroidLabel = centroid ? centroid.lat.toFixed(5) + "°, " + centroid.lon.toFixed(5) + "°" : "Unavailable";
  const spatialExtent = eventMeta.spatial_summary || {};
  const minLat = readTemporalNumber(spatialExtent.min_latitude);
  const maxLat = readTemporalNumber(spatialExtent.max_latitude);
  const minLon = readTemporalNumber(spatialExtent.min_longitude);
  const maxLon = readTemporalNumber(spatialExtent.max_longitude);

  const hasBoundingBox =
    minLat != null &&
    maxLat != null &&
    minLon != null &&
    maxLon != null &&
    minLat <= maxLat && minLon <= maxLon &&
    Boolean(mapCoordinates(minLat, minLon) && mapCoordinates(maxLat, maxLon)) &&
    (maxLat !== minLat || maxLon !== minLon);

  const geoDomain = eventMeta.geographic_validation?.domain || eventMeta.geographic_domain || "Unavailable";
  const geoState = eventMeta.geographic_validation?.state || eventMeta.state || "Unavailable";
  const geoDistrict = eventMeta.geographic_validation?.district || "Unavailable";
  const geoCity = eventMeta.geographic_validation?.city || "Unavailable";
  const geoSource = eventMeta.geographic_validation?.source || "Not reported";
  const geoStatus = eventMeta.geographic_validation?.status || "Not reported";

  // Temporal summary & consecutive pass dynamics
  const temporalSummary = eventMeta.temporal_summary || {};
  const brightnessSummary = eventMeta.brightness_summary || {};
  const frpSummary = eventMeta.frp_summary || {};

  // Check if this event already has a human verification record
  const existingVerification = useMemo(() => {
    if (!Array.isArray(verifiedEvents) || !selectedEventId) return null;
    return verifiedEvents.find((record) => normalizeTemporalEventId(record?.event_id) === selectedEventId);
  }, [verifiedEvents, selectedEventId]);

  const editing = editTarget?.eventId === selectedEventId && editTarget?.mode === dataMode && editTarget?.subject === subject &&
    !verifyBlock && !readBlock;
  const reviewScope = useMemo(() => ({ selectedEventId, dataMode, subject, verifyBlock, readBlock }),
    [selectedEventId, dataMode, subject, verifyBlock, readBlock]);
  const visibleReview = useRef(null);
  useLayoutEffect(() => {
    visibleReview.current = reviewScope;
    return () => { visibleReview.current = null; };
  }, [reviewScope]);

  useEffect(() => {
    setEditTarget(null);
    setVerificationConflict(false);
    setLoadingDetails(false);
    setShowConfirmModal(false);
    setVerifSuccessMsg("");
    setVerifErrorMsg("");
    setSelectedLabel("ACTIVE_FIRE");
    setAnalystNotes("");
    return () => detailsRequest.current?.abort();
  }, [selectedEventId, dataMode, subject, verifyBlock, readBlock]);

  async function openSavedVerification() {
    if (verifyBlock || readBlock || loadingDetails) return;
    const controller = new AbortController();
    detailsRequest.current?.abort();
    detailsRequest.current = controller;
    setLoadingDetails(true);
    setVerifErrorMsg("");
    try {
      const details = await getVerificationDetails(auth.request, selectedEventId, dataMode, controller.signal);
      if (controller.signal.aborted) return;
      if (!details.verified) throw new Error("This event has no saved verification to edit.");
      if (details.record.event_id?.trim().toUpperCase() !== selectedEventId.trim().toUpperCase()) {
        throw new Error("This older decision has no matching event ID. It can be reviewed in the dataset.");
      }
      setAnalystNotes(details.notes);
      setSelectedLabel(details.label);
      setEditTarget({ eventId: selectedEventId, mode: dataMode, subject, revision: details.revision });
      setVerificationConflict(false);
    } catch (error) {
      if (!controller.signal.aborted) setVerifErrorMsg(error.message || "Could not load the saved verification.");
    } finally {
      if (!controller.signal.aborted) setLoadingDetails(false);
    }
  }

  function cancelEdit() {
    setEditTarget(null);
    setAnalystNotes("");
    setSelectedLabel("ACTIVE_FIRE");
    setVerifErrorMsg("");
  }

  // Nearest facility computation from assets
  const nearestFacility = useMemo(() => {
    if (!centroid || !assets || !Array.isArray(assets.assets) || assets.assets.length === 0) return null;
    let closest = null;
    let minD = Infinity;
    for (const a of assets.assets) {
      const point = mapCoordinates(a.latitude ?? a.lat, a.longitude ?? a.lon);
      if (point) {
        const { lat: alat, lon: alon } = point;
        const d = haversineKm(centroid.lat, centroid.lon, alat, alon);
        if (d < minD) {
          minD = d;
          closest = { ...a, distanceKm: d.toFixed(2), lat: alat, lon: alon };
        }
      }
    }
    return closest;
  }, [assets, centroid]);

  // Handle Human Verification initiation (triggers confirmation)
  function handleVerifySubmit(e) {
    e.preventDefault();
    if (verifyBlock || !centroid || verificationConflict || (existingVerification && !editing)) return;
    setVerifSuccessMsg("");
    setVerifErrorMsg("");
    setShowConfirmModal(selectedEventId);
  }

  // Execute confirmed verification submission
  async function executeVerifySubmit() {
    if (verifyBlock || !centroid || verificationConflict || submittingVerif ||
        showConfirmModal !== selectedEventId || (existingVerification && !editing)) return;
    try {
      setSubmittingVerif(true);
      setVerifSuccessMsg("");
      setVerifErrorMsg("");

      const payload = {
        event_id: selectedEventId,
        expected_revision: editing ? editTarget.revision : null,
        label: selectedLabel,
        notes: analystNotes.trim(),
        system_classification_at_review: classificationData?.classification || "UNKNOWN",
        source_context: "AGNIVISION Event Evaluation Station",
        latitude: centroid.lat,
        longitude: centroid.lon,
        features: {
          event_id: selectedEventId,
          observation_count: eventMeta.observation_count,
          persistence_days: eventMeta.persistence_days,
          brightness_avg: brightnessSummary.avg,
          frp_avg: frpSummary.avg,
          risk_score: eventMeta.risk_score,
          risk_level: eventMeta.risk_level,
          state: geoState,
          domain: geoDomain,
          analyst_notes: analystNotes.trim(),
          source: "AGNIVISION Event Evaluation Station"
        },
        mode: dataMode
      };

      await submitVerification(auth.request, payload);
      if (visibleReview.current === reviewScope) {
        cancelEdit();
        setVerifSuccessMsg(`Verification saved for ${selectedEventId}.`);
        setShowConfirmModal(false);
      }
      if (typeof onRefreshVerified === "function") {
        onRefreshVerified();
      }
    } catch (err) {
      if (err instanceof VerificationConflict) {
        if (visibleReview.current === reviewScope) setVerificationConflict(true);
        onRefreshVerified?.();
      }
      if (visibleReview.current === reviewScope) {
        setVerifErrorMsg(`Verification submission failed: ${err.message}`);
        setShowConfirmModal(false);
      }
    } finally {
      if (visibleReview.current) setSubmittingVerif(false);
    }
  }

  return (
    <main className="evaluation-workspace-container" aria-labelledby="eval-title">
      <header className="eval-header">
        <div className="eval-page-heading">
          <div className="eval-page-symbol"><DashboardIcon name="radar" size={23} /></div>
          <div className="eval-header-left">
            <h1 id="eval-title">Event Evaluation</h1>
            <p className="eval-subtitle">Satellite observations, supporting evidence, and analyst review</p>
          </div>
        </div>

        <div className="eval-header-controls">
          <label className="event-selector-label">
            <span>Event catalog</span>
            <select
              value={selectedEventId}
              onChange={(e) => {
                onSelectEvent?.(e.target.value);
              }}
              className="event-dropdown"
              disabled={loadingEvents}
            >
              {!eventsList.some((ev) => ev.event_id === selectedEventId) && (
                <option key={selectedEventId} value={selectedEventId}>
                  {selectedEventId} (Active Selected Event)
                </option>
              )}
              {eventsList.map((ev) => (
                <option key={ev.event_id} value={ev.event_id}>
                  {ev.event_id} ({ev.observation_count} obs · {ev.state || "Unassigned"} · {ev.risk_level})
                </option>
              ))}
            </select>
          </label>

          <div className="eval-page-controls" title={`Catalog Page ${eventCatalogPage} of ${eventCatalogTotalPages} (${catalogTotalEvents.toLocaleString()} total events)`}>
            <button
              type="button"
              className="eval-page-btn"
              onClick={prevEventCatalogPage}
              disabled={!hasPrevEventPage || loadingEvents}
              title="Previous 50 events"
              aria-label="Previous event catalog page"
            >
              ‹
            </button>
            <span className="eval-page-indicator">
              p.{eventCatalogPage}/{eventCatalogTotalPages}
            </span>
            <button
              type="button"
              className="eval-page-btn"
              onClick={nextEventCatalogPage}
              disabled={!hasNextEventPage || loadingEvents}
              title="Next 50 events"
              aria-label="Next event catalog page"
            >
              ›
            </button>
          </div>

          <form onSubmit={handleJumpToEventSubmit} className="eval-jump-form">
            <input
              type="text"
              aria-label="Event ID"
              placeholder="EVT-00XXXX"
              value={jumpInput}
              onChange={(e) => setJumpInput(e.target.value)}
              className="eval-jump-input"
              spellCheck={false}
              autoComplete="off"
            />
            <button type="submit" className="eval-page-btn" disabled={!jumpInput.trim()}>
              Go
            </button>
          </form>

          {onOpenTemporal && (
            <button
              type="button"
              className="jump-temporal-btn"
              onClick={() => onOpenTemporal(selectedEventId)}
              title={`View chronological history for ${selectedEventId} in Temporal Explorer`}
              aria-label={`View history for ${selectedEventId}`}
            >
              <DashboardIcon name="timeline" /> Open in Temporal Explorer
            </button>
          )}
        </div>
        {onOpenBaseline && selectedEventId && (
          <button type="button" className="eval-page-btn" onClick={() => onOpenBaseline(selectedEventId)}>
            Compare with Historical Baseline
          </button>
        )}
      </header>

      {catalogError && <div className="eval-source-message" role="status">
        <span>Event catalog unavailable. You can still enter an event ID.</span>
        <button type="button" className="eval-page-btn" onClick={retryCatalog}>Retry catalog</button>
      </div>}
      {loadingHistory && <div className="eval-loading-bar" role="status">
        <div className="loading-spinner" aria-hidden="true" />
        <span>Loading observation history for {selectedEventId}.</span>
      </div>}
      {historyError && <div className="eval-error-card" role="alert">
        <div><strong>{history.status === "not-found" ? "Event not found" : "Event history unavailable"}</strong><p>{historyError}</p></div>
        {history.status !== "not-found" && <button type="button" className="eval-page-btn" onClick={history.retry}>Retry event history</button>}
      </div>}
      {!historyData && !loadingHistory && !historyError && <p className="eval-empty-state">Choose an event or enter an event ID.</p>}

      {historyData && (
        <>
          <section className="eval-brief" aria-labelledby="eval-event-id">
            <div className="eval-brief-identity">
              <p>{dataMode === "india" ? "All-India dataset" : "Eastern India demo dataset"}</p>
              <h2 id="eval-event-id">{selectedEventId}</h2>
              <span>{geoState === "Unavailable" ? "Location unavailable" : geoState} · {eventMeta.event_type || "Thermal event"}</span>
            </div>
            <dl className="eval-brief-metrics">
              <div><dt>Satellite detections</dt><dd>{observations.length}</dd></div>
              <div><dt>Persistence span</dt><dd>{evaluationMeasure(eventMeta.persistence_days, "days")}</dd></div>
              <div><dt>Peak FRP</dt><dd>{evaluationMeasure(frpSummary.max, "MW")}</dd></div>
              <div><dt>Prototype risk</dt><dd>{evaluationMeasure(eventMeta.risk_score, "/ 100")}</dd></div>
            </dl>
          </section>
          {history.status === "empty" && <p className="eval-source-message" role="status">This event has no recorded observations.</p>}
          <nav className="eval-section-nav" aria-label="Evaluation sections">
            <a href="#eval-overview"><DashboardIcon name="activity" /> Observations</a>
            <a href="#eval-location"><DashboardIcon name="map" /> Location</a>
            <a href="#eval-evidence"><DashboardIcon name="layers" /> Evidence</a>
            <a href="#eval-assessments"><DashboardIcon name="radar" /> Assessments</a>
            <a href="#eval-review"><DashboardIcon name="verify" /> Analyst review</a>
          </nav>
          <section id="eval-overview" className="eval-workstream" aria-labelledby="eval-overview-title" tabIndex={-1}>
            <h2 id="eval-overview-title">Event observations</h2>
          {/* ROW 1: EVENT SUMMARY & GEOGRAPHIC VALIDATION */}
          <div className="eval-grid-two">
            {/* 2. EVENT SUMMARY */}
            <section className="eval-panel">
              <div className="eval-panel-header">
                <h3>
                  <span aria-hidden="true" className="panel-header-icon">📑</span>
                  Event Summary · {eventMeta.event_id}
                </h3>
                <span className="panel-chip">{eventMeta.risk_level ? eventMeta.risk_level + " risk" : "Risk unassessed"}</span>
              </div>

              <div className="eval-data-grid">
                <div className="eval-data-row">
                  <span className="eval-data-label">Entity Classification</span>
                  <strong className="eval-data-value">
                    {eventMeta.event_type || (eventMeta.observation_count === 1 ? "Single Observation Event" : "Thermal Event")}
                  </strong>
                </div>

                <div className="eval-data-row">
                  <span className="eval-data-label">Sequence Status</span>
                  <strong className="eval-data-value highlight">
                    {observations.length === 0 ? "No recorded observations" : observations.length === 1 ? "Single observation" : "Multiple observations"}
                  </strong>
                </div>

                <div className="eval-data-row">
                  <span className="eval-data-label">Discrete Sensor Detections</span>
                  <strong className="eval-data-value">
                    {observations.length} {observations.length === 1 ? "observation" : "observations"}
                  </strong>
                </div>

                <div className="eval-data-row">
                  <span className="eval-data-label">Persistence Span</span>
                  <strong className="eval-data-value">
                    {evaluationMeasure(eventMeta.persistence_days, "days")}
                  </strong>
                </div>

                <div className="eval-data-row">
                  <span className="eval-data-label">First Detected</span>
                  <strong className="eval-data-value mono">{formatIsoDateTime(temporalSummary.first_detected || eventMeta.first_detected)}</strong>
                </div>

                <div className="eval-data-row">
                  <span className="eval-data-label">Last Detected</span>
                  <strong className="eval-data-value mono">{formatIsoDateTime(temporalSummary.last_detected || eventMeta.last_detected)}</strong>
                </div>

                <div className="eval-data-row">
                  <span className="eval-data-label">Spatial Centroid</span>
                  <strong className="eval-data-value mono">
                    {centroidLabel}
                  </strong>
                </div>

                <div className="eval-data-row">
                  <span className="eval-data-label">Spatial Footprint Extent</span>
                  <strong className="eval-data-value mono">
                    {minLat != null && maxLat != null && minLon != null && maxLon != null
                      ? `ΔLat ${(maxLat - minLat).toFixed(3)}° · ΔLon ${(maxLon - minLon).toFixed(3)}°`
                      : "Unavailable"}
                  </strong>
                </div>

                <div className="eval-data-row">
                  <span className="eval-data-label">State Attribution</span>
                  <strong className="eval-data-value">{geoState}</strong>
                </div>

                <div className="eval-data-row">
                  <span className="eval-data-label">Prototype Risk Score</span>
                  <strong className="eval-data-value" style={{ color: riskColor(eventMeta.risk_level) }}>
                    {eventMeta.risk_score !== null && eventMeta.risk_score !== undefined
                      ? `${eventMeta.risk_score} / 100`
                      : "Not calculated"}
                  </strong>
                </div>

                <div className="eval-data-row">
                  <span className="eval-data-label">AI Event Assessment</span>
                  <strong className="eval-data-value" style={{ color: "#a855f7", fontWeight: 700 }}>
                    {assessmentData?.assessment ? assessmentData.assessment.replace(/_/g, " ") : (loadingAssessment ? "Analyzing..." : "Assessment unavailable")}
                  </strong>
                </div>

                <div className="eval-data-row">
                  <span className="eval-data-label">ML Classification</span>
                  <strong className="eval-data-value" style={{ color: "#38bdf8", fontWeight: 700 }}>
                    {mlClass ? (formatClassName(mlClass) + (confidence === null ? "" : " (" + confidence + "%)")) : (loadingMlPrediction || loadingAssessment ? "Predicting..." : "ML classification unavailable")}
                  </strong>
                </div>
              </div>

              <div className="eval-limitation-box">
                <strong>Standard Terminology Compliance:</strong> In accordance with satellite remote sensing standards, this sequence is classified as a <em>Thermal Event</em> representing aggregated VIIRS 375m sensor radiance. It is not designated as a "confirmed fire" without ground verification.
              </div>
            </section>

            {/* 3. GEOGRAPHIC VALIDATION */}
            <section className="eval-panel">
              <div className="eval-panel-header">
                <h3>
                  <span aria-hidden="true" className="panel-header-icon">🌐</span>
                  Geographic Validation
                </h3>
                <span className="panel-chip live">{geoDomain}</span>
              </div>

              <div className="eval-data-grid">
                <div className="eval-data-row">
                  <span className="eval-data-label">Land Cover Domain</span>
                  <strong className="eval-data-value highlight">{geoDomain}</strong>
                </div>

                <div className="eval-data-row">
                  <span className="eval-data-label">Validation Status</span>
                  <strong className="eval-data-value" style={{ color: "#10b981" }}>{geoStatus}</strong>
                </div>

                <div className="eval-data-row">
                  <span className="eval-data-label">State / Union Territory</span>
                  <strong className="eval-data-value">{geoState}</strong>
                </div>

                <div className="eval-data-row">
                  <span className="eval-data-label">District</span>
                  <strong className="eval-data-value">{geoDistrict}</strong>
                </div>

                <div className="eval-data-row">
                  <span className="eval-data-label">City / Settlement</span>
                  <strong className="eval-data-value">{geoCity}</strong>
                </div>

                <div className="eval-data-row">
                  <span className="eval-data-label">Validation Source</span>
                  <strong className="eval-data-value">{geoSource}</strong>
                </div>
              </div>

              <div className="eval-limitation-box">
                <strong>Geographic Integrity Notice:</strong> Land cover domain is strictly verified against NOAA GLOBE 1km land-water models and Natural Earth Admin-1 boundaries. Missing district or city fields are left as <em>Unavailable</em> without heuristic interpolation. Domains such as <code>OFFSHORE_MARINE</code> and <code>INLAND_WATER</code> are preserved verbatim.
              </div>
            </section>
          </div>

          {/* ROW 2: THERMAL EVIDENCE & TEMPORAL / PERSISTENCE */}
          <div className="eval-grid-two">
            {/* 4. THERMAL EVIDENCE */}
            <section className="eval-panel">
              <div className="eval-panel-header">
                <h3>
                  <span aria-hidden="true" className="panel-header-icon">🔥</span>
                  Thermal Evidence (NASA FIRMS VIIRS)
                </h3>
                <span className="panel-chip live">{observations.length} Detections</span>
              </div>

              <div className="thermal-stats-grid">
                <div className="stat-metric-cell">
                  <span className="stat-cell-kicker">BRIGHTNESS MIN</span>
                  <div className="stat-cell-number">{brightnessSummary.min != null ? `${brightnessSummary.min} K` : "—"}</div>
                  <span className="stat-cell-unit">VIIRS T4 (4 µm)</span>
                </div>

                <div className="stat-metric-cell">
                  <span className="stat-cell-kicker">BRIGHTNESS MAX</span>
                  <div className="stat-cell-number" style={{ color: "#f59e0b" }}>
                    {brightnessSummary.max != null ? `${brightnessSummary.max} K` : "—"}
                  </div>
                  <span className="stat-cell-unit">Peak Intensity</span>
                </div>

                <div className="stat-metric-cell">
                  <span className="stat-cell-kicker">BRIGHTNESS AVG</span>
                  <div className="stat-cell-number">{brightnessSummary.avg != null ? `${brightnessSummary.avg} K` : "—"}</div>
                  <span className="stat-cell-unit">Event Mean</span>
                </div>

                <div className="stat-metric-cell">
                  <span className="stat-cell-kicker">FRP MIN</span>
                  <div className="stat-cell-number">{frpSummary.min != null ? `${frpSummary.min} MW` : "—"}</div>
                  <span className="stat-cell-unit">Radiative Power</span>
                </div>

                <div className="stat-metric-cell">
                  <span className="stat-cell-kicker">FRP MAX</span>
                  <div className="stat-cell-number" style={{ color: "#ef4444" }}>
                    {frpSummary.max != null ? `${frpSummary.max} MW` : "—"}
                  </div>
                  <span className="stat-cell-unit">Peak Release</span>
                </div>

                <div className="stat-metric-cell">
                  <span className="stat-cell-kicker">FRP AVG</span>
                  <div className="stat-cell-number">{frpSummary.avg != null ? `${frpSummary.avg} MW` : "—"}</div>
                  <span className="stat-cell-unit">Mean Radiative Power</span>
                </div>
              </div>

              {/* Sparkline time-series trends */}
              <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                <CompactThermalChart observations={observations} metric="brightness" />
                <CompactThermalChart observations={observations} metric="frp" />
              </div>

              <div className="eval-limitation-box">
                <strong>Empirical Observation Only:</strong> Radiance values represent raw sensor measurements from the VIIRS 375m I-bands ($T_4$ mid-infrared at 4µm and $T_5$ thermal infrared at 11µm). No spline smoothing or synthetic interpolated observations have been injected.
              </div>
            </section>

            {/* 5. TEMPORAL / PERSISTENCE ANALYSIS */}
            <section className="eval-panel">
              <div className="eval-panel-header">
                <h3>
                  <span aria-hidden="true" className="panel-header-icon">⏳</span>
                  Temporal / Persistence Analysis
                </h3>
                <span className="panel-chip live">
                  {eventMeta.persistence_days} {eventMeta.persistence_days === 1 ? "Day" : "Days"} Persistence
                </span>
              </div>

              <div className="eval-data-grid">
                <div className="eval-data-row">
                  <span className="eval-data-label">First Sensor Pass</span>
                  <strong className="eval-data-value mono">{formatIsoDateTime(temporalSummary.first_detected || eventMeta.first_detected)}</strong>
                </div>

                <div className="eval-data-row">
                  <span className="eval-data-label">Last Sensor Pass</span>
                  <strong className="eval-data-value mono">{formatIsoDateTime(temporalSummary.last_detected || eventMeta.last_detected)}</strong>
                </div>

                <div className="eval-data-row">
                  <span className="eval-data-label">Active Observation Span</span>
                  <strong className="eval-data-value">
                    {eventMeta.persistence_days} calendar {eventMeta.persistence_days === 1 ? "day" : "days"}
                  </strong>
                </div>

                <div className="eval-data-row">
                  <span className="eval-data-label">Total Sensor Detections</span>
                  <strong className="eval-data-value">
                    {observations.length} discrete {observations.length === 1 ? "observation" : "observations"}
                  </strong>
                </div>
              </div>

              {/* Compact Timeline of Passes */}
              <div className="compact-timeline-container">
                <span className="eval-data-label" style={{ display: "block", marginBottom: "8px" }}>
                  Chronological Revisit Steps ({observations.length} passes)
                </span>
                <div className="compact-timeline-scroll">
                  {observations.slice(0, 18).map((obs, idx) => (
                    <React.Fragment key={`t-node-${idx}`}>
                      <div className="timeline-step-node">
                        <span
                          className="timeline-dot"
                          style={{ backgroundColor: riskColor(obs.risk_level) }}
                        />
                        <span className="timeline-date-label">{formatObservationDate(observationTimestamp(obs))}</span>
                        <span className="timeline-time-label">{formatObservationTime(observationTimestamp(obs))}</span>
                      </div>
                      {idx < Math.min(observations.length - 1, 17) && <div className="timeline-connector" />}
                    </React.Fragment>
                  ))}
                  {observations.length > 18 && (
                    <div className="timeline-step-node" style={{ justifyContent: "center" }}>
                      <span className="timeline-date-label">+{observations.length - 18} more</span>
                    </div>
                  )}
                </div>
              </div>

              <div className="eval-limitation-box">
                <strong>Scientific Revisit Warning:</strong> Multi-day persistence indicates that the satellite detected thermal radiance across repeated orbital overpasses within 3.0 km. <strong>It does NOT establish continuous burning between sensor passes.</strong> Gaps between satellite passes remain unobserved by polar-orbiting sensors.
              </div>
            </section>
          </div>

          </section>
          <section id="eval-location" className="eval-workstream" aria-labelledby="eval-location-title" tabIndex={-1}>
            <h2 id="eval-location-title">Location and infrastructure</h2>
          {/* ROW 3: SPATIAL ANALYSIS & FACILITY CONTEXT */}
          <div className="eval-grid-two">
            {/* 6. SPATIAL ANALYSIS */}
            <section className="eval-panel">
              <div className="eval-panel-header">
                <h3>
                  <span aria-hidden="true" className="panel-header-icon">🗺</span>
                  Spatial Footprint & Extent
                </h3>
                <span className="panel-chip live">3.0 km Spatiotemporal Cluster</span>
              </div>

              <div className="eval-data-grid">
                <div className="eval-data-row">
                  <span className="eval-data-label">Centroid Latitude</span>
                  <strong className="eval-data-value mono">{centroid ? centroid.lat.toFixed(5) + "°" : "Unavailable"}</strong>
                </div>

                <div className="eval-data-row">
                  <span className="eval-data-label">Centroid Longitude</span>
                  <strong className="eval-data-value mono">{centroid ? centroid.lon.toFixed(5) + "°" : "Unavailable"}</strong>
                </div>

                <div className="eval-data-row">
                  <span className="eval-data-label">Bounding Latitude (Min → Max)</span>
                  <strong className="eval-data-value mono">
                    {minLat != null && maxLat != null ? `${minLat.toFixed(4)}° → ${maxLat.toFixed(4)}°` : "—"}
                  </strong>
                </div>

                <div className="eval-data-row">
                  <span className="eval-data-label">Bounding Longitude (Min → Max)</span>
                  <strong className="eval-data-value mono">
                    {minLon != null && maxLon != null ? `${minLon.toFixed(4)}° → ${maxLon.toFixed(4)}°` : "—"}
                  </strong>
                </div>
              </div>

              {/* Embedded Leaflet Map */}
              <div className="spatial-map-wrapper">
                <div className="spatial-map-controls">
                  <button
                    type="button"
                    className={`map-layer-btn ${mapBaseLayer === "standard" ? "active" : ""}`}
                    aria-pressed={mapBaseLayer === "standard"}
                    onClick={() => { setTileFailure(false); setMapBaseLayer("standard"); }}
                  >
                    Standard
                  </button>
                  <button
                    type="button"
                    className={`map-layer-btn ${mapBaseLayer === "satellite" ? "active" : ""}`}
                    aria-pressed={mapBaseLayer === "satellite"}
                    onClick={() => { setTileFailure(false); setMapBaseLayer("satellite"); }}
                  >
                    Satellite
                  </button>
                </div>

                {mapCenter && <MapContainer
                  center={[mapCenter.lat, mapCenter.lon]}
                  zoom={12}
                  style={{ height: "100%", width: "100%", background: "#0b0f19" }}
                  scrollWheelZoom={false}
                >
                  <RecenterMap lat={mapCenter.lat} lon={mapCenter.lon} zoom={12} />

                  {mapBaseLayer === "satellite" ? (
                    <TileLayer
                      attribution="&copy; Esri, Maxar, Earthstar Geographics"
                      url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
                      maxZoom={18}
                      eventHandlers={{ loading: () => setTileFailure(false), tileerror: () => setTileFailure(true) }}
                    />
                  ) : (
                    <TileLayer
                      attribution="&copy; OpenStreetMap contributors"
                      url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                      maxZoom={18}
                      eventHandlers={{ loading: () => setTileFailure(false), tileerror: () => setTileFailure(true) }}
                    />
                  )}

                  {/* Bounding extent rectangle */}
                  {hasBoundingBox && (
                    <Rectangle
                      bounds={[
                        [minLat, minLon],
                        [maxLat, maxLon]
                      ]}
                      pathOptions={{
                        color: "#3b82f6",
                        weight: 1.5,
                        dashArray: "4 4",
                        fillColor: "#3b82f6",
                        fillOpacity: 0.08
                      }}
                    />
                  )}

                  {centroid && <CircleMarker
                    center={[centroid.lat, centroid.lon]}
                    radius={8}
                    pathOptions={{
                      color: "#ffffff",
                      fillColor: "#3b82f6",
                      fillOpacity: 1,
                      weight: 2
                    }}
                  >
                    <Popup>
                      <strong>Event Centroid · {eventMeta.event_id}</strong>
                      <div>{centroidLabel}</div>
                    </Popup>
                  </CircleMarker>}

                  {/* Observations */}
                  {mappedObservations.map(({ observation: obs, index: idx, point }) => {
                    return (
                      <CircleMarker
                        key={`map-obs-${idx}`}
                        center={[point.lat, point.lon]}
                        radius={5}
                        pathOptions={{
                          color: "#ffffff",
                          fillColor: riskColor(obs.risk_level),
                          fillOpacity: 0.85,
                          weight: 1
                        }}
                      >
                        <Popup>
                          <strong>Obs #{idx + 1}</strong>
                          <div>Time: {formatDateTimeLabel(obs)}</div>
                          <div>FRP: {evaluationMeasure(obs.frp, "MW")}</div>
                        </Popup>
                      </CircleMarker>
                    );
                  })}
                </MapContainer>}
                {!mapCenter && <p className="eval-map-message" role="status">No confirmed event or observation coordinates are available.</p>}
              </div>
              {tileFailure && mapCenter && <p className="eval-muted" role="status">Basemap tiles could not load. Observation coordinates remain available.</p>}

              <div className="eval-limitation-box">
                <strong>Spatial Geometry Resolution:</strong> VIIRS 375m pixels have an ellipsoidal ground footprint that expands toward the scan edge. Sub-pixel thermal sources within the footprint are localized to the pixel center coordinate.
              </div>
            </section>

            {/* 7. FACILITY / INFRASTRUCTURE CONTEXT */}
            <section className="eval-panel">
              <div className="eval-panel-header">
                <h3>
                  <span aria-hidden="true" className="panel-header-icon">🏭</span>
                  Infrastructure & Facility Context (OSM 5km)
                </h3>
                <span className="panel-chip">{assets?.fallback ? "OSM offline index" : "OpenStreetMap"}</span>
              </div>

              {loadingAssets && (
                <div style={{ display: "flex", alignItems: "center", gap: "10px", fontSize: "12px", color: "#94a3b8" }}>
                  <div className="loading-spinner" style={{ width: "14px", height: "14px" }} />
                  <span>Scanning OpenStreetMap infrastructure within 5 km radius...</span>
                </div>
              )}

              {assetError && <p className="eval-muted" role="status">{assetError} <button className="eval-page-btn" type="button" onClick={retryAssets}>Retry infrastructure</button></p>}
              {!centroid && <p className="eval-muted">Facility search requires a confirmed centroid.</p>}
              {assets?.fallback && <p className="eval-muted">Offline OpenStreetMap industrial index. Other infrastructure categories are unavailable.</p>}
              {assets?.refreshing && <p className="eval-muted">Showing cached infrastructure while a refresh runs.</p>}
              {/* Infrastructure counts */}
              <div className="facility-counts-grid">
                <div className="facility-count-box">
                  <span aria-hidden="true" className="facility-count-icon">🏭</span>
                  <div className="facility-count-meta">
                    <span className="facility-count-num">{evaluationMeasure(evaluationAssetCount(assets, "industrial"))}</span>
                    <span className="facility-count-title">Industrial</span>
                  </div>
                </div>

                <div className="facility-count-box">
                  <span aria-hidden="true" className="facility-count-icon">⚡</span>
                  <div className="facility-count-meta">
                    <span className="facility-count-num">{evaluationMeasure(evaluationAssetCount(assets, "power"))}</span>
                    <span className="facility-count-title">Power Grid</span>
                  </div>
                </div>

                <div className="facility-count-box">
                  <span aria-hidden="true" className="facility-count-icon">🏢</span>
                  <div className="facility-count-meta">
                    <span className="facility-count-num">{evaluationMeasure(evaluationAssetCount(assets, "buildings"))}</span>
                    <span className="facility-count-title">Buildings</span>
                  </div>
                </div>

                <div className="facility-count-box">
                  <span aria-hidden="true" className="facility-count-icon">🏥</span>
                  <div className="facility-count-meta">
                    <span className="facility-count-num">{evaluationMeasure(evaluationAssetCount(assets, "hospitals"))}</span>
                    <span className="facility-count-title">Hospitals</span>
                  </div>
                </div>

                <div className="facility-count-box">
                  <span aria-hidden="true" className="facility-count-icon">🏫</span>
                  <div className="facility-count-meta">
                    <span className="facility-count-num">{evaluationMeasure(evaluationAssetCount(assets, "schools"))}</span>
                    <span className="facility-count-title">Schools</span>
                  </div>
                </div>

                <div className="facility-count-box">
                  <span aria-hidden="true" className="facility-count-icon">🛣</span>
                  <div className="facility-count-meta">
                    <span className="facility-count-num">{evaluationMeasure(evaluationAssetCount(assets, "roads"))}</span>
                    <span className="facility-count-title">Highways</span>
                  </div>
                </div>
              </div>

              {/* Nearest facility detection */}
              <div className="nearest-facility-card">
                <span className="eval-data-label">Nearest mapped infrastructure</span>
                {nearestFacility ? (
                  <div>
                    <strong style={{ color: "#f8fafc", fontSize: "13px" }}>
                      {nearestFacility.name || nearestFacility.tags?.name || `${nearestFacility.type || "Facility"}`}
                    </strong>
                    <div style={{ fontSize: "12px", color: "#94a3b8", marginTop: "3px" }}>
                      Type: <span style={{ textTransform: "capitalize" }}>{nearestFacility.type}</span> · Distance: <strong>{nearestFacility.distanceKm} km</strong> from centroid
                    </div>
                  </div>
                ) : (
                  <div style={{ fontSize: "12px", color: "#64748b" }}>
                    {loadingAssets ? "Awaiting the infrastructure query." : !assets
                      ? "Facility proximity is unavailable." : assets.fallback
                        ? "The offline index returned no inspectable industrial locations." : "No mapped infrastructure was returned within 5 km."}
                  </div>
                )}
              </div>

              <div className="eval-limitation-box">
                <strong>Contextual Evidence Only:</strong> Spatial proximity to industrial plants, power stations, or roadways provides situational context. <strong>It does NOT establish thermal source causation.</strong> Nearby facilities cannot be concluded as the source without ground inspection.
              </div>
            </section>
          </div>

          </section>
          <section id="eval-evidence" className="eval-workstream" aria-labelledby="eval-evidence-title" tabIndex={-1}>
            <h2 id="eval-evidence-title">Evidence and historical comparison</h2>
          {/* ROW 4: HISTORICAL BASELINE & EVIDENCE PROFILE */}
          <div className="eval-grid-two">
            {/* 8. HISTORICAL BASELINE & ANOMALY ANALYSIS (STEP 6) */}
            <section className="eval-panel" id="eval-section-baseline">
              {(() => {
                const interpCode = anomalyData?.interpretation;
                const badgeClass =
                  interpCode === "WITHIN_BASELINE" ? "badge-within-baseline" :
                  interpCode === "ELEVATED" ? "badge-elevated" :
                  interpCode === "HIGHLY_ELEVATED" ? "badge-highly-elevated" :
                  interpCode === "BELOW_BASELINE" ? "badge-below-baseline" :
                  "badge-insufficient-baseline";

                const interpLabel =
                  interpCode === "WITHIN_BASELINE" ? "Within Historical Baseline" :
                  interpCode === "ELEVATED" ? "Elevated Above Baseline" :
                  interpCode === "HIGHLY_ELEVATED" ? "Highly Elevated Above Baseline" :
                  interpCode === "BELOW_BASELINE" ? "Below Historical Baseline" :
                  interpCode === "INSUFFICIENT_BASELINE" ? "Insufficient Baseline Data" :
                  interpCode;

                const curM = anomalyData?.current_metrics || {};
                const baseM = anomalyData?.baseline_metrics || {};
                const comp = anomalyData?.comparisons || {};
                const stdDev = anomalyData?.standardized_deviation || {};
                const referencePeriod = anomalyData?.historical_reference_period ?? baselineSummary?.period;

                return (
                  <>
                    <div className="eval-panel-header">
                      <h3>
                        <span aria-hidden="true" className="panel-header-icon">📊</span>
                        Historical Baseline & Anomaly Analysis
                      </h3>
                      {anomalyData && !baselineError ? (
                        <span className={`panel-chip live ${badgeClass}`}>
                          {interpLabel}
                        </span>
                      ) : baselineSummary ? (
                        <span className="panel-chip live">Historical Reference Data</span>
                      ) : (
                        <span className="panel-chip">Reference Baseline</span>
                      )}
                    </div>

                    {(loadingBaseline || (loadingAnomaly && !baselineError)) && (
                      <div className="eval-loading-bar" style={{ margin: "14px 0" }}>
                        <div className="loading-spinner" aria-hidden="true" />
                        <span>Comparing event metrics against NASA FIRMS historical baseline...</span>
                      </div>
                    )}

                    {!loadingBaseline && (baselineError || (!loadingAnomaly && anomalyError)) && (
                      <div className="eval-source-status">
                        <BaselineUnavailable className="baseline-unavailable-box" reason={baselineError || anomalyError} />
                        <button type="button" className="eval-page-btn" onClick={baselineError ? retryBaseline : retryAnomaly}>Retry comparison</button>
                      </div>
                    )}

                    {anomalyData && !baselineError && !loadingBaseline && !loadingAnomaly && (
                      <div className="anomaly-analysis-content">
                        {/* Status Banner */}
                        <div className={`anomaly-summary-banner ${badgeClass}`}>
                          <div className="anomaly-banner-header">
                            <span className="anomaly-banner-title">
                              {interpLabel}
                            </span>
                            <div className="anomaly-banner-badges">
                              {anomalyData.is_fallback ? (
                                <span className="baseline-scope-tag fallback" title="No historical detections in local 0.1° cell; regional baseline used">
                                  Regional reference{baselineSummary?.monitoring_region?.name ? " · " + baselineSummary.monitoring_region.name : ""}
                                </span>
                              ) : (
                                <span className="baseline-scope-tag cell" title={`0.1° cell centered at ${anomalyData.grid_cell?.cell_id}`}>
                                  0.1° Spatial Grid ({anomalyData.grid_cell?.cell_id}) · {anomalyData.grid_cell?.observation_count} historical detections
                                </span>
                              )}
                              <span className="baseline-scope-tag period">
                                {referencePeriod?.start && referencePeriod.end ? formatShortDate(referencePeriod.start) + " – " + formatShortDate(referencePeriod.end) : "Reference period unavailable"}
                              </span>
                            </div>
                          </div>
                          <p className="anomaly-summary-desc">
                            {anomalyData.interpretation_summary}
                          </p>
                        </div>

                        {/* Comparison Table */}
                        <div className="anomaly-table-wrapper" role="region" aria-label="Historical comparison table" tabIndex={0}>
                          <table className="anomaly-comparison-table">
                            <thead>
                              <tr>
                                <th scope="col">Metric</th>
                                <th scope="col">Current Event ({selectedEventId})</th>
                                <th scope="col">Historical Baseline (reference period)</th>
                                <th scope="col">Variance (Δ)</th>
                                <th scope="col">Standardized (z)</th>
                              </tr>
                            </thead>
                            <tbody>
                              <tr>
                                <td><strong>Mean Brightness (T4)</strong></td>
                                <td>{curM.mean_brightness != null ? `${curM.mean_brightness} K` : "—"}</td>
                                <td>
                                  {baseM.mean_brightness != null
                                    ? `${baseM.mean_brightness} K (±${stdDev.historical_brightness_std ?? "—"})`
                                    : "—"}
                                </td>
                                <td className={comp.brightness_percent_difference > 0 ? "anomaly-diff-positive" : comp.brightness_percent_difference < 0 ? "anomaly-diff-negative" : ""}>
                                  {comp.brightness_difference != null
                                    ? `${comp.brightness_difference > 0 ? "+" : ""}${comp.brightness_difference} K (${comp.brightness_percent_difference > 0 ? "+" : ""}${comp.brightness_percent_difference}%)`
                                    : "—"}
                                </td>
                                <td>
                                  <span className="anomaly-z-tag">
                                    {stdDev.brightness_z_score != null
                                      ? `${stdDev.brightness_z_score > 0 ? "+" : ""}${stdDev.brightness_z_score}σ`
                                      : "Unavailable"}
                                  </span>
                                </td>
                              </tr>

                              <tr>
                                <td><strong>Max Brightness (T4)</strong></td>
                                <td>{curM.max_brightness != null ? `${curM.max_brightness} K` : "—"}</td>
                                <td>{baseM.max_brightness != null ? `${baseM.max_brightness} K` : "—"}</td>
                                <td className={curM.max_brightness == null || baseM.max_brightness == null ? undefined : curM.max_brightness > baseM.max_brightness ? "anomaly-diff-positive" : curM.max_brightness < baseM.max_brightness ? "anomaly-diff-negative" : undefined}>
                                  {curM.max_brightness != null && baseM.max_brightness != null
                                    ? `${((curM.max_brightness - baseM.max_brightness) > 0 ? "+" : "")}${(curM.max_brightness - baseM.max_brightness).toFixed(2)} K`
                                    : "—"}
                                </td>
                                <td style={{ color: "#64748b" }}>—</td>
                              </tr>

                              <tr>
                                <td><strong>Mean Fire Radiative Power (FRP)</strong></td>
                                <td>{curM.mean_frp != null ? `${curM.mean_frp} MW` : "—"}</td>
                                <td>
                                  {baseM.mean_frp != null
                                    ? `${baseM.mean_frp} MW (±${stdDev.historical_frp_std ?? "—"})`
                                    : "—"}
                                </td>
                                <td className={comp.frp_percent_difference > 0 ? "anomaly-diff-positive" : comp.frp_percent_difference < 0 ? "anomaly-diff-negative" : ""}>
                                  {comp.frp_difference != null
                                    ? `${comp.frp_difference > 0 ? "+" : ""}${comp.frp_difference} MW (${comp.frp_percent_difference > 0 ? "+" : ""}${comp.frp_percent_difference}%)`
                                    : "—"}
                                </td>
                                <td>
                                  <span className="anomaly-z-tag">
                                    {stdDev.frp_z_score != null
                                      ? `${stdDev.frp_z_score > 0 ? "+" : ""}${stdDev.frp_z_score}σ`
                                      : "Unavailable"}
                                  </span>
                                </td>
                              </tr>

                              <tr>
                                <td><strong>Max Fire Radiative Power (FRP)</strong></td>
                                <td>{curM.max_frp != null ? `${curM.max_frp} MW` : "—"}</td>
                                <td>{baseM.max_frp != null ? `${baseM.max_frp} MW` : "—"}</td>
                                <td className={curM.max_frp == null || baseM.max_frp == null ? undefined : curM.max_frp > baseM.max_frp ? "anomaly-diff-positive" : curM.max_frp < baseM.max_frp ? "anomaly-diff-negative" : undefined}>
                                  {curM.max_frp != null && baseM.max_frp != null
                                    ? `${((curM.max_frp - baseM.max_frp) > 0 ? "+" : "")}${(curM.max_frp - baseM.max_frp).toFixed(2)} MW`
                                    : "—"}
                                </td>
                                <td style={{ color: "#64748b" }}>—</td>
                              </tr>

                              <tr>
                                <td><strong>Observation Activity</strong></td>
                                <td>{curM.observation_count} obs ({curM.observation_days} active days / {curM.persistence_days}d)</td>
                                <td>{baseM.observation_count} obs (reference period)</td>
                                <td>Ratio: <strong>{comp.observation_activity_ratio != null ? `${comp.observation_activity_ratio}x` : "—"}</strong></td>
                                <td>
                                  <span className="baseline-spec-tag" style={{ fontSize: "10px" }}>
                                    {comp.observation_activity_ratio == null ? "Unavailable" : comp.observation_activity_ratio > 1.5 ? "ELEVATED_ACTIVITY" : comp.observation_activity_ratio < 0.5 ? "LOW_ACTIVITY" : "NORMAL_FREQUENCY"}
                                  </span>
                                </td>
                              </tr>
                            </tbody>
                          </table>
                        </div>

                        <div className="anomaly-visual-bars">
                          <EvaluationGauge title="Mean brightness" unit="K" current={curM.mean_brightness}
                            reference={baseM.mean_brightness} deviation={stdDev.historical_brightness_std} />
                          <EvaluationGauge title="Mean fire radiative power" unit="MW" current={curM.mean_frp}
                            reference={baseM.mean_frp} deviation={stdDev.historical_frp_std} />
                        </div>

                        {/* Scientific Limitations & Provenance Note */}
                        <div className="eval-limitation-box">
                          <strong>Rule-Based Anomaly Assessment:</strong> Statistical comparison does not indicate physical cause, ignition source, or confirm land-use classification. Differences reflect sensor-observed radiance flux relative to historical detection patterns.
                        </div>
                      </div>
                    )}
                  </>
                );
              })()}
            </section>

            {/* 9. EVIDENCE PROFILE & FUSION (STEP 7) */}
            <section className="eval-panel" id="eval-section-evidence">
              <div className="eval-panel-header">
                <h3>
                  <span aria-hidden="true" className="panel-header-icon">📋</span>
                  Evidence Profile & Fusion
                </h3>
                {evidenceData ? (
                  <span className="panel-chip live">
                    {evidenceData.summary?.overall_status || "Evidence Available"} (7 Dimensions)
                  </span>
                ) : (
                  <span className="panel-chip">7 Evaluation Dimensions</span>
                )}
              </div>

              {loadingEvidence && (
                <div className="eval-loading-bar" style={{ margin: "14px 0" }}>
                  <div className="loading-spinner" aria-hidden="true" />
                  <span>Synthesizing multi-source evidence profile...</span>
                </div>
              )}

              {evidenceError && !loadingEvidence && !evidenceData && (
                <div className="eval-error-card" style={{ padding: "10px 14px", margin: "12px 0" }}>
                  <span>⚠</span> {evidenceError} <button type="button" className="eval-page-btn" onClick={retryEvidence}>Retry evidence</button>
                </div>
              )}

              {evidenceData && !loadingEvidence && (
                <>
                  {/* Compact 6 Evidence Dimension Cards */}
                  <div className="evidence-cards-grid">
                    {/* 1. Thermal Evidence */}
                    <div className="evidence-card">
                      <div className="evidence-card-header">
                        <span className="evidence-card-title">Thermal Radiance</span>
                        <span className={`evidence-card-badge strength-${evidenceData.thermal?.strength?.toLowerCase() || "unavailable"}`}>
                          {evidenceData.thermal?.strength || "UNAVAILABLE"}
                        </span>
                      </div>
                      <div className="evidence-card-body">
                        <span className="evidence-card-metric">
                          {evidenceData.thermal?.observation_count} FIRMS detections
                        </span>
                        <span className="evidence-card-sub">
                          Mean $T_4$: <strong>{evidenceData.thermal?.brightness?.mean ?? "—"} K</strong> (Max: {evidenceData.thermal?.brightness?.max ?? "—"} K)
                        </span>
                        <span className="evidence-card-sub">
                          Mean FRP: <strong>{evidenceData.thermal?.frp?.mean ?? "—"} MW</strong> (Max: {evidenceData.thermal?.frp?.max ?? "—"} MW)
                        </span>
                      </div>
                    </div>

                    {/* 2. Temporal Persistence */}
                    <div className="evidence-card">
                      <div className="evidence-card-header">
                        <span className="evidence-card-title">Temporal Persistence</span>
                        <span className={`evidence-card-badge strength-${evidenceData.temporal?.strength?.toLowerCase() || "unavailable"}`}>
                          {evidenceData.temporal?.strength || "UNAVAILABLE"}
                        </span>
                      </div>
                      <div className="evidence-card-body">
                        <span className="evidence-card-metric">
                          {evidenceData.temporal?.distinct_observation_days} active calendar days
                        </span>
                        <span className="evidence-card-sub">
                          Persistence: <strong>{evidenceData.temporal?.persistence_days} days</strong> ({evidenceData.temporal?.duration_hours}h span)
                        </span>
                        <span className="evidence-card-sub">
                          {formatShortDate(evidenceData.temporal?.first_detected)} → {formatShortDate(evidenceData.temporal?.last_detected)}
                        </span>
                      </div>
                    </div>

                    {/* 3. Historical Baseline */}
                    <div className="evidence-card">
                      <div className="evidence-card-header">
                        <span className="evidence-card-title">Historical Baseline</span>
                        <span className={`evidence-card-badge ${
                          evidenceData.historical?.anomaly_status === "WITHIN_BASELINE" ? "strength-strong" :
                          evidenceData.historical?.anomaly_status === "ELEVATED" ? "strength-moderate" :
                          evidenceData.historical?.anomaly_status === "HIGHLY_ELEVATED" ? "strength-limited" :
                          "strength-unavailable"
                        }`}>
                          {evidenceData.historical?.anomaly_status || "UNAVAILABLE"}
                        </span>
                      </div>
                      {evidenceData.historical?.status === "AVAILABLE" && !baselineError ? (
                        <div className="evidence-card-body">
                          <span className="evidence-card-metric">
                            {evidenceData.historical?.grid_cell || "Regional"} ({evidenceData.historical?.cell_observation_count} hist. obs)
                          </span>
                          <span className="evidence-card-sub">
                            Δ Brightness: <strong>{evidenceData.historical?.brightness_percent_difference != null ? `${evidenceData.historical.brightness_percent_difference > 0 ? "+" : ""}${evidenceData.historical.brightness_percent_difference}%` : "—"}</strong>
                          </span>
                          <span className="evidence-card-sub">
                            $z$-score: {evidenceData.historical?.brightness_z_score != null ? `${evidenceData.historical.brightness_z_score > 0 ? "+" : ""}${evidenceData.historical.brightness_z_score}σ` : "Unavailable"}
                          </span>
                        </div>
                      ) : (
                        <div className="evidence-card-body">
                          <span className="evidence-card-sub">{baselineError || "Historical baseline comparison unavailable."}</span>
                        </div>
                      )}
                    </div>

                    {/* 4. Geographic Validation */}
                    <div className="evidence-card">
                      <div className="evidence-card-header">
                        <span className="evidence-card-title">Geographic Validation</span>
                        <span className="evidence-card-badge strength-strong">
                          {evidenceData.geographic?.status || "Unavailable"}
                        </span>
                      </div>
                      <div className="evidence-card-body">
                        <span className="evidence-card-metric">
                          {evidenceData.geographic?.land_water_class || "Unavailable"}
                        </span>
                        <span className="evidence-card-sub">
                          State: <strong>{evidenceData.geographic?.state || geoState}</strong>
                        </span>
                        <span className="evidence-card-sub">
                          District: {evidenceData.geographic?.district || "Unassigned"}
                        </span>
                      </div>
                    </div>

                    {/* 5. Spatial Evidence */}
                    <div className="evidence-card">
                      <div className="evidence-card-header">
                        <span className="evidence-card-title">Spatial Extent</span>
                        <span className={`evidence-card-badge strength-${evidenceData.spatial?.strength?.toLowerCase() || "unavailable"}`}>
                          {evidenceData.spatial?.strength || "UNAVAILABLE"}
                        </span>
                      </div>
                      <div className="evidence-card-body">
                        <span className="evidence-card-metric">
                          {evaluationMeasure(evidenceData.spatial?.observed_footprint?.approximate_area_km2, "km²")} footprint
                        </span>
                        <span className="evidence-card-sub">
                          Centroid: <strong>{evidenceData.spatial?.centroid?.latitude}°, {evidenceData.spatial?.centroid?.longitude}°</strong>
                        </span>
                        <span className="evidence-card-sub">
                          Max Dispersion: {evidenceData.spatial?.spatial_dispersion_km} km
                        </span>
                      </div>
                    </div>

                    {/* 6. Facility Context */}
                    <div className="evidence-card">
                      <div className="evidence-card-header">
                        <span className="evidence-card-title">Facility Context</span>
                        <span className={`evidence-card-badge ${
                          evidenceData.facility_context?.status === "PRESENT" ? "strength-moderate" :
                          evidenceData.facility_context?.status === "NOT_IDENTIFIED" ? "strength-unavailable" :
                          "strength-limited"
                        }`}>
                          {evidenceData.facility_context?.status || "UNAVAILABLE"}
                        </span>
                      </div>
                      <div className="evidence-card-body">
                        <span className="evidence-card-metric">
                          {evidenceData.facility_context?.status === "UNAVAILABLE" ? "Facility counts unavailable" : evaluationMeasure(evidenceData.facility_context?.facilities_count, "facilities within 5 km")}
                        </span>
                        <span className="evidence-card-sub">
                          Industrial: <strong>{evaluationMeasure(evidenceData.facility_context?.status === "UNAVAILABLE" ? null : evidenceData.facility_context?.industrial_count)}</strong> · Power: <strong>{evaluationMeasure(evidenceData.facility_context?.status === "UNAVAILABLE" ? null : evidenceData.facility_context?.power_count)}</strong>
                        </span>
                        <span className="evidence-card-caveat">
                          {evidenceData.facility_context?.contextual_caveat || "Contextual only; proximity does not establish causation."}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Contradictory / Constraining Evidence Alert */}
                  {evidenceData.contradictions && evidenceData.contradictions.length > 0 ? (
                    <div className="contradictions-box">
                      <div className="contradictions-title">
                        <span>⚠</span> Contradictory / Constraining Evidence Detected ({evidenceData.contradictions.length})
                      </div>
                      <ul className="contradictions-list">
                        {evidenceData.contradictions.map((c, idx) => (
                          <li key={`contra-${idx}`}>{c}</li>
                        ))}
                      </ul>
                    </div>
                  ) : (
                    <div className="contradictions-box clean">
                      <div className="contradictions-title" style={{ color: "#34d399", margin: 0 }}>
                        <span>✓</span> No contradictions reported by the evidence service.
                      </div>
                    </div>
                  )}

                  {/* Data Quality & Limitations Grid */}
                  <div className="data-quality-grid">
                    <div className="dq-column-card">
                      <span className="dq-column-title">
                        <span>✓</span> Available Evidence Sources ({evidenceData.data_quality?.available_evidence?.length || 0})
                      </span>
                      <ul className="dq-column-list">
                        {evidenceData.data_quality?.available_evidence?.map((item, idx) => (
                          <li key={`avail-${idx}`}>
                            <span className="dq-icon-check">✓</span>
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <div className="dq-column-card">
                      <span className="dq-column-title">
                        <span>•</span> Unavailable / Missing Sources ({evidenceData.data_quality?.missing_evidence?.length || 0})
                      </span>
                      <ul className="dq-column-list">
                        {evidenceData.data_quality?.missing_evidence?.map((item, idx) => (
                          <li key={`miss-${idx}`}>
                            <span className="dq-icon-missing">•</span>
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <div className="dq-column-card">
                      <span className="dq-column-title">
                        <span>ℹ</span> Methodological Limitations ({evidenceData.data_quality?.limitations?.length || 0})
                      </span>
                      <ul className="dq-column-list">
                        {evidenceData.data_quality?.limitations?.map((item, idx) => (
                          <li key={`lim-${idx}`}>
                            <span className="dq-icon-info">ℹ</span>
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                </>
              )}

              <details className="eval-disclosure">
                <summary>Evidence sources and limitations</summary>
                <div className="source-matrix-scroll" role="region" aria-label="Evidence sources table" tabIndex={0}>
                <table className="evidence-matrix-table">
                  <thead>
                    <tr>
                      <th scope="col">Dimension</th>
                      <th scope="col">Status</th>
                      <th scope="col">Source</th>
                      <th scope="col">Observed Evidence</th>
                      <th scope="col">Interpretation Limitation</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td><span className="evidence-cat-tag">THERMAL</span></td>
                      <td><EvidenceStatus available={readTemporalNumber(brightnessSummary.avg) !== null || readTemporalNumber(frpSummary.avg) !== null} /></td>
                      <td>NASA FIRMS VIIRS</td>
                      <td>Brightness ({brightnessSummary.avg || "—"} K) · FRP ({frpSummary.avg || "—"} MW)</td>
                      <td><span className="limitation-text">Thermal radiance alone cannot verify physical flame vs. industrial stack.</span></td>
                    </tr>
                    <tr>
                      <td><span className="evidence-cat-tag">TEMPORAL</span></td>
                      <td><EvidenceStatus available={observations.some((item) => observationTimestamp(item) !== null)} /></td>
                      <td>FIRMS Revisit Passes</td>
                      <td>{eventMeta.persistence_days} days span · {observations.length} discrete satellite passes</td>
                      <td><span className="limitation-text">Polar-orbiting passes do not prove continuous burning between visits.</span></td>
                    </tr>
                    <tr>
                      <td><span className="evidence-cat-tag">GEOGRAPHIC</span></td>
                      <td><EvidenceStatus available={geoDomain !== "Unavailable"} /></td>
                      <td>NOAA GLOBE / Admin-1</td>
                      <td>Domain: {geoDomain} · State: {geoState}</td>
                      <td><span className="limitation-text">Coarse 1km mask does not identify micro-scale agricultural land plots.</span></td>
                    </tr>
                    <tr>
                      <td><span className="evidence-cat-tag">SPATIAL</span></td>
                      <td><EvidenceStatus available={Boolean(centroid)} /></td>
                      <td>VIIRS 375m Geolocation</td>
                      <td>Centroid ({centroidLabel})</td>
                      <td><span className="limitation-text">375m pixel footprint allows sub-pixel spatial displacement.</span></td>
                    </tr>
                    <tr>
                      <td><span className="evidence-cat-tag">FACILITY CONTEXT</span></td>
                      <td><EvidenceStatus available={Boolean(assets)} limited={Boolean(assets?.fallback)} /></td>
                      <td>OpenStreetMap / Overpass</td>
                      <td>{evaluationMeasure(evaluationAssetCount(assets, "industrial"))} industrial · {evaluationMeasure(evaluationAssetCount(assets, "power"))} power within 5 km</td>
                      <td><span className="limitation-text">Physical proximity indicates contextual presence, not emission causation.</span></td>
                    </tr>
                    <tr>
                      <td><span className="evidence-cat-tag">RISK HEURISTIC</span></td>
                      <td><EvidenceStatus available={readTemporalNumber(eventMeta.risk_score) !== null} /></td>
                      <td>AGNIVISION Engine</td>
                      <td>Prototype score {evaluationMeasure(eventMeta.risk_score, "/ 100")}{eventMeta.risk_level ? " · " + eventMeta.risk_level : ""}</td>
                      <td><span className="limitation-text">Deterministic rule-based formula; not an empirical or ML prediction.</span></td>
                    </tr>
                    <tr>
                      <td><span className="evidence-cat-tag">HISTORICAL ANOMALY</span></td>
                      <td><span className={`avail-pill ${anomalyData && !baselineError ? "yes" : "no"}`}>{anomalyData && !baselineError ? "Available" : "Unavailable"}</span></td>
                      <td>NASA FIRMS VIIRS_NOAA20_SP</td>
                      <td>
                        {anomalyData && !baselineError ? (
                          <>
                            {anomalyData.interpretation === "WITHIN_BASELINE" ? "Within Baseline" : anomalyData.interpretation} · Δ Brightness: {anomalyData.comparisons?.brightness_percent_difference > 0 ? "+" : ""}{anomalyData.comparisons?.brightness_percent_difference}% (z={anomalyData.standardized_deviation?.brightness_z_score != null ? `${anomalyData.standardized_deviation.brightness_z_score}σ` : "n<3"}) · Δ FRP: {anomalyData.comparisons?.frp_percent_difference > 0 ? "+" : ""}{anomalyData.comparisons?.frp_percent_difference}%
                          </>
                        ) : (
                          "Historical baseline comparison unavailable"
                        )}
                      </td>
                      <td><span className="limitation-text">Statistical comparison against the reported reference period; does not prove cause or combustion type.</span></td>
                    </tr>
                  </tbody>
                </table>
                </div>
              </details>
            </section>
          </div>

          </section>
          <section id="eval-assessments" className="eval-workstream" aria-labelledby="eval-assessments-title" tabIndex={-1}>
            <h2 id="eval-assessments-title">Automated assessments</h2>
          {/* ROW 5: AI INTELLIGENCE — RANDOM FOREST CLASSIFICATION & MULTI-SOURCE ASSESSMENT */}
          <section className="eval-panel ai-intelligence-panel" id="ai-assessment-panel">
            <div className="eval-panel-header" id="ai-ml-panel">
              <h3>
                <span aria-hidden="true" className="panel-header-icon">🤖</span>
                AI Intelligence — Random Forest Classification
              </h3>
              <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
                <div style={{ display: "inline-flex", background: "rgba(15, 23, 42, 0.7)", borderRadius: "5px", padding: "2px", border: "1px solid rgba(148, 163, 184, 0.25)" }}>
                  <button
                    type="button"
                    aria-pressed={selectedMlVersion === "v2"}
                    onClick={() => setSelectedMlVersion("v2")}
                    style={{
                      padding: "2px 8px",
                      fontSize: "10.5px",
                      fontWeight: 600,
                      borderRadius: "3px",
                      border: "none",
                      cursor: "pointer",
                      background: selectedMlVersion === "v2" ? "#3b82f6" : "transparent",
                      color: selectedMlVersion === "v2" ? "#ffffff" : "#94a3b8"
                    }}
                    title="Random Forest V2 (4 Physical Source Classes)"
                  >
                    V2 (4 Classes)
                  </button>
                  <button
                    type="button"
                    aria-pressed={selectedMlVersion === "v3"}
                    onClick={() => setSelectedMlVersion("v3")}
                    style={{
                      padding: "2px 8px",
                      fontSize: "10.5px",
                      fontWeight: 600,
                      borderRadius: "3px",
                      border: "none",
                      cursor: "pointer",
                      background: selectedMlVersion === "v3" ? "#8b5cf6" : "transparent",
                      color: selectedMlVersion === "v3" ? "#ffffff" : "#94a3b8"
                    }}
                    title="Random Forest V3 (6 Operational Classes)"
                  >
                    V3 (6 Classes)
                  </button>
                </div>
                <span className="panel-chip live">
                  {isV3Model ? "RANDOM FOREST · V3 · 28 FEATURES · 6 CLASSES" : "RANDOM FOREST · V2 · 28 FEATURES"}
                </span>

              </div>
            </div>

            <p className="eval-source-message" role="status">
              <span>Configured model: {isV3Model ? "V3" : "V2"}. {modelStatus} {mlPredictionError}</span>
              {mlSource && !exactPrediction && <span>Showing the selected model's prediction from event history.</span>}
              {mlPredictionError && <button type="button" className="eval-page-btn" onClick={retryPrediction}>Retry model</button>}
            </p>
            {assessmentError && <p className="eval-source-message" role="status">
              <span>Operational assessment unavailable. {assessmentError}</span>
              <button type="button" className="eval-page-btn" onClick={retryAssessment}>Retry assessment</button>
            </p>}
            {loadingAssessment && loadingMlPrediction ? (
              <div className="loading-state-box">
                <div className="loading-spinner">⚙</div>
                <span>Executing Random Forest inference ({isV3Model ? "V3 · 28 features · 6 classes" : "V2 · 28 features"}) & synthesizing multi-source evidence...</span>
              </div>
            ) : mlClass || assessmentData ? (
              <div className="ai-content-wrapper">
                {/* 1. CRITICAL METHODOLOGY DISTINCTION BANNER */}
                <div className="ai-distinction-banner">
                  <div className="distinction-header">
                    <span className="distinction-icon">ℹ</span>
                    <strong>Important Methodology Distinction & Decision Support Architecture:</strong>
                  </div>
                  <div className="distinction-body">
                    <div className="distinction-item">
                      <span className="distinction-badge ml-tag">ML Classification</span>
                      {mlSource ? <span>
                        Statistical source class prediction from the {featureCount}-feature Random Forest model: (
                        <strong>{formatClassName(mlClass)}</strong>,{" "}
                        {confidence === null ? "Unavailable" : confidence + "%"}) based on thermal channels, persistence, Open-Meteo NWP weather, and static geospatial proximity context.
                      </span> : <span>No prediction is available for the selected model.</span>}
                    </div>
                    <div className="distinction-item">
                      <span className="distinction-badge assessment-tag">Event Assessment</span>
                      <span>
                        Operational evidence fusion uses available inputs, including multi-day revisit persistence, spatial bounds, historical anomalies, OSM infrastructure proximity, and any model prediction (
                        <strong>{assessmentData?.assessment?.replace(/_/g, " ") || "Unavailable"}</strong>).
                      </span>
                    </div>
                    <div className="distinction-item" style={{ width: "100%", marginTop: "4px", paddingTop: "6px", borderTop: "1px dashed rgba(139, 92, 246, 0.2)" }}>
                      <span className="distinction-badge" style={{ background: "rgba(239, 68, 68, 0.15)", color: "#f87171", border: "1px solid rgba(239, 68, 68, 0.3)" }}>
                        AI OUTPUT ≠ HUMAN VERIFICATION
                      </span>
                      <span style={{ fontSize: "12px", color: "#94a3b8" }}>
                        AI predictions are automated decision support. Ground truth is independently recorded by human operators in the Verification Station below.
                      </span>
                    </div>
                  </div>
                </div>

                {/* 2. TWO-COLUMN COMPARATIVE GRID */}
                <div className="ai-grid-two">
                  {/* LEFT: ML CLASSIFICATION */}
                  <div className="ai-subpanel ml-subpanel">
                    <div className="ai-subpanel-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                        <h4>
                          <span aria-hidden="true" className="subpanel-icon">🌲</span>
                          ML Classification
                        </h4>
                        <span className="ai-subchip active">
                          {isV3Model ? "RANDOM FOREST · V3 · 28 FEATURES · 6 CLASSES" : "RANDOM FOREST · V2 · 28 FEATURES"}
                        </span>
                      </div>
                      <div className="ml-version-selector" style={{ display: "inline-flex", alignItems: "center", gap: "6px", background: "rgba(15, 23, 42, 0.75)", borderRadius: "6px", padding: "3px 6px", border: "1px solid rgba(148, 163, 184, 0.25)" }}>
                        <span style={{ fontSize: "10px", fontWeight: 700, color: "#94a3b8", letterSpacing: "0.05em", marginRight: "2px" }}>MODEL:</span>
                        <button
                          type="button"
                          aria-pressed={selectedMlVersion === "v2"}
                    onClick={() => setSelectedMlVersion("v2")}
                          style={{
                            padding: "3px 10px",
                            fontSize: "11px",
                            fontWeight: selectedMlVersion === "v2" ? 700 : 500,
                            borderRadius: "4px",
                            border: "none",
                            cursor: "pointer",
                            background: selectedMlVersion === "v2" ? "#3b82f6" : "transparent",
                            color: selectedMlVersion === "v2" ? "#ffffff" : "#94a3b8",
                            transition: "all 0.15s ease",
                            boxShadow: selectedMlVersion === "v2" ? "0 1px 4px rgba(59, 130, 246, 0.4)" : "none"
                          }}
                          title="Random Forest V2 (4 Physical Source Classes)"
                        >
                          V2 — Physical Sources
                        </button>
                        <button
                          type="button"
                          aria-pressed={selectedMlVersion === "v3"}
                    onClick={() => setSelectedMlVersion("v3")}
                          style={{
                            padding: "3px 10px",
                            fontSize: "11px",
                            fontWeight: selectedMlVersion === "v3" ? 700 : 500,
                            borderRadius: "4px",
                            border: "none",
                            cursor: "pointer",
                            background: selectedMlVersion === "v3" ? "#8b5cf6" : "transparent",
                            color: selectedMlVersion === "v3" ? "#ffffff" : "#94a3b8",
                            transition: "all 0.15s ease",
                            boxShadow: selectedMlVersion === "v3" ? "0 1px 4px rgba(139, 92, 246, 0.4)" : "none"
                          }}
                          title="Random Forest V3 (6 Operational Classes)"
                        >
                          V3 — 6-Class
                        </button>
                      </div>
                    </div>

                    <div className="ai-primary-result">
                      <span className="eval-data-label">Predicted Source Class</span>
                      <div className="ai-result-row">
                        <div
                          className={`ai-class-badge class-${mlClass?.toLowerCase() || "unavailable"}`}
                          data-class={mlClass}
                        >
                          <span className="class-dot" />
                          {formatClassName(mlClass)}
                        </div>
                        <div className="ai-conf-box">
                          <span className="ai-conf-val">
                            {confidence === null ? "Unavailable" : confidence + "%"}
                          </span>
                          <span className="ai-conf-label">ML Confidence</span>
                        </div>
                      </div>
                    </div>

                    {/* Probability Distribution */}
                    <div className="ai-prob-section">
                      <span className="eval-data-label">Class Probability Distribution</span>
                      <div className="ai-prob-list">
                        {(isV3Model ? CANONICAL_CLASSES_V3 : CANONICAL_CLASSES_V2).map((clsName) => {
                          const pct = probabilityPercent(mlProbabilities?.[clsName], 2);
                          const isTop = clsName === mlClass;
                          return (
                            <div key={clsName} className={`ai-prob-row ${isTop ? "top-class" : ""}`}>
                              <div className="ai-prob-info">
                                <span className="ai-prob-name">{formatClassName(clsName)}</span>
                                <strong className="ai-prob-pct">{pct === null ? "Unavailable" : pct + "%"}</strong>
                              </div>
                              {pct !== null && <div className="ai-prob-track" aria-hidden="true">
                                <div
                                  className={`ai-prob-fill class-${clsName.toLowerCase()}`}
                                  data-class={clsName}
                                  style={{ width: pct + "%" }}
                                />
                              </div>}
                            </div>
                          );
                        })}
                      </div>

                      {/* Clarification note on 4-class ML physical model vs 6-category operational assessment */}
                      <div
                        style={{
                          fontSize: "11px",
                          lineHeight: "1.45",
                          color: "#94a3b8",
                          background: "rgba(148, 163, 184, 0.06)",
                          border: "1px solid rgba(148, 163, 184, 0.15)",
                          borderRadius: "4px",
                          padding: "6px 10px",
                          marginTop: "6px",
                          display: "flex",
                          alignItems: "flex-start",
                          gap: "6px"
                        }}
                      >
                        <span style={{ color: "#38bdf8", flexShrink: 0, marginTop: "1px" }}>ℹ</span>
                        <span>
                          {isV3Model ? (
                            <>
                              <strong style={{ color: "#cbd5e1" }}>Note:</strong> V3 uses a flat six-class Random Forest, including <code style={{ fontSize: "10.5px", background: "rgba(148, 163, 184, 0.12)", padding: "1px 4px", borderRadius: "3px", color: "#e2e8f0" }}>OTHER_THERMAL_EVENT</code> and <code style={{ fontSize: "10.5px", background: "rgba(148, 163, 184, 0.12)", padding: "1px 4px", borderRadius: "3px", color: "#e2e8f0" }}>UNKNOWN</code>.
                            </>
                          ) : (
                            <>
                              <strong style={{ color: "#cbd5e1" }}>Note:</strong> The ML classifier scores 4 physical thermal source classes. <code style={{ fontSize: "10.5px", background: "rgba(148, 163, 184, 0.12)", padding: "1px 4px", borderRadius: "3px", color: "#e2e8f0" }}>OTHER_THERMAL_EVENT</code> and <code style={{ fontSize: "10.5px", background: "rgba(148, 163, 184, 0.12)", padding: "1px 4px", borderRadius: "3px", color: "#e2e8f0" }}>UNKNOWN</code> are evaluated downstream by the Multi-Source Assessment layer.
                            </>
                          )}
                        </span>
                      </div>
                    </div>

                    {/* Feature Vector Inspection */}
                    {mlFeaturesUsed && (
                      <div className="ai-features-section">
                        <button
                          type="button"
                          className="ai-features-toggle"
                          onClick={() => setShowMlFeatures(!showMlFeatures)}
                          title="Inspect raw features supplied to Random Forest inference engine"
                        >
                          <span>{showMlFeatures ? "▼" : "▶"}</span>
                          <span>28-Feature Inference Vector ({showMlFeatures ? "Hide" : "Show"})</span>
                        </button>
                        {showMlFeatures && (
                          <div style={{ overflowX: "auto", marginTop: "8px", maxHeight: "360px", overflowY: "auto" }}>
                            <table className="ai-features-table">
                              <thead>
                                <tr>
                                  <th scope="col">#</th>
                                  <th scope="col">Feature</th>
                                  <th scope="col">Value</th>
                                  <th scope="col">Source / Description</th>
                                </tr>
                              </thead>
                              <tbody>
                                {[
                                  { key: "brightness", label: "brightness", unit: "K", desc: "VIIRS 375m I-4 Channel BT" },
                                  { key: "bright_t31", label: "bright_t31", unit: "K", desc: "VIIRS 375m I-5 Channel BT" },
                                  { key: "frp", label: "frp", unit: "MW", desc: "Fire Radiative Power" },
                                  { key: "detections_same_cell", label: "detections_same_cell", unit: "", desc: "0.1° Grid Detections Count" },
                                  { key: "active_days_same_cell", label: "active_days_same_cell", unit: "days", desc: "0.1° Distinct Active Days" },
                                  { key: "mean_frp_same_cell", label: "mean_frp_same_cell", unit: "MW", desc: "0.1° Local Mean FRP" },
                                  { key: "max_frp_same_cell", label: "max_frp_same_cell", unit: "MW", desc: "0.1° Local Max FRP" },
                                  { key: "frp_vs_local_mean", label: "frp_vs_local_mean", unit: "MW", desc: "Local FRP Delta (frp - mean)" },
                                  { key: "temperature_c", label: "temperature_c", unit: "°C", desc: "Open-Meteo 2m Air Temp" },
                                  { key: "u10", label: "u10", unit: "m/s", desc: "Open-Meteo 10m Eastward Wind" },
                                  { key: "v10", label: "v10", unit: "m/s", desc: "Open-Meteo 10m Northward Wind" },
                                  { key: "wind_speed_mps", label: "wind_speed_mps", unit: "m/s", desc: "Open-Meteo 10m Wind Speed" },
                                  { key: "precipitation_mm", label: "precipitation_mm", unit: "mm", desc: "Open-Meteo Precipitation" },
                                  { key: "brightness_t31_delta", label: "brightness_t31_delta", unit: "K", desc: "Split-Window Difference (I4 - I5)" },
                                  { key: "log_frp", label: "log_frp", unit: "", desc: "Log-Transformed FRP (log1p)" },
                                  { key: "detections_per_active_day", label: "detections_per_active_day", unit: "det/day", desc: "Persistence Density (dets / days)" },
                                  { key: "frp_max_minus_mean", label: "frp_max_minus_mean", unit: "MW", desc: "Local FRP Spread (max - mean)" },
                                  { key: "acq_hour", label: "acq_hour", unit: "h", desc: "Observation Hour (0-23 UTC)" },
                                  { key: "month", label: "month", unit: "", desc: "Calendar Month (1-12)" },
                                  { key: "hour_sin", label: "hour_sin", unit: "", desc: "Diurnal Cycle Sine Harmonic" },
                                  { key: "hour_cos", label: "hour_cos", unit: "", desc: "Diurnal Cycle Cosine Harmonic" },
                                  { key: "month_sin", label: "month_sin", unit: "", desc: "Seasonal Cycle Sine Harmonic" },
                                  { key: "month_cos", label: "month_cos", unit: "", desc: "Seasonal Cycle Cosine Harmonic" },
                                  { key: "is_day", label: "is_day", unit: "", desc: "Solar Day/Night (1=Day, 0=Night)" },
                                  { key: "sensor_source_encoded", label: "sensor_source_encoded", unit: "", desc: "Sensor Platform (0=NOAA20, 1=SNPP, 2=Other)" },
                                  { key: "dist_worldbank_km", label: "dist_worldbank_km", unit: "km", desc: "Nearest World Bank Gas Flare Inventory Site", isContext: true },
                                  { key: "dist_gem_km", label: "dist_gem_km", unit: "km", desc: "Nearest GEM Oil & Gas Plant Tracker Facility", isContext: true },
                                  { key: "dist_osm_km", label: "dist_osm_km", unit: "km", desc: "Nearest OSM Industrial / Energy Facility", isContext: true },
                                ].map((item, idx) => {
                                  const val = mlFeaturesUsed[item.key];
                                  const displayVal = val != null
                                    ? `${typeof val === "number" ? (Number.isInteger(val) ? val : val.toFixed(2)) : val} ${item.unit}`.trim()
                                    : "N/A";
                                  return (
                                    <tr key={item.key} style={item.isContext ? { background: "rgba(14, 165, 233, 0.08)", borderLeft: "3px solid #0ea5e9" } : {}}>
                                      <td style={{ color: "#64748b", fontSize: "11px" }}>{idx + 1}</td>
                                      <td>
                                        <code>{item.label}</code>
                                        {item.isContext && (
                                          <span className="panel-chip live" style={{ fontSize: "10px", padding: "1px 6px", marginLeft: "6px" }}>
                                            GEOSPATIAL CONTEXT
                                          </span>
                                        )}
                                      </td>
                                      <td><strong>{displayVal}</strong></td>
                                      <td>{item.desc}</td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    )}

                    <div className="ai-model-footnote">
                      Inference inputs: thermal brightness, split-window delta, FRP, 0.1° cell persistence, Open-Meteo NWP weather vectors, diurnal/seasonal harmonics, and static geospatial proximity context (World Bank / GEM / OSM).
                    </div>
                  </div>

                  {/* RIGHT: FINAL EVENT ASSESSMENT */}
                  <div className="ai-subpanel assessment-subpanel">
                    <div className="ai-subpanel-header">
                      <h4>
                        <span aria-hidden="true" className="subpanel-icon">🛡</span>
                        Multi-Source Event Assessment
                      </h4>
                      <span className="ai-subchip active">Evidence Fusion</span>
                    </div>

                    <div className="ai-primary-result">
                      <span className="eval-data-label">Operational Event Category</span>
                      <div className="ai-result-row">
                        <div
                          className={`ai-assessment-badge assessment-${assessmentData?.assessment?.toLowerCase() || "unresolved"}`}
                          data-assessment={assessmentData?.assessment}
                        >
                          {assessmentData?.assessment?.replace(/_/g, " ") || "Assessment unavailable"}
                        </div>
                        <div className="ai-conf-box">
                          <span className="ai-conf-val level">{assessmentData?.assessment_confidence || "Unavailable"}</span>
                          <span className="ai-conf-label">Confidence</span>
                        </div>
                      </div>
                    </div>

                    {/* Explanation Box */}
                    <div className="ai-explanation-container">
                      <span className="eval-data-label">Evidence-Based Explanation & Reasoning</span>
                      <div className="ai-explanation-text">
                        <span className="quote-icon">“</span>
                        <p>{assessmentData?.explanation || "Multi-source evidence synthesis evaluates spatial, temporal, and infrastructure proximity."}</p>
                      </div>
                    </div>

                    <div className="ai-operational-note">
                      Operational triage recommendation fusing Random Forest predictions with multi-day persistence, baseline anomaly, and OSM infrastructure proximity.
                    </div>
                  </div>
                </div>

                {/* 3. MULTI-SOURCE EVIDENCE UTILIZED */}
                <div className="ai-evidence-section">
                  <div className="ai-evidence-header">
                    <span className="eval-data-label">Multi-Source Evidence Utilized by Assessment Layer</span>
                    <span className="evidence-badge-count">9 Operational Signals</span>
                  </div>
                  <div className="ai-evidence-grid">
                    <div className="ai-evidence-tile">
                      <span className="tile-kicker">Observation Count</span>
                      <strong className="tile-val">
                        {evaluationMeasure(assessmentData?.evidence?.thermal?.observation_count, "detections")}
                      </strong>
                    </div>
                    <div className="ai-evidence-tile">
                      <span className="tile-kicker">Active Calendar Days</span>
                      <strong className="tile-val">
                        {evaluationMeasure(assessmentData?.evidence?.temporal?.distinct_days, "days")}
                      </strong>
                    </div>
                    <div className="ai-evidence-tile">
                      <span className="tile-kicker">Persistence Duration</span>
                      <strong className="tile-val">
                        {assessmentData?.evidence?.temporal?.duration_hours != null
                          ? `${assessmentData.evidence.temporal.duration_hours} h`
                          : "Unavailable"}
                      </strong>
                    </div>
                    <div className="ai-evidence-tile">
                      <span className="tile-kicker">Peak FRP</span>
                      <strong className="tile-val highlight-frp">
                        {assessmentData?.evidence?.thermal?.max_frp_mw != null
                          ? `${assessmentData.evidence.thermal.max_frp_mw} MW`
                          : "Unavailable"}
                      </strong>
                    </div>
                    <div className="ai-evidence-tile">
                      <span className="tile-kicker">Mean FRP</span>
                      <strong className="tile-val">
                        {assessmentData?.evidence?.thermal?.mean_frp_mw != null
                          ? `${assessmentData.evidence.thermal.mean_frp_mw} MW`
                          : "Unavailable"}
                      </strong>
                    </div>
                    <div className="ai-evidence-tile">
                      <span className="tile-kicker">Peak Brightness</span>
                      <strong className="tile-val">
                        {assessmentData?.evidence?.thermal?.max_brightness_k != null
                          ? `${assessmentData.evidence.thermal.max_brightness_k} K`
                          : "Unavailable"}
                      </strong>
                    </div>
                    <div className="ai-evidence-tile">
                      <span className="tile-kicker">Historical Anomaly</span>
                      <strong className="tile-val">
                        {assessmentData?.evidence?.historical_anomaly?.category || "UNAVAILABLE"}
                      </strong>
                    </div>
                    <div className="ai-evidence-tile">
                      <span className="tile-kicker">Nearby Infrastructure (5km)</span>
                      <strong className="tile-val">
                        {assessmentData?.evidence?.osm_context?.total_infrastructure_count != null
                          ? `${assessmentData.evidence.osm_context.total_infrastructure_count} facilities`
                          : "Unavailable"}
                      </strong>
                    </div>
                    <div className="ai-evidence-tile">
                      <span className="tile-kicker">Geographic Domain</span>
                      <strong className="tile-val">
                        {assessmentData?.evidence?.geographic?.land_water_class || geoDomain} ({assessmentData?.evidence?.geographic?.state || geoState})
                      </strong>
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div className="empty-subtext">No AI assessment data available.</div>
            )}
          </section>

          {/* ROW 6: RULE-BASED CLASSIFICATION ASSESSMENT & ALTERNATIVE EXPLANATIONS */}
          <div className="eval-grid-two">
            {/* 10. CLASSIFICATION ASSESSMENT */}
            <section className="eval-panel">
              <div className="eval-panel-header">
                <h3>
                  <span aria-hidden="true" className="panel-header-icon">⚖</span>
                  Classification Assessment
                </h3>
                <span className="panel-chip live">
                  {classificationData?.method === "RULE_BASED" ? "RULE-BASED ASSESSMENT (HEURISTIC)" : "System Assessment"}
                </span>
              </div>

              {loadingClassification ? (
                <div className="loading-state-box">Evaluating multi-source evidence against classification rules...</div>
              ) : classificationError ? (
                <div className="eval-error-box">
                  <span>⚠</span> {classificationError} <button type="button" className="eval-page-btn" onClick={retryClassification}>Retry classification</button>
                </div>
              ) : classificationData ? (
                <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                  {/* Top classification banner */}
                  <div className="classification-result-banner">
                    <div className="classification-result-left">
                      <span className="eval-data-label">Analytical Assessment</span>
                      <div className="classification-pill-large" data-class={classificationData.classification}>
                        <span className="class-dot" />
                        {classificationData.classification}
                      </div>
                    </div>
                    <div className="classification-result-meta">
                      <span className="eval-data-label">Methodology</span>
                      <span className="method-badge">Rule-Based Multi-Source Assessment</span>
                      <span className="eval-subtext-muted">
                        Evaluated: {classificationData.evaluated_at_utc ? formatIsoDateTime(classificationData.evaluated_at_utc) : "Unavailable"}
                      </span>
                      <span className="eval-subtext-muted" style={{ display: "block", fontSize: "11px", marginTop: "2px" }}>
                        This assessment uses deterministic rules. The ML section shows the selected model's inference status.
                      </span>
                    </div>
                  </div>

                  {/* Primary Explanation Box */}
                  <div className="primary-explanation-box">
                    <div className="primary-explanation-title">
                      <span>ℹ</span> Primary Explanation
                    </div>
                    <p className="primary-explanation-text">
                      {classificationData.primary_explanation}
                    </p>
                  </div>

                  {/* Supporting Evidence Checklist */}
                  <div className="supporting-evidence-box">
                    <span className="eval-data-label">Supporting Evidence Findings ({classificationData.supporting_evidence?.length || 0})</span>
                    <ul className="classification-evidence-list">
                      {classificationData.supporting_evidence?.map((ev, idx) => (
                        <li key={`ev-${idx}`}>
                          <span className="ev-check">✓</span>
                          <span>{ev}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  {/* Triggered Rules Traceability */}
                  <div className="rules-triggered-box">
                    <span className="eval-data-label">Triggered Rule Definitions ({classificationData.rules_triggered_count || 0})</span>
                    <div className="rules-triggered-list">
                      {classificationData.rules_triggered?.map((r, idx) => (
                        <div key={`rule-${idx}`} className="rule-triggered-card">
                          <div className="rule-card-header">
                            <span className="rule-id-code">{r.rule_id}</span>
                            <span className="rule-name-text">{r.rule_name}</span>
                          </div>
                          <p className="rule-desc-text">{r.description}</p>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Limitations Callout */}
                  <div className="eval-limitation-box">
                    <strong>Critical Methodological Limits:</strong>
                    <ul style={{ margin: "4px 0 0 16px", padding: 0, fontSize: "11px", color: "#94a3b8" }}>
                      {classificationData.limitations?.slice(0, 3).map((lim, idx) => (
                        <li key={`lim-${idx}`}>{lim}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              ) : (
                <div className="empty-subtext">No classification data available.</div>
              )}
            </section>

            {/* 11. ALTERNATIVE EXPLANATIONS (COMPETING HYPOTHESES) */}
            <section className="eval-panel">
              <div className="eval-panel-header">
                <h3>
                  <span aria-hidden="true" className="panel-header-icon">🔍</span>
                  Alternative Explanations & Competing Hypotheses
                </h3>
                <span className="panel-chip live">Hypothesis Evaluation</span>
              </div>

              {classificationData && classificationData.alternative_explanations?.length > 0 ? (
                <div className="competing-hypotheses-list">
                  {classificationData.alternative_explanations.map((alt, idx) => (
                    <div key={`alt-${idx}`} className="hypothesis-item">
                      <div className="hypothesis-title-row">
                        <strong>{idx + 1}. {alt.candidate}</strong>
                        <span className={`panel-chip ${alt.status === "PLAUSIBLE_ALTERNATIVE" ? "live" : ""}`}>
                          {alt.status}
                        </span>
                      </div>
                      <p className="hyp-meta-text support">
                        <strong>Reasoning:</strong> {alt.reason}
                      </p>
                    </div>
                  ))}

                  {/* Separation from Human Verification Callout */}
                  <div className="verif-separation-callout">
                    <div className="verif-sep-title">
                      <span>⚖</span> Decision Support Separation
                    </div>
                    <p className="verif-sep-desc">
                      This automated assessment is an evidence-based recommendation for operational triage.
                      It <strong>does not verify</strong> the event or modify human verification records.
                      Human analysts must submit confirmed findings via the Verification Station below.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="empty-subtext">No competing hypotheses logged.</div>
              )}
            </section>
          </div>

          {/* BOTTOM: HUMAN VERIFICATION & ANALYST WORKFLOW (Step 9) */}
          </section>
          <section className="human-verification-station" id="eval-review" aria-labelledby="eval-review-title" tabIndex={-1}>
            <div className="station-header">
              <div>
                <h2 id="eval-review-title">
                  <span style={{ color: "#10b981" }}>✓</span>
                  Human Verification & Analyst Review Station
                </h2>
                <p className="station-subtext">
                  Operator-in-the-loop review station. Records human verification decisions via <code>/verify-event</code> without mutating raw FIRMS observations or automated classification engines.
                </p>
              </div>

              {existingVerification ? (
                <div className="verif-status-badge verified">
                  <span>✓ Human Verified</span>
                  <span className="verif-date">({formatIsoDateTime(existingVerification.verified_at)})</span>
                </div>
              ) : (
                <div className="verif-status-badge pending">
                  <span>⏳ Pending Analyst Review</span>
                </div>
              )}
            </div>

            {/* Visual Independence Banner: AI Output != Human Verification */}
            <div className="verif-independence-callout">
              <div className="independence-badge">AI OUTPUT ≠ HUMAN VERIFICATION</div>
              <p className="independence-text">
                The analyst provides an independent verification label. AI classifications and operational assessments are decision-support aids only; they do not dictate or auto-convert human verification.
              </p>
            </div>

            {/* Three-Way Comparison Bar: ML vs AI Assessment vs Human Ground Truth */}
            <div className="verif-contrast-bar three-cols">
              <div className="contrast-col">
                <span className="contrast-kicker">AI CLASSIFICATION (ML)</span>
                <div className="contrast-main">
                  <span className="contrast-val ml-val">
                    {mlClass || "Unavailable"}
                  </span>
                  <span className="contrast-sub">
                    Confidence: <strong>{confidence === null ? "Unavailable" : confidence + "%"}</strong>
                  </span>
                </div>
              </div>
              <div className="contrast-divider">·</div>
              <div className="contrast-col">
                <span className="contrast-kicker">AI EVENT ASSESSMENT</span>
                <div className="contrast-main">
                  <span className="contrast-val assessment-val">
                    {assessmentData?.assessment?.replace(/_/g, " ") || "Unavailable"}
                  </span>
                  <span className="contrast-sub">
                    Confidence: <strong>{assessmentData?.assessment_confidence || "Unavailable"}</strong>
                  </span>
                </div>
              </div>
              <div className="contrast-divider">VS</div>
              <div className="contrast-col">
                <span className="contrast-kicker">HUMAN GROUND TRUTH (STEP 9)</span>
                <div className="contrast-main">
                  <span className={`contrast-val ${existingVerification ? "human-val" : "pending-val"}`}>
                    {existingVerification ? existingVerification.label : "PENDING ANALYST REVIEW"}
                  </span>
                  <span className="contrast-sub">
                    {existingVerification
                      ? `Verified at: ${formatIsoDateTime(existingVerification.verified_at)}`
                      : "Awaiting independent operator review"}
                  </span>
                </div>
              </div>
            </div>

            {verifSuccessMsg && (
              <div className="verif-success-banner" role="status">
                <span>✓</span> {verifSuccessMsg}
              </div>
            )}

            {verifErrorMsg && (
              <div className="eval-error-card" role="alert" style={{ padding: "10px 14px" }}>
                <span>⚠</span> {verifErrorMsg}
                {verificationConflict && !verifyBlock && !readBlock && (
                  <button type="button" className="update-verif-btn" onClick={openSavedVerification}
                    disabled={loadingDetails || submittingVerif}>
                    Reload saved decision
                  </button>
                )}
              </div>
            )}

            {(verifyBlock || (existingVerification && readBlock)) && (
              <p className="eval-muted" role="status">{verifyBlock || readBlock}</p>
            )}

            {existingVerification && !editing ? (
              <div className="verified-decision-display">
                <div className="verified-decision-header">
                  <div className="decision-header-info">
                    <span className="verif-badge-pill">{existingVerification.label}</span>
                    <span className="decision-header-title">Public Verification Summary</span>
                  </div>
                  {!verifyBlock && !readBlock && (
                    <button type="button" className="update-verif-btn" onClick={openSavedVerification}
                      disabled={loadingDetails || submittingVerif}>
                      {loadingDetails ? "Loading saved decision…" : "Edit saved decision"}
                    </button>
                  )}
                </div>

                <div className="verified-decision-grid">
                  <div className="decision-grid-cell">
                    <span className="cell-label">Event ID</span>
                    <span className="cell-val"><strong>{selectedEventId}</strong></span>
                  </div>
                  <div className="decision-grid-cell">
                    <span className="cell-label">Human Verification Label</span>
                    <span className="cell-val" style={{ color: "#34d399", fontWeight: "700" }}>{existingVerification.label}</span>
                  </div>
                  <div className="decision-grid-cell">
                    <span className="cell-label">Initial Verification Timestamp</span>
                    <span className="cell-val">{formatIsoDateTime(existingVerification.verified_at)}</span>
                  </div>
                  <div className="decision-grid-cell">
                    <span className="cell-label">Last Updated Timestamp</span>
                    <span className="cell-val">
                      {existingVerification.updated_at
                        ? formatIsoDateTime(existingVerification.updated_at)
                        : "No subsequent updates"}
                    </span>
                  </div>
                </div>
              </div>
            ) : !verifyBlock && (
              <form onSubmit={handleVerifySubmit} style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
                {editing && (
                  <button type="button" className="cancel-edit-btn" onClick={cancelEdit} disabled={submittingVerif}>
                    Cancel edit
                  </button>
                )}

                <div className="labels-selection-grid">
                  {[
                    { id: "ACTIVE_FIRE", title: "Active Fire", desc: "Confirmed open biomass burning or active flame" },
                    { id: "INDUSTRIAL_HEAT", title: "Industrial Heat", desc: "Smelters, refinery flares, boilers, or power stacks" },
                    { id: "AGRICULTURAL_BURNING", title: "Agri Burning", desc: "Crop residue or post-harvest field clearing" },
                    { id: "WILDLAND_FIRE", title: "Wildland Fire", desc: "Forest, scrubland, or brush fire" },
                    { id: "UNKNOWN", title: "Unknown / Unresolved", desc: "Ambiguous thermal signature requiring ground scout" }
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`label-option-btn ${selectedLabel === opt.id ? "selected" : ""}`}
                      aria-pressed={selectedLabel === opt.id}
                      onClick={() => setSelectedLabel(opt.id)}
                    >
                      <span className="label-btn-title">{opt.title}</span>
                      <span className="label-btn-desc">{opt.desc}</span>
                    </button>
                  ))}
                </div>

                <div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px" }}>
                    <label htmlFor="eval-analyst-notes" className="eval-data-label" style={{ margin: 0 }}>
                      Analyst Rationale / Verification Notes:
                    </label>
                    <span style={{ fontSize: "11px", color: analystNotes.length > 1800 ? "#f59e0b" : "#64748b" }}>
                      {analystNotes.length} / 2000 chars
                    </span>
                  </div>
                  <textarea id="eval-analyst-notes" className="eval-notes-input"
                    value={analystNotes}
                    maxLength={2000}
                    onChange={(e) => setAnalystNotes(e.target.value)}
                    placeholder="Record operational context, visual satellite confirmation, facility proximity notes, or rationale..."
                    rows={3}
                  />
                </div>

                <div className="submit-verification-row">
                  <div style={{ fontSize: "12px", color: "#94a3b8" }}>
                    Target Centroid: <strong>{centroidLabel}</strong> ({geoState}) · Event: <strong>{selectedEventId}</strong>
                  </div>

                  {!centroid && <p className="eval-muted">A confirmed centroid is required to save a decision.</p>}
                  <button
                    type="submit"
                    className="submit-verif-btn"
                    disabled={submittingVerif || verificationConflict || !centroid}
                  >
                    {`Review & Confirm Verification (${selectedLabel})`}
                  </button>
                </div>
              </form>
            )}

            {/* Confirmation Modal Overlay */}
            {showConfirmModal === selectedEventId && !verifyBlock && (!existingVerification || editing) && (
              <dialog ref={confirmDialog} className="verif-modal-content" aria-labelledby="eval-confirm-title"
                onCancel={(event) => { event.preventDefault(); if (!submittingVerif) setShowConfirmModal(false); }}
                onClick={(event) => { if (event.target === event.currentTarget && !submittingVerif) setShowConfirmModal(false); }}>
                  <div className="verif-modal-header">
                    <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                      <span style={{ color: "#10b981", fontSize: "18px" }}>✓</span>
                      <h3 id="eval-confirm-title">Confirm analyst decision</h3>
                    </div>
                    <button
                      type="button"
                      className="verif-modal-close"
                      aria-label="Close confirmation"
                      disabled={submittingVerif}
                      onClick={() => !submittingVerif && setShowConfirmModal(false)}
                    >
                      ✕
                    </button>
                  </div>

                  <div className="verif-modal-body">
                    <p className="verif-modal-intro">
                      Please confirm your analyst verification decision for event <strong>{selectedEventId}</strong>.
                    </p>

                    <div className="verif-modal-diff-grid three-way">
                      <div className="verif-modal-cell">
                        <span className="verif-cell-label">AI CLASSIFICATION (ML)</span>
                        <div className="verif-cell-value ml-val">
                          {mlClass || "Unavailable"}
                          <span className="verif-cell-sub">({confidence === null ? "Unavailable" : confidence + "%"})</span>
                        </div>
                      </div>
                      <div className="verif-modal-cell">
                        <span className="verif-cell-label">AI EVENT ASSESSMENT</span>
                        <div className="verif-cell-value assessment-val">
                          {assessmentData?.assessment?.replace(/_/g, " ") || "Unavailable"}
                          <span className="verif-cell-sub">({assessmentData?.assessment_confidence || "Unavailable"})</span>
                        </div>
                      </div>
                      <div className="verif-modal-arrow">➔</div>
                      <div className="verif-modal-cell">
                        <span className="verif-cell-label">INDEPENDENT ANALYST LABEL</span>
                        <div className="verif-cell-value human-val">
                          {selectedLabel}
                        </div>
                      </div>
                    </div>

                    <div className="verif-modal-notes-preview">
                      <span className="verif-cell-label">ANALYST NOTES</span>
                      <p>{analystNotes.trim() ? analystNotes.trim() : <em style={{ color: "#64748b" }}>(No analyst notes entered)</em>}</p>
                    </div>

                    <div className="verif-modal-notice">
                      <span style={{ fontSize: "16px" }}>ℹ</span>
                      <span>
                        Recording this decision stores a human verification record. Underlying raw FIRMS observations ({eventMeta.observation_count || observations.length} detections) and automated classification rules will NOT be modified.
                      </span>
                    </div>
                  </div>

                  <div className="verif-modal-actions">
                    <button
                      type="button"
                      className="verif-modal-cancel-btn"
                      onClick={() => setShowConfirmModal(false)}
                      disabled={submittingVerif}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="verif-modal-confirm-btn"
                      onClick={executeVerifySubmit}
                      disabled={submittingVerif}
                    >
                      {submittingVerif ? "Recording Decision..." : "Confirm & Record Decision"}
                    </button>
                  </div>
              </dialog>
            )}
          </section>

          {/* DATA PROVENANCE FOOTER */}
          <footer className="eval-provenance-footer">
            <div className="eval-prov-item">
              <span className="prov-kicker">SENSOR & DATA PROVENANCE</span>
              <p>NASA FIRMS · VIIRS NOAA-20 NRT (375m active thermal anomalies) · OpenStreetMap / Overpass · NOAA GLOBE 1km</p>
            </div>
            <div className="eval-prov-item">
              <span className="prov-kicker">SCIENTIFIC & OPERATIONAL INTEGRITY</span>
              <p>
                An Event is an objective rule-based spatiotemporal grouping (3.0 km × 36 hours) of satellite detections. Human verification records analyst judgment without altering underlying raw sensor observations.
              </p>
            </div>
          </footer>
        </>
      )}
    </main>
  );
}

