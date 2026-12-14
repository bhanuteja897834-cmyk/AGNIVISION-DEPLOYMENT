import React from "react";

const LABEL_BADGES = {
  ACTIVE_FIRE: { icon: "🔥", label: "Active Fire", color: "#dc2626", bg: "#fef2f2" },
  INDUSTRIAL_HEAT: { icon: "🏭", label: "Industrial Heat", color: "#ea580c", bg: "#fff7ed" },
  AGRICULTURAL_BURNING: { icon: "🌾", label: "Agricultural Burning", color: "#ca8a04", bg: "#fefce8" },
  WILDLAND_FIRE: { icon: "🌲", label: "Wildland Fire", color: "#16a34a", bg: "#f0fdf4" },
  UNKNOWN: { icon: "❔", label: "Unknown", color: "#64748b", bg: "#f8fafc" }
};

function getAcquisitionDisplay(event) {
  if (!event.acq_date) return null;

  const rawTime = event.acq_time?.trim() || "";
  const time = /^\d{1,4}$/.test(rawTime) ? rawTime.padStart(4, "0") : null;
  return time
    ? `Acquired ${event.acq_date} at ${time.slice(0, 2)}:${time.slice(2, 4)} UTC`
    : `Acquired ${event.acq_date}`;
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
            Public summaries of analyst-verified events
          </p>
        </div>
        <span className="source-pill">Verified Analyst Records</span>
      </div>

      <div className="verification-explanation-banner">
        <span className="banner-icon">ℹ</span>
        <p>
          The labels show the analyst’s recorded classification.
        </p>
      </div>

      {loading ? (
        <div className="panel-empty-state">Loading verification records…</div>
      ) : verifiedEvents.length === 0 ? (
        <div className="panel-empty-state">
          No human-verified events are available yet.
        </div>
      ) : (
        <div className="table-responsive">
          <table className="observation-table verification-table">
            <thead>
              <tr>
                <th>Observation / Event</th>
                <th>Human Label</th>
                <th>Review Date</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {verifiedEvents.map((item, index) => {
                const event = item?.event || {};
                const label = item?.label || "UNKNOWN";
                const badge = LABEL_BADGES[label] || LABEL_BADGES.UNKNOWN;
                const lat = event.latitude;
                const lon = event.longitude;
                const eventId = item?.event_id;
                const acquisitionDisplay = getAcquisitionDisplay(event);

                return (
                  <tr key={`verified-${index}-${event?.latitude}-${event?.longitude}-${item?.verified_at}`}>
                    <td>
                      <div className="verified-obs-cell">
                        <div style={{ display: "flex", alignItems: "center", gap: "6px", marginBottom: "2px" }}>
                          {eventId ? (
                            <strong style={{ color: "var(--dash-accent, #ea580c)", fontFamily: "monospace", fontSize: "13px" }}>
                              {eventId}
                            </strong>
                          ) : (
                            <span style={{ fontSize: "11px", color: "var(--dash-muted, #64748b)", fontStyle: "italic" }}>
                              Discrete Observation
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: "12px", color: "var(--dash-text, #334155)" }}>
                          {Number.isFinite(lat) ? lat.toFixed(5) : "—"},{" "}
                          {Number.isFinite(lon) ? lon.toFixed(5) : "—"}
                        </div>
                        {acquisitionDisplay && (
                          <small style={{ color: "var(--dash-muted, #64748b)", marginTop: "2px", display: "block" }}>
                            {acquisitionDisplay}
                          </small>
                        )}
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

