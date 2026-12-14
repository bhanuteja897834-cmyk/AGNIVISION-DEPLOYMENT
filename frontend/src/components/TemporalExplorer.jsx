import React, { memo, useCallback, useState, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { normalizeTemporalEventId, temporalCatalogOptions } from "../api/temporalExplorer.js";
import { useTemporalCatalog, useTemporalHistory } from "../hooks/useTemporalExplorerData.js";
import {
  filterObservationTimeline,
  formatObservationDate,
  formatObservationDateTime,
  formatObservationTime,
  normalizeObservationTimeline,
  observationWindow,
} from "../utils/temporalExplorer.js";
import { createObservationPlayback } from "../utils/observationPlayback.js";
import {
  formatTemporalCoordinates,
  observationIndexForKey,
  readTemporalNumber,
  readTemporalRiskScore,
  temporalCoordinates,
  temporalRiskColor,
} from "../utils/temporalExplorerView.js";
import { findInspectedObservation } from "../utils/viewNavigation.js";
import TemporalExplorerCharts from "./TemporalExplorerCharts.jsx";
import TemporalExplorerMap from "./TemporalExplorerMap.jsx";
import "./TemporalExplorer.css";

/* =========================================================
   UTILITIES
========================================================= */

function haversineKm(lat1, lon1, lat2, lon2) {
  if ([lat1, lon1, lat2, lon2].some((value) =>
    (typeof value !== "number" && (typeof value !== "string" || !value.trim())) ||
    !Number.isFinite(Number(value))
  )) return null;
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

function footprintOffset(earlier, later) {
  const from = earlier.observation;
  const to = later.observation;
  return haversineKm(from.latitude, from.longitude, to.latitude, to.longitude);
}

function formatTimeGap(diffMs) {
  const diffHours = Math.floor(diffMs / 3_600_000);
  const diffMins = Math.floor((diffMs % 3_600_000) / 60_000);
  return `${diffHours}h ${String(diffMins).padStart(2, "0")}m`;
}

function requestErrorMessage(request, subject) {
  if (request.status === "invalid-response") return `The service returned an invalid ${subject} response.`;
  if (request.status === "http-error") return `Could not load the ${subject} (HTTP ${request.httpStatus}).`;
  if (request.status === "network-error") return `Could not connect to the service to load the ${subject}.`;
  return null;
}

const TemporalTimelineNode = memo(function TemporalTimelineNode({ row, idx, isSelected, onSelectIndex, onNavigate, datedCount }) {
  const { observation: obs, timestamp } = row;
  const level = obs.risk_level;
  const color = temporalRiskColor(level);
  const reportedFrp = readTemporalNumber(obs.frp);
  const frp = reportedFrp === null ? "Unavailable" : reportedFrp.toFixed(1) + " MW";
  const brightness = readTemporalNumber(obs.bright_ti4 ?? obs.brightness);
  const bright = brightness === null ? "Unavailable" : Math.round(brightness) + " K";

  return (
    <button
      type="button"
      className={`timeline-node ${isSelected ? "selected" : ""} ${datedCount > 0 && idx === 0 ? "node-is-newest" : ""} ${idx === datedCount - 1 ? "node-is-oldest" : ""}`}
      aria-pressed={isSelected}
      tabIndex={isSelected ? 0 : -1}
      data-observation-index={idx}
      onKeyDown={(event) => onNavigate(event, idx, ".timeline-track")}
      onClick={() => onSelectIndex(idx)}
    >
      <span className="node-seq">
        #{idx + 1}
        {datedCount > 0 && idx === 0 && <span className="node-tag-pill tag-newest">NEWEST</span>}
        {idx === datedCount - 1 && <span className="node-tag-pill tag-oldest">OLDEST</span>}
      </span>
      <span
        className="node-dot"
        style={{
          backgroundColor: color,
          boxShadow: isSelected ? `0 0 0 4px rgba(255, 255, 255, 0.4), 0 0 12px ${color}` : "none"
        }}
      />
      <span className="node-date">{formatObservationDate(timestamp)}</span>
      <span className="node-time">{formatObservationTime(timestamp)}</span>
      <span className="node-metrics">
        <span className="metric-pill bright-pill">{bright}</span>
        <span className="metric-pill frp-pill">{frp}</span>
      </span>
    </button>
  );
});

const TemporalLedgerRow = memo(function TemporalLedgerRow({ row, idx, isSelected, onSelectIndex, onNavigate }) {
  const { observation: obs, timestamp } = row;
  const reportedFrp = readTemporalNumber(obs.frp);
  const frp = reportedFrp === null ? "Unavailable" : reportedFrp.toFixed(2) + " MW";
  const brightness = readTemporalNumber(obs.bright_ti4 ?? obs.brightness);
  const bright = brightness === null ? "Unavailable" : brightness.toFixed(1) + " K";
  const point = temporalCoordinates(obs);
  const level = obs.risk_level;

  return (
    <tr
      className={isSelected ? "selected-row" : ""}
      onClick={() => onSelectIndex(idx)}
    >
      <td className="seq-cell">
        <button type="button" className="temporal-ledger-select"
          aria-label={"Select observation " + (idx + 1)} aria-pressed={isSelected}
          tabIndex={isSelected ? 0 : -1} data-observation-index={idx}
          onClick={(event) => { event.stopPropagation(); onSelectIndex(idx); }}
          onKeyDown={(event) => onNavigate(event, idx, ".temporal-obs-table")}>
          #{idx + 1}
        </button>
      </td>
      <td className="time-cell">{formatObservationDateTime(timestamp)}</td>
      <td className="mono-cell">{point ? point[0].toFixed(4) : "Unavailable"}</td>
      <td className="mono-cell">{point ? point[1].toFixed(4) : "Unavailable"}</td>
      <td className="num-cell">{bright}</td>
      <td className="num-cell">{frp}</td>
      <td>{obs.confidence_label || obs.confidence || "—"}</td>
      <td>
        <span className="risk-chip-small" style={{ "--temporal-risk-color": temporalRiskColor(level) }}>
          {level ? level + " · " : ""}{readTemporalRiskScore(obs.risk_score) ?? "Unavailable"}
        </span>
      </td>
            <td>{obs.geographic_validation?.domain || obs.geographic_domain || "Unavailable"}</td>
    </tr>
  );
});

export default function TemporalExplorer({
  eventId,
  onSelectEvent,
  linkedObservation,
  dataMode = "india",
  onSelectObservation,
  onOpenEvaluation
}) {
  const catalog = useTemporalCatalog(dataMode);
  const selectedEventId = eventId || catalog.firstEventId;
  const catalogOptions = temporalCatalogOptions(catalog.events, selectedEventId);
  const loadingEvents = catalog.status === "loading";
  const catalogError = requestErrorMessage(catalog, "event catalog");
  const history = useTemporalHistory(dataMode, selectedEventId);
  const historyData = history.status === "ready" ? history.data : null;
  const historyError = requestErrorMessage(history, "event history");

  const [timeFilter, setTimeFilter] = useState("all"); // "all" | "24h" | "3d" | "7d" | "custom"
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");

  const [mapBaseLayer, setMapBaseLayer] = useState("satellite"); // "standard" | "satellite"

  const [jumpInput, setJumpInput] = useState("");

  const handleJumpToEventSubmit = (e) => {
    e.preventDefault();
    if (!jumpInput.trim()) return;
    onSelectEvent(normalizeTemporalEventId(jumpInput));
    setJumpInput("");
  };

  const timeline = useMemo(() => normalizeObservationTimeline(historyData?.observations ?? []), [historyData]);
  const { earliest, latest } = timeline;
  const persistenceDays = historyData?.persistence_days ??
    (latest === null ? null : Math.max(1, Math.ceil((latest - earliest) / 86_400_000)));
  const isHistorical = latest !== null &&
    new Date(latest).toISOString().slice(0, 10) < new Date().toISOString().slice(0, 10);
  const filterWindow = useMemo(
    () => observationWindow(timeFilter, earliest, latest, customFrom, customTo),
    [timeFilter, earliest, latest, customFrom, customTo]
  );
  const rows = useMemo(() => filterObservationTimeline(timeline.rows, filterWindow), [timeline.rows, filterWindow]);
  const datedCount = filterWindow.showAll ? timeline.datedCount : rows.length;
  const playback = useMemo(() => createObservationPlayback(rows.length, datedCount), [rows, datedCount]);
  useLayoutEffect(() => () => playback.pause(), [playback]);
  const linkedIndex = useMemo(() => findInspectedObservation(timeline.rows, linkedObservation), [timeline, linkedObservation]);
  const visibleLinkedIndex = useMemo(() => linkedIndex < 0 ? -1 : rows.indexOf(timeline.rows[linkedIndex]),
    [linkedIndex, rows, timeline.rows]);
  const appliedLink = useRef(null);
  useLayoutEffect(() => {
    if (!linkedObservation) {
      appliedLink.current = null;
    } else if (visibleLinkedIndex >= 0 && appliedLink.current !== linkedObservation) {
      appliedLink.current = linkedObservation;
      playback.select(visibleLinkedIndex);
    }
  }, [linkedObservation, visibleLinkedIndex, playback]);
  const { index: selectedObsIndex, playing } = useSyncExternalStore(
    playback.subscribe, playback.getSnapshot, playback.getSnapshot
  );
  const selectedRow = rows[selectedObsIndex];
  const activeObs = selectedRow?.observation;

  const consecutiveDynamics = useMemo(() => {
    if (selectedRow?.timestamp == null) return null;
    const earlierRow = rows[selectedObsIndex + 1];
    if (earlierRow?.timestamp == null) return { isEarliest: true };

    return {
      earlierTimestamp: earlierRow.timestamp,
      timeGapStr: formatTimeGap(selectedRow.timestamp - earlierRow.timestamp),
      distanceKm: footprintOffset(earlierRow, selectedRow)?.toFixed(2) ?? null,
    };
  }, [selectedRow, selectedObsIndex, rows]);

  const dynamicsSummary = useMemo(() => {
    if (datedCount < 2) return null;
    let gapTotal = 0;
    let maxGap = 0;
    let distanceTotal = 0;
    let distanceCount = 0;
    for (let i = 1; i < datedCount; i++) {
      const gap = (rows[i - 1].timestamp - rows[i].timestamp) / 3_600_000;
      gapTotal += gap;
      maxGap = Math.max(maxGap, gap);
      const distance = footprintOffset(rows[i], rows[i - 1]);
      if (distance !== null) {
        distanceTotal += distance;
        distanceCount++;
      }
    }
    return {
      avgGapHours: (gapTotal / (datedCount - 1)).toFixed(1),
      maxGapHours: maxGap.toFixed(1),
      avgDistKm: distanceCount ? (distanceTotal / distanceCount).toFixed(2) : null,
    };
  }, [rows, datedCount]);

  // Summary object from historyData
  const eventMeta = historyData || {};
  const centroid =
    eventMeta.spatial_summary?.centroid ||
    eventMeta.centroid;
  const geoDomain = eventMeta.geographic_validation?.domain || eventMeta.geographic_domain || "Unavailable";
  const geoState = eventMeta.geographic_validation?.state || eventMeta.state || "Unavailable";
  const eventRisk = readTemporalRiskScore(eventMeta.risk_score);
  const selectedRisk = readTemporalRiskScore(activeObs?.risk_score);
  const selectedBrightness = readTemporalNumber(activeObs?.bright_ti4 ?? activeObs?.brightness);
  const selectedFrp = readTemporalNumber(activeObs?.frp);

  const selectWithArrowKeys = useCallback((event, index, container) => {
    const next = observationIndexForKey(event.key, index, rows.length);
    if (next === null) return;
    event.preventDefault();
    if (next === index) return;
    playback.select(next);
    event.currentTarget.closest(container)?.querySelector(
      '[data-observation-index="' + next + '"]'
    )?.focus();
  }, [playback, rows.length]);

  return (
    <div className="temporal-explorer-container">
      {/* 1. TOP HEADER & EVENT SELECTOR */}
      <header className="temporal-header">
        <div className="temporal-header-left">
          <h2>Temporal Explorer</h2>
          <p className="temporal-subtitle">
            This workspace uses a separate persistent-event catalog{catalog.totalObservations != null &&
              ` with ${catalog.totalObservations.toLocaleString("en-IN")} observations`}.
            Dashboard and Geo Map show the 2026 hotspot database in All-India mode.
          </p>
        </div>

        <div className="temporal-header-controls">
          <label className="event-selector-label">
            <span>SELECT EVENT:</span>
            <select
              value={selectedEventId}
              onChange={(e) => onSelectEvent(e.target.value)}
              className="event-dropdown"
              disabled={loadingEvents || !catalogOptions.length}
            >
              {!selectedEventId && <option value="" disabled>Select an event</option>}
              {catalogOptions.map((ev) => ev.outsidePage ? (
                <option key={ev.event_id} value={ev.event_id}>{ev.event_id} (Selected event)</option>
              ) : (
                <option key={ev.event_id} value={ev.event_id}>
                  {ev.event_id} ({ev.observation_count} obs · {ev.state || "Unassigned"} · {ev.risk_level})
                </option>
              ))}
            </select>
          </label>

          <div className="temporal-page-controls" aria-label="Event catalog pagination">
            <button
              type="button"
              className="temporal-page-btn"
              onClick={catalog.previousPage}
              disabled={catalog.page <= 1 || loadingEvents}
              title="Previous 50 events"
            >
              ‹
            </button>
            <span className="temporal-page-indicator">
              p.{catalog.page}{catalog.totalPages != null ? `/${catalog.totalPages}` : ""}
            </span>
            <button
              type="button"
              className="temporal-page-btn"
              onClick={catalog.nextPage}
              disabled={catalog.totalPages == null || catalog.page >= catalog.totalPages || loadingEvents}
              title="Next 50 events"
            >
              ›
            </button>
          </div>

          <form onSubmit={handleJumpToEventSubmit} className="temporal-jump-form">
            <input
              type="text"
              placeholder="EVT-00XXXX"
              value={jumpInput}
              onChange={(e) => setJumpInput(e.target.value)}
              className="temporal-jump-input"
              aria-label="Event ID"
              title="Enter Event ID to jump directly"
            />
            <button type="submit" className="temporal-page-btn" disabled={!jumpInput.trim()}>
              Go
            </button>
          </form>

          {onOpenEvaluation && (
            <button
              type="button"
              className="jump-eval-btn"
              onClick={() => onOpenEvaluation(selectedEventId, activeObs)}
              disabled={history.status !== "ready" && history.status !== "empty"}
              title="Inspect multi-source evidence fusion profile and historical anomaly analysis for this event in Event Evaluation"
            >
              Open Event Evaluation
            </button>
          )}
        </div>
      </header>

      {loadingEvents && <div className="temporal-loading-bar" role="status">Loading event catalog…</div>}
      {catalogError && (
        <div className="temporal-error-card">
          <p role="alert">{catalogError}</p>
          <button type="button" className="temporal-page-btn" onClick={catalog.retry}>Retry catalog</button>
        </div>
      )}
      {catalog.status === "empty" && (
        <p className="temporal-empty-state" role="status">
          {catalog.totalEvents === 0 ? "No events are listed for this dataset." : "No events on this catalog page."}
        </p>
      )}

      {history.status === "loading" && (
        <div className="temporal-loading-bar" role="status">
          <div className="loading-spinner" />
          <span>Retrieving chronological FIRMS observation history for {selectedEventId}...</span>
        </div>
      )}

      {historyError && (
        <div className="temporal-error-card">
          <div>
            <strong>Could not load history for {selectedEventId}</strong>
            <p role="alert">{historyError}</p>
          </div>
          <button type="button" className="temporal-page-btn" onClick={history.retry}>Retry history</button>
        </div>
      )}

      {history.status === "not-found" && (
        <div className="temporal-empty-state" role="status">
          <strong>Event {selectedEventId} was not found.</strong>
          <p>Choose an event from the catalog or enter another event ID.</p>
        </div>
      )}

      {history.status === "empty" && (
        <div className="temporal-empty-state" role="status">
          <strong>No FIRMS observations recorded for {selectedEventId}.</strong>
        </div>
      )}

      {historyData && (
        <>
          {linkedObservation && linkedIndex < 0 && (
            <p className="temporal-empty-state" role="status">The linked observation could not be matched in this event’s history.</p>
          )}
          {linkedIndex >= 0 && visibleLinkedIndex < 0 && (
            <p className="temporal-empty-state" role="status">The linked observation is outside the selected timeline window.</p>
          )}
          <section className="temporal-event-context" aria-label="Selected event">
            <div>
              <h3 className="highlight-id">{eventMeta.event_id}</h3>
              <p>{geoState} · {geoDomain}</p>
            </div>
            {isHistorical && <span className="temporal-context-tag">Historical event</span>}
          </section>

          {/* 3. DATE FILTERING CONTROLS */}
          <section className="temporal-filter-section">
            <div className="temporal-filter-bar">
              <div className="filter-presets">
                <span className="filter-label">Filter Timeline:</span>
                <button
                  type="button"
                  className={`filter-btn ${timeFilter === "all" ? "active" : ""}`}
                  aria-pressed={timeFilter === "all"}
                  onClick={() => {
                    setTimeFilter("all");
                    playback.select(0);
                  }}
                >
                  All ({timeline.rows.length})
                </button>
                <button
                  type="button"
                  className={`filter-btn ${timeFilter === "24h" ? "active" : ""}`}
                  aria-pressed={timeFilter === "24h"}
                  onClick={() => {
                    setTimeFilter("24h");
                    playback.select(0);
                  }}
                >
                  Last 24 Hours
                </button>
                <button
                  type="button"
                  className={`filter-btn ${timeFilter === "3d" ? "active" : ""}`}
                  aria-pressed={timeFilter === "3d"}
                  onClick={() => {
                    setTimeFilter("3d");
                    playback.select(0);
                  }}
                >
                  Last 3 Days
                </button>
                <button
                  type="button"
                  className={`filter-btn ${timeFilter === "7d" ? "active" : ""}`}
                  aria-pressed={timeFilter === "7d"}
                  onClick={() => {
                    setTimeFilter("7d");
                    playback.select(0);
                  }}
                >
                  Last 7 Days
                </button>
                <button
                  type="button"
                  className={`filter-btn ${timeFilter === "custom" ? "active" : ""}`}
                  aria-pressed={timeFilter === "custom"}
                  onClick={() => {
                    setTimeFilter("custom");
                    playback.select(0);
                  }}
                >
                  Custom Range
                </button>
              </div>

              <p className="filter-reference-note">Relative windows end at the latest event observation ({formatObservationDateTime(latest)}).</p>

              {timeFilter === "custom" && (
                <div className="custom-filter-inputs">
                  <label>
                    <span>From:</span>
                    <input
                      type="date"
                      value={customFrom}
                      onChange={(e) => setCustomFrom(e.target.value)}
                    />
                  </label>
                  <label>
                    <span>To:</span>
                    <input
                      type="date"
                      value={customTo}
                      onChange={(e) => setCustomTo(e.target.value)}
                    />
                  </label>
                  {(customFrom || customTo) && (
                    <button
                      type="button"
                      className="reset-filter-btn"
                      onClick={() => {
                        setCustomFrom("");
                        setCustomTo("");
                      }}
                    >
                      Clear
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* DYNAMIC WINDOW BANNER */}
            <div className="temporal-window-banner">
              <div className="window-range-info">
                <span className="window-tag">SHOWING:</span>
                <span className="window-dates">
                  <strong>{formatObservationDateTime(filterWindow.from)}</strong>
                  <span className="window-sep">→</span>
                  <strong>{formatObservationDateTime(filterWindow.to)}</strong>
                </span>
              </div>
              <div className="window-stats-badge">
                <span className="window-count">
                  Viewing {rows.length} of {timeline.rows.length} observations
                </span>
              </div>
            </div>
          </section>

          {/* EMPTY FILTER NOTICE */}
          {filterWindow.invalid ? (
            <div className="temporal-empty-state" role="status">
              Enter a valid UTC date range with the start date on or before the end date.
            </div>
          ) : rows.length === 0 ? (
            <div className="temporal-empty-state" role="status">
              <span className="empty-icon">📅</span>
              <strong>No FIRMS observations in selected period.</strong>
              <p>Adjust the UTC date range to see more observations.</p>
            </div>
          ) : (
            <>
              {/* 4. CHRONOLOGICAL TIMELINE STRIP (Requirement 1: NEWEST → OLDEST) */}
              <section className="timeline-section">
                <div className="section-title-row">
                  <div>
                    <h4>Observation Sequence Timeline (Newest → Oldest)</h4>
                    <span className="section-subtitle">
                      Chronological ordering of discrete NASA FIRMS VIIRS detections for {eventMeta.event_id} · {datedCount > 0 ? "Dated observations: newest (#1) to oldest (#" + datedCount + ")." : "Acquisition times unavailable."}
                    </span>
                  </div>
                  <span className="obs-counter-pill">
                    Viewing #{selectedObsIndex + 1} of {rows.length} observations
                  </span>
                </div>

                <div className="temporal-observation-playback" role="group" aria-label="Observation playback">
                  <button type="button" className="filter-btn" onClick={playback.previous}
                    disabled={selectedObsIndex >= rows.length - 1} aria-label="Previous observation">Previous</button>
                  <button type="button" className="filter-btn" onClick={playing ? playback.pause : playback.play}
                    disabled={!playing && !playback.canPlay(selectedObsIndex)}
                    title="Playback moves toward the newest observation. Select an earlier dated observation to begin.">
                    {playing ? "Pause" : "Play"}
                  </button>
                  <button type="button" className="filter-btn" onClick={playback.next}
                    disabled={selectedObsIndex === 0} aria-label="Next observation">Next</button>
                  <input
                    type="range"
                    min={1}
                    max={rows.length}
                    value={selectedObsIndex + 1}
                    onChange={(event) => playback.select(Number(event.target.value) - 1)}
                    disabled={rows.length < 2}
                    aria-label="Observation scrubber"
                    aria-valuetext={`Observation ${selectedObsIndex + 1} of ${rows.length}, ${formatObservationDateTime(selectedRow.timestamp)}`}
                  />
                </div>

                <div className="timeline-horizontal-scroll">
                  <div className="timeline-track">
                    {rows.map((row, idx) => (
                      <TemporalTimelineNode key={row.sourceIndex} row={row} idx={idx} isSelected={idx === selectedObsIndex}
                        onSelectIndex={playback.select} onNavigate={selectWithArrowKeys} datedCount={datedCount} />
                    ))}
                  </div>
                </div>
              </section>

              {/* 5. CONSECUTIVE OBSERVATION DYNAMICS (Requirements 8 & 9) */}
              <section className="dynamics-strip">
                <div className="dynamics-current-pair">
                  <div className="dynamics-kicker">CONSECUTIVE OBSERVATION INTERVAL ANALYSIS</div>
                  {!consecutiveDynamics ? (
                    <p>Acquisition time is unavailable for this observation.</p>
                  ) : consecutiveDynamics.isEarliest ? (
                    <div className="dynamics-body">
                      <span className="dynamics-icon">🚩</span>
                      <span>
                        <strong>Observation #{selectedObsIndex + 1}:</strong> Initial detected anomaly in sequence (earliest in this view) at {formatObservationDateTime(selectedRow.timestamp)}.
                      </span>
                    </div>
                  ) : (
                    <div className="dynamics-body">
                      <span className="dynamics-icon">⏱</span>
                      <div className="dynamics-text">
                        <span>
                          <strong>{formatObservationDateTime(consecutiveDynamics.earlierTimestamp)}</strong> → <strong>{formatObservationDateTime(selectedRow.timestamp)}</strong>
                        </span>
                        <div className="dynamics-metrics">
                          <span className="dyn-badge gap-badge">Time Gap: {consecutiveDynamics.timeGapStr}</span>
                          <span className="dyn-badge dist-badge">Footprint Offset: {consecutiveDynamics.distanceKm == null ? "Unavailable" : consecutiveDynamics.distanceKm + " km"}</span>
                        </div>
                      </div>
                    </div>
                  )}
                  <p className="dynamics-disclaimer">
                    ℹ Descriptive satellite pass interval and sensor footprint offset only. Does not prove continuous fire activity or physical spread without auxiliary ground data.
                  </p>
                </div>

                {dynamicsSummary && (
                  <div className="dynamics-averages">
                    <div className="avg-box">
                      <span className="avg-label">AVG REVISIT GAP</span>
                      <strong className="avg-val">{dynamicsSummary.avgGapHours}h</strong>
                    </div>
                    <div className="avg-box">
                      <span className="avg-label">MAX REVISIT GAP</span>
                      <strong className="avg-val">{dynamicsSummary.maxGapHours}h</strong>
                    </div>
                    <div className="avg-box">
                      <span className="avg-label">AVG OFFSET</span>
                      <strong className="avg-val">{dynamicsSummary.avgDistKm == null ? "Unavailable" : dynamicsSummary.avgDistKm + " km"}</strong>
                    </div>
                  </div>
                )}
              </section>

              <div className="workspace-main-split">
                <div className="workspace-map-col">
                  <TemporalExplorerMap
                    rows={rows} selectedIndex={selectedObsIndex} onSelectIndex={playback.select}
                    datedCount={datedCount} centroid={centroid} baseLayer={mapBaseLayer}
                    onBaseLayerChange={setMapBaseLayer}
                  />

                  {/* OBSERVATION DETAILS INSPECTOR (Requirement 2) */}
                  {activeObs && (
                    <div className="obs-details-card">
                      <div className="obs-details-header">
                        <h5>Observation Inspector · #{selectedObsIndex + 1} {datedCount > 0 && selectedObsIndex === 0 ? "(Newest)" : selectedObsIndex === datedCount - 1 ? "(Oldest)" : ""}</h5>
                        <span className="obs-status-chip" style={{ "--temporal-risk-color": temporalRiskColor(activeObs.risk_level) }}>
                          {activeObs.risk_level ? activeObs.risk_level + " risk" : "Risk level unavailable"}
                        </span>
                      </div>

                      <div className="obs-details-table">
                        <div className="detail-row">
                          <span className="d-label">Observation Date</span>
                          <strong className="d-val">{formatObservationDate(selectedRow.timestamp)}</strong>
                        </div>
                        <div className="detail-row">
                          <span className="d-label">Acquisition Time</span>
                          <strong className="d-val">{formatObservationTime(selectedRow.timestamp)}</strong>
                        </div>
                        <div className="detail-row">
                          <span className="d-label">Coordinates</span>
                          <strong className="d-val mono-val">
                            {formatTemporalCoordinates(activeObs, 5)}
                          </strong>
                        </div>
                        <div className="detail-row">
                          <span className="d-label">Brightness (T₄ / 4 µm)</span>
                          <strong className="d-val">
                            {selectedBrightness === null ? "Unavailable" : `${selectedBrightness} K`}
                          </strong>
                        </div>
                        <div className="detail-row">
                          <span className="d-label">Brightness (T₅ / 11 µm)</span>
                          <strong className="d-val">
                            {activeObs.bright_ti5 != null ? `${activeObs.bright_ti5} K` : "Unavailable"}
                          </strong>
                        </div>
                        <div className="detail-row">
                          <span className="d-label">Fire Radiative Power</span>
                          <strong className="d-val">
                            {selectedFrp === null ? "Unavailable" : `${selectedFrp} MW`}
                          </strong>
                        </div>
                        <div className="detail-row">
                          <span className="d-label">FIRMS Confidence</span>
                          <strong className="d-val">
                            {activeObs.confidence_label || activeObs.confidence || "Unavailable"}
                          </strong>
                        </div>
                        <div className="detail-row">
                          <span className="d-label">Day / Night</span>
                          <strong className="d-val">
                            {activeObs.daynight === "D" ? "Daytime" : activeObs.daynight === "N" ? "Nighttime" : "Unavailable"}
                          </strong>
                        </div>
                        <div className="detail-row">
                          <span className="d-label">Prototype Risk Score</span>
                          <strong className="d-val" style={{ color: temporalRiskColor(activeObs.risk_level) }}>
                            {selectedRisk ?? "Unavailable"}
                          </strong>
                        </div>
                        <div className="detail-row">
                          <span className="d-label">Geographic Domain</span>
                          <strong className="d-val">
                  {activeObs.geographic_validation?.domain || activeObs.geographic_domain || "Unavailable"}
                          </strong>
                        </div>
                        <div className="detail-row">
                          <span className="d-label">State Attribution</span>
                          <strong className="d-val">
                            {activeObs.geographic_validation?.state || activeObs.state || "Unavailable"}
                          </strong>
                        </div>
                        <div className="detail-row">
                          <span className="d-label">Persistent Event ID</span>
                          <strong className="d-val highlight-id">{activeObs.event_id || eventMeta.event_id}</strong>
                        </div>
                      </div>

                      {onSelectObservation && (
                        <button
                          type="button"
                          className="inspect-incident-btn"
                          onClick={() => onSelectObservation(activeObs, selectedEventId)}
                        >
                          View Facility Proximity in Geo Map →
                        </button>
                      )}
                    </div>
                  )}
                </div>
                <TemporalExplorerCharts
                  rows={rows} selectedIndex={selectedObsIndex} onSelectIndex={playback.select}
                  brightnessSummary={eventMeta.brightness_summary} frpSummary={eventMeta.frp_summary}
                />
              </div>

              {/* 7. CHRONOLOGICAL OBSERVATION TABLE (Requirement 6) */}
              <section className="obs-table-section">
                <div className="section-title-row">
                  <div>
                    <h4>Chronological Observations Ledger (Newest → Oldest)</h4>
                    <span className="section-subtitle">
                      Complete tabular record of all {rows.length} discrete sensor detections · Descending chronological order
                    </span>
                  </div>
                </div>

                <div className="table-responsive-wrapper">
                  <table className="temporal-obs-table">
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>Acquisition Time (UTC)</th>
                        <th>Latitude</th>
                        <th>Longitude</th>
                        <th>Brightness (T₄)</th>
                        <th>FRP</th>
                        <th>Confidence</th>
                        <th>Risk level · Score</th>
                        <th>Domain</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row, idx) => (
                        <TemporalLedgerRow key={row.sourceIndex} row={row} idx={idx} isSelected={idx === selectedObsIndex}
                          onSelectIndex={playback.select} onNavigate={selectWithArrowKeys} />
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}

          <section className="temporal-event-summary" aria-label="Whole-event summary">
            <h3>Whole-event summary</h3>
            <div className="event-summary-grid">
              <div className="summary-card">
                <span className="card-kicker">LATEST OBSERVATION</span>
                <strong className="card-value datetime-card-val">{formatObservationDateTime(latest)}</strong>
                <div className="card-footer">
                  <span className="time-ref-pill">Time Reference Anchor</span>
                </div>
              </div>

              <div className="summary-card">
                <span className="card-kicker">EARLIEST OBSERVATION</span>
                <strong className="card-value datetime-card-val">{formatObservationDateTime(earliest)}</strong>
                <div className="card-footer">
                  <span>Initial Detected Anomaly</span>
                </div>
              </div>

              <div className="summary-card">
                <span className="card-kicker">OBSERVATION COUNT</span>
                <strong className="card-value">{timeline.rows.length}</strong>
                <div className="card-footer">
                  <span>Discrete VIIRS Detections</span>
                </div>
              </div>

              <div className="summary-card">
                <span className="card-kicker">PERSISTENCE SPAN</span>
                <strong className="card-value">{persistenceDays == null ? "Unavailable" : persistenceDays + " days"}</strong>
                <div className="card-footer">
                  <span>{earliest == null ? "Acquisition dates unavailable" : formatObservationDate(earliest) + " → " + formatObservationDate(latest)}</span>
                </div>
              </div>

              <div className="summary-card">
                <span className="card-kicker">SPATIAL CENTROID</span>
                <strong className="card-value coords-val">
                  {formatTemporalCoordinates(centroid, 4)}
                </strong>
                <div className="card-footer">
                  <span>Center of Gravity</span>
                </div>
              </div>

              <div className="summary-card">
                <span className="card-kicker">PROTOTYPE RISK HEURISTIC</span>
                <strong className="card-value">
                  {eventRisk ?? "Unavailable"}{eventMeta.risk_level ? " · " + eventMeta.risk_level : ""}
                </strong>
                <div className="card-footer muted-disclaimer">
                  <span>Rule-based score</span>
                </div>
              </div>
            </div>
          </section>

          {/* 8. DATA PROVENANCE NOTICE (Requirements 12 & 13) */}
          <footer className="temporal-provenance-footer">
            <div className="provenance-item">
              <span className="prov-kicker">SENSOR & DATA PROVENANCE</span>
              <p>NASA FIRMS · VIIRS NOAA-20 NRT (375m active thermal anomaly resolution) · EOSDIS MODAPS</p>
            </div>
            <div className="provenance-item">
              <span className="prov-kicker">SCIENTIFIC & OPERATIONAL INTEGRITY</span>
              <p>
                An Event is a rule-based spatiotemporal grouping (3.0 km × 36 hours) of satellite detections, not an automatic confirmation of active open flame. Missing values strictly display as Unavailable without synthetic imputation.
              </p>
            </div>
          </footer>
        </>
      )}
    </div>
  );
}
