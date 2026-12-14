import React from "react";
import DashboardIcon from "./DashboardIcon";
import { formatDisplayUtc } from "../utils/dateUtils.js";
import { readTemporalNumber } from "../utils/temporalExplorerView.js";

const waterDomains = ["INLAND_WATER", "OFFSHORE_MARINE", "COASTAL_NEAR_SHORE"];

export default function RecentNotifications({ fires, verifiedEvents, loading, unavailable, onInspectObservation }) {
  const critical = fires.filter((fire) => String(fire.risk_level).toLowerCase() === "critical");
  const high = fires.filter((fire) => String(fire.risk_level).toLowerCase() === "high");
  const water = fires.filter((fire) => waterDomains.includes(fire.geographic_validation?.domain));
  const lastVerification = verifiedEvents.at(-1);
  const alerts = [];

  if (critical.length) {
    const strongest = critical.reduce((top, item) =>
      (readTemporalNumber(item.frp) ?? -Infinity) > (readTemporalNumber(top.frp) ?? -Infinity) ? item : top);
    const peakFrp = readTemporalNumber(strongest.frp);
    alerts.push({ type: "critical", icon: "risk", title: critical.length + " critical detections",
      description: (peakFrp === null ? "FRP unavailable" : `Peak FRP ${peakFrp.toFixed(1)} MW`) + " · " +
        (strongest.geographic_validation?.state || strongest.state || "State unassigned"), fire: strongest });
  }
  if (high.length) alerts.push({ type: "high", icon: "activity", title: high.length + " high-risk detections",
    description: "Elevated thermal activity in this window.", fire: high[0] });
  if (water.length) alerts.push({ type: "high", icon: "layers", title: water.length + " water-domain detections",
    description: "Inland, coastal or offshore observations.", fire: water[0] });
  if (fires.length) alerts.push({ type: "info", icon: "satellite", title: "Observation results",
    description: fires.length.toLocaleString("en-IN") + " records in the current selection.", fire: fires[0] });
  if (lastVerification) alerts.push({ type: "success", icon: "verify", title: "Latest verification",
    description: String(lastVerification.label || "Classified").replace(/_/g, " "),
    time: lastVerification.verified_at && formatDisplayUtc(lastVerification.verified_at) });

  return (
    <section className="dashboard-panel dashboard-queue" aria-labelledby="dashboard-queue-title">
      <div className="panel-title-row">
        <div><h3 id="dashboard-queue-title">Monitoring queue</h3><p className="panel-subtitle">Detections and verification activity</p></div>
        {!loading && !unavailable && <span className="dashboard-queue-count">{alerts.length} items</span>}
      </div>
      {(loading || unavailable) && <p className="panel-empty-state" role="status">{loading ? "Loading observation alerts…" : "Observation alerts are unavailable."}</p>}
      {alerts.length ? (
        <ul className="dashboard-queue-list">
          {alerts.map(({ type, icon, title, description, fire, time }) => (
            <li key={title} data-tone={type}>
              <span className="dashboard-queue-icon"><DashboardIcon name={icon} size={17} /></span>
              <div><strong>{title}</strong><span>{description}</span>{(fire?.acq_date || time) && <small>{fire?.acq_date || time}</small>}</div>
              {fire && <button type="button" className="dashboard-icon-button" aria-label={"Inspect " + title.toLowerCase()}
                onClick={() => onInspectObservation(fire)}><DashboardIcon name="arrow" size={16} /></button>}
            </li>
          ))}
        </ul>
      ) : !loading && !unavailable && <p className="panel-empty-state">No detection alerts or verification updates in this window.</p>}
    </section>
  );
}
