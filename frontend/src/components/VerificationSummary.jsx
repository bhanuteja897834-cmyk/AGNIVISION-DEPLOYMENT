import React from "react";

const LABEL_BADGES = {
  ACTIVE_FIRE: { icon: "🔥", label: "Active Fire", color: "#dc2626", bg: "#fef2f2" },
  INDUSTRIAL_HEAT: { icon: "🏭", label: "Industrial Heat", color: "#ea580c", bg: "#fff7ed" },
  AGRICULTURAL_BURNING: { icon: "🌾", label: "Agricultural Burning", color: "#ca8a04", bg: "#fefce8" },
  WILDLAND_FIRE: { icon: "🌲", label: "Wildland Fire", color: "#16a34a", bg: "#f0fdf4" },
  UNKNOWN: { icon: "❔", label: "Unknown", color: "#64748b", bg: "#f8fafc" }
};

function getEventId(item) {
  return item?.event_id || item?.features?.event_id || item?.event?.event_id || null;
}

function getFrpDisplay(item) {
  const features = item?.features || {};
  const thermal = item?.ai_snapshot?.evidence?.thermal || {};

  const candidates = [
    features.frp_avg,
    features.mean_frp_mw,
    features.frp,
    thermal.mean_frp_mw,
    thermal.max_frp_mw
  ];

  for (const val of candidates) {
    if (val !== null && val !== undefined && val !== "") {
      const n = Number(val);
      if (Number.isFinite(n)) {
        return `${n.toFixed(2)} MW`;
      }
    }
  }
  return "N/A";
}

function getBrightnessDisplay(item) {
  const features = item?.features || {};
  const thermal = item?.ai_snapshot?.evidence?.thermal || {};

  const candidates = [
    features.brightness_avg,
    features.mean_brightness_k,
    features.brightness,
    thermal.mean_brightness_k,
    thermal.max_brightness_k
  ];

  for (const val of candidates) {
    if (val !== null && val !== undefined && val !== "") {
      const n = Number(val);
      if (Number.isFinite(n)) {
        return `${n.toFixed(1)} K`;
      }
    }
  }
  return "N/A";
}

function getBuildingsDisplay(item) {
  const features = item?.features || {};
  const osm = item?.ai_snapshot?.evidence?.osm_context || {};

  if (features.buildings_5km !== undefined && features.buildings_5km !== null) {
    return String(features.buildings_5km);
  }
  if (osm.total_infrastructure_count !== undefined && osm.total_infrastructure_count !== null) {
    return String(osm.total_infrastructure_count);
  }
  return "0";
}

function getTemporalDisplay(item) {
  const event = item?.event || {};
  const features = item?.features || {};
  const temporal = item?.ai_snapshot?.evidence?.temporal || {};
  const thermal = item?.ai_snapshot?.evidence?.thermal || {};

  // 1. If discrete acquisition date is available
  if (event.acq_date) {
    const timeStr = event.acq_time ? String(event.acq_time).trim().padStart(4, "0") : null;
    const formattedTime = timeStr && timeStr.length >= 4 ? `${timeStr.slice(0, 2)}:${timeStr.slice(2, 4)} UTC` : "";
    return `Acquired: ${event.acq_date}${formattedTime ? ` · ${formattedTime}` : ""} (${event.source || "NASA FIRMS"})`;
  }

  // 2. If multi-day persistence / cluster information is available
  const persistenceDays = features.persistence_days || temporal.persistence_days || temporal.distinct_days;
  const obsCount = features.observation_count || thermal.observation_count;
  const durationHours = temporal.duration_hours;

  if (persistenceDays && persistenceDays > 1) {
    const obsLabel = obsCount ? ` (${obsCount} obs)` : "";
    const durLabel = durationHours && durationHours > 0 ? ` · ${Number(durationHours).toFixed(1)}h` : "";
    return `Persistent Event · ${persistenceDays} days${obsLabel}${durLabel}`;
  }

  if (obsCount && obsCount > 1) {
    return `Clustered Event · ${obsCount} observations (1 day)`;
  }

  if (obsCount === 1 || persistenceDays === 1) {
    return `Single-day Event · 1 observation`;
  }

  // 3. Fallback to review date if available
  if (item?.verified_at) {
    const d = new Date(item.verified_at);
    const dStr = isNaN(d.getTime()) ? String(item.verified_at) : d.toLocaleDateString();
    return `Reviewed Event · ${dStr} (${event.source || "NASA FIRMS"})`;
  }

  return "Observation Context Unavailable";
}

export default function VerificationSummary({
  verifiedEvents = [],
  loading = false,
  onInspectCoordinates
}) {
  return (
    <div className="dashboard-panel verification-summary-panel">
      <div className="panel-title-row">
        <div>
          <h3>Human Verification</h3>
          <p className="panel-subtitle">
            Analyst-verified classifications collected via /verify-event for operational auditability
          </p>
        </div>
        <span className="source-pill">Verified Analyst Records</span>
      </div>

      <div className="verification-explanation-banner">
        <span className="banner-icon">ℹ</span>
        <p>
          These records represent manual human classifications. They are <strong>not</strong> model predictions or automated AI outputs.
        </p>
      </div>

      {loading ? (
        <div className="panel-empty-state">Loading verification records…</div>
      ) : verifiedEvents.length === 0 ? (
        <div className="panel-empty-state">
          No human-verified events in dataset yet. Operators can verify events using the Incident Inspection panel.
        </div>
      ) : (
        <div className="table-responsive">
          <table className="observation-table verification-table">
            <thead>
              <tr>
                <th>Observation / Event</th>
                <th>Human Label</th>
                <th>Review Date</th>
                <th>Context Features</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {verifiedEvents.map((item, index) => {
                const event = item?.event || {};
                const label = item?.label || "UNKNOWN";
                const badge = LABEL_BADGES[label] || LABEL_BADGES.UNKNOWN;
                const lat = Number(event?.latitude);
                const lon = Number(event?.longitude);

                const eventId = getEventId(item);
                const stateName = item?.features?.state || item?.ai_snapshot?.evidence?.geographic?.state || null;
                const temporalDisplay = getTemporalDisplay(item);
                const frpDisplay = getFrpDisplay(item);
                const brightnessDisplay = getBrightnessDisplay(item);
                const buildingsDisplay = getBuildingsDisplay(item);

                return (
                  <tr key={`verified-${index}-${event?.latitude}-${event?.longitude}-${item?.verified_at}`}>
                    <td>
                      <div className="verified-obs-cell">
                        <div style={{ display: "flex", alignItems: "center", gap: "6px", marginBottom: "2px" }}>
                          {eventId ? (
                            <strong style={{ color: "#ea580c", fontFamily: "monospace", fontSize: "13px" }}>
                              {eventId}
                            </strong>
                          ) : (
                            <span style={{ fontSize: "11px", color: "#64748b", fontStyle: "italic" }}>
                              Discrete Observation
                            </span>
                          )}
                          {stateName && (
                            <span style={{ fontSize: "10px", color: "#475569", background: "#f1f5f9", padding: "1px 5px", borderRadius: "4px", fontWeight: "600" }}>
                              {stateName}
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: "12px", color: "#334155" }}>
                          {Number.isFinite(lat) ? lat.toFixed(5) : "—"},{" "}
                          {Number.isFinite(lon) ? lon.toFixed(5) : "—"}
                        </div>
                        <small style={{ color: "#64748b", marginTop: "2px", display: "block" }}>
                          {temporalDisplay}
                        </small>
                      </div>
                    </td>
                    <td>
                      <span
                        className="human-label-badge"
                        style={{
                          color: badge.color,
                          backgroundColor: badge.bg,
                          borderColor: badge.color
                        }}
                      >
                        {badge.icon} {badge.label}
                      </span>
                    </td>
                    <td>
                      <span className="time-cell">
                        {item?.verified_at
                          ? new Date(item.verified_at).toLocaleString()
                          : "Unknown"}
                      </span>
                    </td>
                    <td>
                      <div className="features-preview">
                        <span>FRP: {frpDisplay}</span>
                        <span>•</span>
                        <span>Bright: {brightnessDisplay}</span>
                        <span>•</span>
                        <span>Buildings (5km): {buildingsDisplay}</span>
                      </div>
                    </td>
                    <td>
                      {Number.isFinite(lat) && Number.isFinite(lon) && onInspectCoordinates && (
                        <button
                          type="button"
                          className="inspect-btn"
                          onClick={() => onInspectCoordinates(lat, lon)}
                        >
                          View Map
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

