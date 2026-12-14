import React, { useState, useEffect, useCallback, useRef } from "react";
import TimelinePlaybackControl from "./TimelinePlaybackControl";
import { fetchFIRMSSyncStatus, triggerFIRMSSync } from "../api/firmsApi.js";
import { formatDisplayDate } from "../utils/dateUtils.js";
import { describeMonitoring } from "../utils/dashboardMonitoring.js";
import { useAuth } from "../auth/AuthProvider.jsx";

/**
 * Compact date-range filtering control and temporal playback scrubber for NASA FIRMS Hotspots.
 * Designed to integrate natively into AGNIVISION's GIS map sidebar.
 */
export default function TemporalFirmsControl({
  startDate,
  endDate,
  playbackDate,
  playbackDates = [],
  isPlaying = false,
  togglePlay,
  nextDay,
  prevDay,
  setPlaybackDate,
  total,
  loading,
  error,
  activePreset,
  selectPreset,
  applyCustomRange,
  retry,
  validationError
}) {
  const auth = useAuth();
  const syncBlock = auth.block("firms:sync", true);
  const [localStart, setLocalStart] = useState(startDate);
  const [localEnd, setLocalEnd] = useState(endDate);
  const [customFormError, setCustomFormError] = useState(null);

  const [syncState, setSyncState] = useState({ phase: "loading" });
  const [syncingNow, setSyncingNow] = useState(false);
  const [syncFeedback, setSyncFeedback] = useState(null);
  const lastCompletedAt = useRef(undefined);
  const statusRequest = useRef(null);

  const loadSyncStatus = useCallback(async (refreshOnCompletion = true) => {
    statusRequest.current?.abort();
    const controller = new AbortController();
    statusRequest.current = controller;
    try {
      const data = await fetchFIRMSSyncStatus({ signal: controller.signal });
      if (controller.signal.aborted) return;
      if (data?.status !== "success") {
        setSyncState({ phase: "error" });
        return;
      }
      setSyncState({ phase: "done", data });
      const completedAt = data.last_sync_completed_at || null;
      if (refreshOnCompletion && completedAt && lastCompletedAt.current !== undefined &&
          completedAt !== lastCompletedAt.current) {
        if (data.last_sync_inserted > 0) setSyncFeedback({ text: "+" + data.last_sync_inserted + " new", tone: "success" });
        retry();
      }
      lastCompletedAt.current = completedAt;
    } catch {
      if (!controller.signal.aborted) setSyncState({ phase: "error" });
    }
  }, [retry]);

  useEffect(() => {
    loadSyncStatus();
    const interval = setInterval(loadSyncStatus, 15000);
    return () => {
      clearInterval(interval);
      statusRequest.current?.abort();
    };
  }, [loadSyncStatus]);

  const monitor = describeMonitoring(syncState, { phase: "error" });
  const syncBusy = syncingNow || syncState.data?.is_syncing === true || syncState.data?.last_sync_status === "running";
  const handleSyncNow = async () => {
    if (syncBlock || syncBusy) return;
    setSyncingNow(true);
    setSyncFeedback(null);
    try {
      const result = await triggerFIRMSSync(auth.request, { days: 3 });
      setSyncFeedback({
        text: result.status === "partial_error" ? "Partial sync. " + result.inserted + " new records." : result.inserted + " new records.",
        tone: result.status === "partial_error" ? "warning" : "success"
      });
      await loadSyncStatus(false);
      retry();
    } catch (error) {
      setSyncFeedback({ text: error.message || "Sync failed.", tone: "warning" });
    } finally {
      setSyncingNow(false);
    }
  };

  const presets = [
    { key: "TODAY", label: "TODAY" },
    { key: "3D", label: "3 DAYS" },
    { key: "7D", label: "7 DAYS" },
    { key: "10D", label: "10 DAYS" },
    { key: "30D", label: "30 DAYS" },
    { key: "CUSTOM", label: "CUSTOM" }
  ];

  const handlePresetClick = (key) => {
    setCustomFormError(null);
    selectPreset(key);
    if (key === "CUSTOM") {
      setLocalStart(startDate);
      setLocalEnd(endDate);
    }
  };

  const handleCustomSubmit = (e) => {
    e.preventDefault();
    if (!localStart || !localEnd) {
      setCustomFormError("Both start and end dates are required.");
      return;
    }
    if (localStart > localEnd) {
      setCustomFormError("Start date must be earlier than or equal to end date.");
      return;
    }
    setCustomFormError(null);
    applyCustomRange(localStart, localEnd);
  };

  // Format date display (e.g. 28 Sep 2026)
  const formatFriendlyDate = (dateStr) => formatDisplayDate(dateStr);

  return (
    <section className="control-panel temporal-firms-panel" aria-label="FIRMS Temporal Hotspot Controls">
      <div className="panel-heading">
        <span>Observation window</span>
      </div>

      {/* QUICK PRESETS */}
      <div className="firms-presets-row" role="group" aria-label="Date range quick presets">
        {presets.map(({ key, label }) => {
          const isActive = activePreset === key;
          return (
            <button
              key={key}
              type="button"
              className={`firms-preset-btn ${isActive ? "active" : ""}`}
              onClick={() => handlePresetClick(key)}
              aria-pressed={isActive}
              title={`Select ${label}`}
            >
              {label}
            </button>
          );
        })}
      </div>

      {/* CUSTOM DATE FORM */}
      {activePreset === "CUSTOM" && (
        <form className="firms-custom-form" onSubmit={handleCustomSubmit}>
          <div className="firms-date-inputs">
            <div className="firms-date-field">
              <label htmlFor="firms-start-date">START DATE</label>
              <input
                id="firms-start-date"
                type="date"
                value={localStart}
                onChange={(e) => {
                  setLocalStart(e.target.value);
                  setCustomFormError(null);
                }}
                required
              />
            </div>
            <div className="firms-date-field">
              <label htmlFor="firms-end-date">END DATE</label>
              <input
                id="firms-end-date"
                type="date"
                value={localEnd}
                onChange={(e) => {
                  setLocalEnd(e.target.value);
                  setCustomFormError(null);
                }}
                required
              />
            </div>
          </div>

          {(customFormError || validationError) && (
            <div className="firms-validation-msg" role="alert">
              ⚠️ {customFormError || validationError}
            </div>
          )}

          <button type="submit" className="firms-apply-btn" disabled={loading}>
            {loading ? "Loading…" : "APPLY RANGE"}
          </button>
        </form>
      )}

      {/* TIMELINE PLAYBACK / SCRUBBER CONTROL (STAGE 2B) */}
      <TimelinePlaybackControl
        startDate={startDate}
        endDate={endDate}
        playbackDate={playbackDate}
        playbackDates={playbackDates}
        isPlaying={isPlaying}
        togglePlay={togglePlay}
        nextDay={nextDay}
        prevDay={prevDay}
        setPlaybackDate={setPlaybackDate}
        loading={loading}
        total={total}
      />

      {/* STATUS & SUMMARY */}
      <div className="firms-summary-box">
        {loading ? (
          <div className="firms-loading-indicator">
            <span className="firms-spinner" aria-hidden="true" />
            <span>Loading hotspots for {playbackDate || startDate}…</span>
          </div>
        ) : error ? (
          <div className="firms-error-state" role="alert">
            <div className="firms-error-msg">⚠️ {error}</div>
            <button type="button" className="firms-retry-btn" onClick={retry}>
              Retry
            </button>
          </div>
        ) : total === 0 ? (
          <div className="firms-empty-state">
            <strong>NO FIRMS HOTSPOTS</strong>
            <p>No thermal observations were returned for the selected date.</p>
          </div>
        ) : (
          <div className="firms-count-display">
            <div className="firms-count-row">
              <strong className="firms-count-number">{total.toLocaleString()}</strong>
              <span className="firms-count-label">OBSERVATIONS</span>
            </div>
            <div className="firms-date-badge">
              Active: {playbackDate || startDate}
            </div>
            {startDate !== endDate && (
              <div className="firms-range-subbadge">
                Window: {formatFriendlyDate(startDate)} → {formatFriendlyDate(endDate)}
              </div>
            )}
          </div>
        )}
      </div>

      <section className="geo-sync-status" aria-label="NASA FIRMS sync status">
        <div className="geo-sync-heading">
          <h3>FIRMS sync</h3>
          <span className="geo-state-pill" data-tone={syncBusy ? "blue" : monitor.tone}>
            {syncBusy ? "Sync in progress" : monitor.label}
          </span>
        </div>
        <dl>
          <div><dt>Auto-sync</dt><dd>{monitor.scheduler}</dd></div>
          <div><dt>Last success</dt><dd>{monitor.lastSuccess}</dd></div>
          <div><dt>Next sync</dt><dd>{monitor.nextSync}</dd></div>
          <div><dt>Freshness</dt><dd>{monitor.freshness}</dd></div>
        </dl>
        <button type="button" className="geo-action" onClick={handleSyncNow} disabled={Boolean(syncBlock) || syncBusy}
          aria-describedby={syncBlock ? "manual-sync-access" : undefined}>
          {syncingNow ? "Syncing…" : "Sync now"}
        </button>
        {syncFeedback && <p role="status" data-tone={syncFeedback.tone}>{syncFeedback.text}</p>}
        {syncBlock && <p id="manual-sync-access" className="geo-note">{syncBlock}</p>}
      </section>
    </section>
  );
}
