import React, { useState, useMemo, useEffect } from "react";
import HumanVerificationPanel from "./HumanVerificationPanel.jsx";
import { mapCoordinates, RISK_COLORS } from "../utils/geoMapView.js";
import { observationAcquisitionLabels } from "../utils/temporalExplorer.js";
import { readTemporalNumber } from "../utils/temporalExplorerView.js";

function num(value, fallback = 0) {
  return readTemporalNumber(value) ?? fallback;
}

function confidenceLabel(value) {
  const v = String(value ?? "").trim().toLowerCase();
  if (v === "l" || v === "low") return "Low";
  if (v === "n" || v === "nominal") return "Nominal";
  if (v === "h" || v === "high") return "High";
  return "Unavailable";
}

function haversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (v) => (v * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function formatDist(meters) {
  if (meters === null || meters === undefined || !Number.isFinite(meters)) return "N/A";
  if (meters >= 1000) {
    return `${(meters / 1000).toFixed(2)} km`;
  }
  return `${Math.round(meters)} m`;
}

export default function IncidentInspectionDrawer({
  selectedFire,
  fires = [],
  closeIncident,
  assets,
  loadingAssets = false,
  assetError = false,
  onZoomFacility,
  verifiedLabel,
  alreadyVerified,
  verifyingEvent,
  verificationMessage,
  onVerify,
  onOpenHistory,
  onOpenEvaluation
}) {
  const [selectedFacility, setSelectedFacility] = useState(null);
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [detailedGeo, setDetailedGeo] = useState(null);

  const point = mapCoordinates(selectedFire?.latitude, selectedFire?.longitude);
  const { lat = null, lon = null } = point ?? {};

  // Calculate Observation ID from list index
  const obsIndex = useMemo(() => {
    if (!selectedFire || !fires.length) return 1;
    const idx = fires.findIndex(
      (f) =>
        f === selectedFire ||
        (f.latitude === selectedFire.latitude &&
          f.longitude === selectedFire.longitude &&
          f.acq_time === selectedFire.acq_time)
    );
    return idx >= 0 ? idx + 1 : 1;
  }, [selectedFire, fires]);

  const obsId = `OBS #${String(obsIndex).padStart(3, "0")}`;

  // Parse and calculate distance to nearby facilities
  const { facilities, nearestFacility } = useMemo(() => {
    const rawList = Array.isArray(assets?.assets) ? assets.assets : [];
    if (lat === null || lon === null || rawList.length === 0) {
      return { facilities: [], nearestFacility: null };
    }

    const calculated = rawList
      .map((a) => {
        const alat = num(a?.latitude, null);
        const alon = num(a?.longitude, null);
        const dist =
          alat !== null && alon !== null
            ? haversineMeters(lat, lon, alat, alon)
            : null;
        return {
          ...a,
          distanceMeters: dist
        };
      })
      .filter((a) => a.distanceMeters !== null)
      .sort((a, b) => a.distanceMeters - b.distanceMeters);

    return {
      facilities: calculated,
      nearestFacility: calculated[0] || null
    };
  }, [assets, lat, lon]);

  const counts = assets?.counts || {};
  const activeFacility = selectedFacility || nearestFacility;

  // Handle Zoom to Facility
  const handleZoom = () => {
    if (activeFacility && onZoomFacility) {
      onZoomFacility(activeFacility);
    }
  };

  const hasValidEventId = useMemo(() => {
    const eid = selectedFire?.event_id;
    if (!eid) return false;
    const str = String(eid).trim();
    if (!str || str.toUpperCase() === "N/A" || str.toLowerCase().includes("unavailable")) {
      return false;
    }
    return true;
  }, [selectedFire?.event_id]);

  const handleEvaluateEvent = () => {
    if (!hasValidEventId) return;
    const targetEventId = selectedFire.event_id;
    if (closeIncident) {
      closeIncident();
    }
    if (onOpenEvaluation) {
      onOpenEvaluation(targetEventId);
    }
    window.dispatchEvent(
      new CustomEvent("agnivision-select-event", { detail: targetEventId })
    );
    window.dispatchEvent(
      new CustomEvent("agnivision:select-event", { detail: targetEventId })
    );
  };

  // On-demand detailed geocoding resolution if district or city is not yet populated
  useEffect(() => {
    setDetailedGeo(null);
    if (!selectedFire) return;
    const localPoint = mapCoordinates(selectedFire.latitude, selectedFire.longitude);
    if (!localPoint) return;
    const { lat: plat, lon: plon } = localPoint;

    const existing = selectedFire?.geographic_validation;
    if (
      existing?.state &&
      existing?.district &&
      existing?.city &&
      existing.district !== "Not applicable" &&
      existing.city !== "Not applicable"
    ) {
      return;
    }
    if (existing?.domain === "OFFSHORE_MARINE" || existing?.domain === "COASTAL_NEAR_SHORE") {
      return;
    }

    let isMounted = true;
    const controller = new AbortController();
    const apiBase = (typeof import.meta !== "undefined" && import.meta.env?.VITE_API_BASE) || "";
    fetch(`${apiBase}/geo-validate?lat=${plat}&lon=${plon}&resolve_detailed=true`, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (isMounted && data && (data.state || data.district || data.city)) {
          setDetailedGeo({ lat: plat, lon: plon, data });
        }
      })
      .catch(() => {});

    return () => {
      isMounted = false;
      controller.abort();
    };
  }, [selectedFire?.latitude, selectedFire?.longitude]);

  if (!selectedFire) return null;

  // Geographic validation fields formatting
  const effectiveGeo = point && detailedGeo?.lat === point.lat && detailedGeo.lon === point.lon
    ? detailedGeo.data : selectedFire.geographic_validation;
  const domain = effectiveGeo?.domain || selectedFire?.domain || "UNKNOWN_UNRESOLVED";
  const state = effectiveGeo?.state || selectedFire?.state;
  const district = effectiveGeo?.district || selectedFire?.district;
  const city = effectiveGeo?.city || selectedFire?.city;
  const source = effectiveGeo?.source;

  let displayDomain = "LAND";
  let displayState = state || "Not applicable";
  let displayDistrict = district || "Not applicable";
  let displayCity = city || "Not applicable";
  let displaySource = source || "Not reported";

  if (domain === "OFFSHORE_MARINE") {
    displayDomain = "OFFSHORE MARINE";
    displayState = "Not applicable";
    displayDistrict = "Not applicable";
    displayCity = "Not applicable";
    displaySource = "NOAA GLOBE 1km Land Mask";
  } else if (domain === "COASTAL_NEAR_SHORE") {
    displayDomain = "COASTAL NEAR-SHORE";
    displayState = "Not applicable";
    displayDistrict = "Not applicable";
    displayCity = "Not applicable";
    displaySource = "NOAA GLOBE 1km Land Mask / Natural Earth";
  } else if (domain === "INLAND_WATER") {
    displayDomain = "INLAND WATER";
    displayState = state || "Not available";
    displayDistrict = district || "Not available";
    displayCity = city || "Not available";
    displaySource = source || "Natural Earth 10m Lakes & Reservoirs";
  } else if (domain === "UNKNOWN_UNRESOLVED") {
    displayDomain = "UNKNOWN / UNRESOLVED";
    displayState = "Not available";
    displayDistrict = "Not available";
    displayCity = "Not available";
  }

  // Day/Night text
  const dayNightVal = selectedFire?.daynight ?? selectedFire?.day_night;
  const dayNightText =
    dayNightVal === "D"
      ? "Day"
      : dayNightVal === "N"
      ? "Night"
      : dayNightVal || "N/A";

  const riskLevelText = String(selectedFire.risk_level || "Unassessed");
  const rColor = RISK_COLORS[riskLevelText.toLowerCase()] || RISK_COLORS.unassessed;
  const acquisition = observationAcquisitionLabels(selectedFire);
  const brightness = readTemporalNumber(selectedFire.bright_ti4) ?? readTemporalNumber(selectedFire.brightness);
  const frp = readTemporalNumber(selectedFire.frp);

  return (
    <aside className="inspection-drawer" aria-label="Selected Observation Inspection">
      {/* 1. HEADER */}
      <div className="drawer-header">
        <div className="drawer-header-content">
          <span className="drawer-kicker">{selectedFire.event_id || selectedFire.observation_id || "Thermal observation"}</span>
          <h2 className="drawer-title">{city || district || state || "Thermal observation"}</h2>
          <span className="drawer-subbrand">{[selectedFire.instrument || "VIIRS", selectedFire.satellite].filter(Boolean).join(" · ")}</span>
          <div className="drawer-metadata-line">
            <span>{acquisition.date}</span>
            <span className="meta-sep">·</span>
            <span>{acquisition.time}</span>
            <span className="meta-sep">·</span>
            <span>
              {lat !== null ? lat.toFixed(5) : "—"},{" "}
              {lon !== null ? lon.toFixed(5) : "—"}
            </span>
          </div>
        </div>
        <button
          type="button"
          className="drawer-close-btn"
          onClick={closeIncident}
          title="Close inspection"
          aria-label="Back to detection list"
        >
          ×
        </button>
      </div>

      {/* SCROLLABLE BODY */}
      <div className="drawer-body">
        {/* 2. SELECTED OBSERVATION SECTION */}
        <section className="drawer-section">
          <div className="section-head">
            <span className="section-title">SELECTED OBSERVATION</span>
          </div>
          <div className="two-column-list">
            <div className="table-row">
              <span className="row-label">Observation ID</span>
              <span className="row-value obs-id-val" style={{ fontFamily: "monospace", fontWeight: 700 }}>
                {selectedFire?.observation_id || obsId}
              </span>
            </div>
            <div className="table-row">
              <span className="row-label">Event ID</span>
              <span className="row-value">
                {hasValidEventId ? (
                  <span style={{ fontWeight: 700, color: "#f97316", fontFamily: "monospace" }}>
                    {selectedFire?.event_id}
                  </span>
                ) : (
                  <span className="no-event-tag">NO PERSISTENT EVENT</span>
                )}
              </span>
            </div>
            <div className="table-row">
              <span className="row-label">Acquisition date</span>
              <span className="row-value">{acquisition.date}</span>
            </div>
            <div className="table-row">
              <span className="row-label">Acquisition time</span>
              <span className="row-value">{acquisition.time}</span>
            </div>
            <div className="table-row">
              <span className="row-label">Latitude / Longitude</span>
              <span className="row-value">
                {lat !== null ? lat.toFixed(5) : "—"},{" "}
                {lon !== null ? lon.toFixed(5) : "—"}
              </span>
            </div>
            <div className="table-row">
              <span className="row-label">Brightness</span>
              <span className="row-value">
                {brightness === null ? "Unavailable" : brightness + " K"}
              </span>
            </div>
            <div className="table-row">
              <span className="row-label">FRP</span>
              <span className="row-value">
                {frp === null ? "Unavailable" : frp + " MW"}
              </span>
            </div>
            <div className="table-row">
              <span className="row-label">Confidence</span>
              <span className="row-value">
                {confidenceLabel(
                  selectedFire?.confidence_label || selectedFire?.confidence
                )}
              </span>
            </div>
            <div className="table-row">
              <span className="row-label">Persistence</span>
              <span className="row-value">
                {readTemporalNumber(selectedFire.persistence_days) === null ? "Unavailable" : selectedFire.persistence_days + " days"}
                {selectedFire?.event_type === "Single Observation Event" ? " (Single Observation Event)" : ""}
              </span>
            </div>
            <div className="table-row">
              <span className="row-label">Risk</span>
              <span className="row-value">
                {selectedFire?.risk_score !== null &&
                selectedFire?.risk_score !== undefined &&
                selectedFire?.risk_score !== "" &&
                !Number.isNaN(Number(selectedFire.risk_score)) ? (
                  <>
                    <strong>{selectedFire.risk_score}</strong> / 100
                  </>
                ) : (
                  <span className="text-muted" style={{ fontStyle: "italic", color: "var(--text-muted, #94a3b8)" }}>
                    Not calculated
                  </span>
                )}
              </span>
            </div>
            <div className="table-row">
              <span className="row-label">Risk level</span>
              <span className="row-value">
                <span
                  className="risk-tag"
                  style={{
                    color: rColor,
                    borderColor: rColor,
                    backgroundColor: rColor + "15"
                  }}
                >
                  {riskLevelText.toUpperCase()}
                </span>
              </span>
            </div>
            <div className="table-row">
              <span className="row-label">Satellite</span>
              <span className="row-value">{selectedFire?.satellite || "Unavailable"}</span>
            </div>
            <div className="table-row">
              <span className="row-label">Instrument</span>
              <span className="row-value">{selectedFire?.instrument || "VIIRS"}</span>
            </div>
            <div className="table-row">
              <span className="row-label">Day / Night</span>
              <span className="row-value">{dayNightText}</span>
            </div>
          </div>
        </section>

        {/* 3. GEOGRAPHIC VALIDATION SECTION */}
        <section className="drawer-section">
          <div className="section-head">
            <span className="section-title">GEOGRAPHIC VALIDATION</span>
          </div>
          <div className="two-column-list">
            <div className="table-row">
              <span className="row-label">Domain</span>
              <span className="row-value domain-highlight">{displayDomain}</span>
            </div>
            <div className="table-row">
              <span className="row-label">State / UT</span>
              <span className="row-value">{displayState}</span>
            </div>
            <div className="table-row">
              <span className="row-label">District</span>
              <span className="row-value">{displayDistrict}</span>
            </div>
            <div className="table-row">
              <span className="row-label">City / Town</span>
              <span className="row-value">{displayCity}</span>
            </div>
            <div className="table-row">
              <span className="row-label">Validation source</span>
              <span className="row-value source-text">{displaySource}</span>
            </div>
          </div>
        </section>

        {/* 4. FACILITY CONTEXT SECTION */}
        <section className="drawer-section">
          <div className="section-head">
            <span className="section-title">FACILITY CONTEXT</span>
            {loadingAssets && <span className="section-pill">Querying OSM…</span>}
          </div>

          {assets?.fallback && <p className="drawer-loading-msg">Offline industrial index. Other categories are unavailable.</p>}
          {assets?.stale && <p className="drawer-loading-msg">Showing cached infrastructure.</p>}
          {loadingAssets ? (
            <div className="drawer-loading-msg">
              <span className="loading-dot" />
              <span>Querying OpenStreetMap infrastructure (5 km radius)…</span>
            </div>
          ) : assetError || !assets ? (
            <div className="drawer-error-msg">
              <span>⚠ OpenStreetMap Overpass context currently unavailable</span>
            </div>
          ) : (
            <>
              {/* Nearest / Selected Facility */}
              <div className="sub-header-row">
                <span>
                  {selectedFacility ? "Selected Facility" : "Nearest Facility"}
                </span>
                {selectedFacility && (
                  <button
                    type="button"
                    className="btn-link-reset"
                    onClick={() => setSelectedFacility(null)}
                  >
                    Reset to nearest
                  </button>
                )}
              </div>

              <div className="two-column-list">
                <div className="table-row">
                  <span className="row-label">Facility name</span>
                  <span className="row-value font-medium">
                    {activeFacility
                      ? activeFacility.name || "Unnamed industrial facility"
                      : "None identified within 5 km"}
                  </span>
                </div>
                {activeFacility && (
                  <>
                    <div className="table-row">
                      <span className="row-label">Facility type</span>
                      <span className="row-value type-tag">
                        {activeFacility.type || "Industrial"}
                      </span>
                    </div>
                    <div className="table-row">
                      <span className="row-label">Distance</span>
                      <span className="row-value highlight-dist">
                        {formatDist(activeFacility.distanceMeters)}
                      </span>
                    </div>
                    <div className="table-row">
                      <span className="row-label">Coordinates</span>
                      <span className="row-value">
                        {num(activeFacility.latitude).toFixed(5)},{" "}
                        {num(activeFacility.longitude).toFixed(5)}
                      </span>
                    </div>
                    <div className="table-row">
                      <span className="row-label">Source</span>
                      <span className="row-value">OpenStreetMap</span>
                    </div>
                  </>
                )}
              </div>

              {/* Nearby Infrastructure Summary */}
              <div className="sub-header-row" style={{ marginTop: "12px" }}>
                <span>Nearby Infrastructure (5 km)</span>
              </div>
              <div className="two-column-list">
                <div className="table-row">
                  <span className="row-label">Hospitals</span>
                  <span className="row-value">{readTemporalNumber(counts.hospitals) ?? "Unavailable"}</span>
                </div>
                <div className="table-row">
                  <span className="row-label">Schools</span>
                  <span className="row-value">{readTemporalNumber(counts.schools) ?? "Unavailable"}</span>
                </div>
                <div className="table-row">
                  <span className="row-label">Power</span>
                  <span className="row-value">{readTemporalNumber(counts.power) ?? "Unavailable"}</span>
                </div>
                <div className="table-row">
                  <span className="row-label">Industrial</span>
                  <span className="row-value">{readTemporalNumber(counts.industrial) ?? "Unavailable"}</span>
                </div>
                {counts.buildings !== undefined && (
                  <div className="table-row">
                    <span className="row-label">Buildings</span>
                    <span className="row-value">{counts.buildings}</span>
                  </div>
                )}
                {counts.roads !== undefined && (
                  <div className="table-row">
                    <span className="row-label">Roads</span>
                    <span className="row-value">{counts.roads}</span>
                  </div>
                )}
              </div>

              {/* Proximity Disclaimer */}
              <p className="facility-disclaimer-text">
                Facility proximity is contextual evidence only and does not establish causation.
              </p>
            </>
          )}
        </section>

        {/* 5. NEARBY FACILITIES LIST (IF MULTIPLE) */}
        {!loadingAssets && !assetError && facilities.length > 1 && (
          <section className="drawer-section">
            <div className="section-head">
              <span className="section-title">
                NEARBY FACILITIES ({facilities.length})
              </span>
            </div>
            <div className="facilities-compact-table">
              <div className="fac-table-header">
                <span className="col-name">Facility Name</span>
                <span className="col-type">Type</span>
                <span className="col-dist">Distance</span>
              </div>
              <div className="fac-table-rows">
                {facilities.slice(0, 15).map((fac, idx) => {
                  const isSelected = activeFacility === fac;
                  return (
                    <div
                      key={`fac-row-${idx}-${fac.latitude}-${fac.longitude}`}
                      className={`fac-compact-row ${isSelected ? "selected" : ""}`}
                      onClick={() => setSelectedFacility(fac)}
                      role="button"
                      tabIndex={0}
                      title="Click to inspect this facility"
                    >
                      <span className="col-name">
                        {fac.name || "Unnamed facility"}
                      </span>
                      <span className="col-type">{fac.type || "industrial"}</span>
                      <span className="col-dist">
                        {formatDist(fac.distanceMeters)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </section>
        )}
        <HumanVerificationPanel
          selectedFire={selectedFire}
          assets={assets}
          onVerify={onVerify}
          verifying={verifyingEvent}
          verifiedLabel={verifiedLabel}
          verificationMessage={verificationMessage}
          unavailableReason={!hasValidEventId
            ? "Verification is available for observations linked to an event."
            : alreadyVerified ? "This event is verified. Open Event Evaluation to update its saved decision." : ""}
        />
      </div>

      {/* THERMAL HISTORY MODAL / POPUP (IF CLICKED) */}
      {showHistoryModal && (
        <div className="history-modal-overlay" onClick={() => setShowHistoryModal(false)}>
          <div className="history-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-top">
              <strong>◷ Observation Temporal Record</strong>
              <button
                type="button"
                className="modal-close"
                onClick={() => setShowHistoryModal(false)}
              >
                ×
              </button>
            </div>
            <div className="modal-body">
              <div className="modal-info-row">
                <span>Acquisition Timestamp:</span>
                <strong>{acquisition.date} · {acquisition.time}</strong>
              </div>
              <div className="modal-info-row">
                <span>Observation source</span>
                <strong>{selectedFire.source || "Not reported"}</strong>
              </div>
              <p className="modal-note">Open Temporal Explorer to inspect the event’s recorded observations.</p>
            </div>
            <div className="modal-actions">
              <button
                type="button"
                className="btn-history-nav"
                onClick={() => {
                  setShowHistoryModal(false);
                  if (onOpenHistory) onOpenHistory(selectedFire?.event_id);
                }}
              >
                Open Full History Workspace ➔
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 6. FIXED ACTION BAR */}
      <div className="drawer-footer-container">
        {/* Primary Action: Evaluate Event (Prominent Button) */}
        <div className="drawer-primary-action-wrap">
          {hasValidEventId ? (
            <button
              type="button"
              className="drawer-primary-action-btn btn-evaluate-event"
              onClick={handleEvaluateEvent}
              title={`Evaluate persistent event ${selectedFire.event_id} in Event Evaluation`}
            >
              <span className="btn-action-icon">🔎</span>
              <span>Evaluate Event</span>
            </button>
          ) : (
            <div className="eval-unavailable-box">
              <button
                type="button"
                className="drawer-primary-action-btn btn-evaluate-event disabled"
                disabled
                title="Event evaluation becomes available when this observation is associated with a persistent event."
              >
                <span className="btn-action-icon">ℹ</span>
                <span>No Persistent Event</span>
              </button>
              <p className="eval-unavailable-hint">
                Event Evaluation is available once this observation is linked to a persistent event.
              </p>
            </div>
          )}
        </div>

        {/* Secondary Actions: History and Facility Zoom */}
        <div className="drawer-secondary-action-bar">
          <button
            type="button"
            className="drawer-action-btn btn-history"
            onClick={() => {
              if (onOpenHistory) {
                onOpenHistory(selectedFire?.event_id);
              } else {
                setShowHistoryModal(true);
              }
            }}
            title="Inspect temporal history for this event"
          >
            <span className="btn-icon">◷</span>
            <span>History</span>
          </button>

          <button
            type="button"
            className="drawer-action-btn btn-zoom"
            onClick={handleZoom}
            disabled={!activeFacility}
            title={
              activeFacility
                ? `Zoom to ${activeFacility.name || "nearby facility"} (${formatDist(activeFacility.distanceMeters)})`
                : "No nearby facility available"
            }
          >
            <span className="btn-icon">⌖</span>
            <span>
              {activeFacility ? "Facility" : "No facility"}
            </span>
          </button>
        </div>
      </div>
    </aside>
  );
}

