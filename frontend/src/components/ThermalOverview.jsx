import React, { useMemo } from "react";
import { readTemporalNumber } from "../utils/temporalExplorerView.js";

export default function ThermalOverview({ fires = [], demo = false }) {
  const windowLabel = demo ? "Eastern India demo archive" : "Selected FIRMS observation window";
  const stats = useMemo(() => {
    if (!fires || fires.length === 0) return null;

    let frpSum = 0;
    let frpCount = 0;
    let minFrp = Infinity;
    let maxFrp = -Infinity;

    let bSum = 0;
    let bCount = 0;
    let minBrightness = Infinity;
    let maxBrightness = -Infinity;

    let confHigh = 0;
    let confNominal = 0;
    let confLow = 0;
    let confOther = 0;

    for (const f of fires) {
      const frpVal = readTemporalNumber(f?.frp);
      if (frpVal !== null && frpVal >= 0) {
        frpSum += frpVal;
        frpCount++;
        if (frpVal < minFrp) minFrp = frpVal;
        if (frpVal > maxFrp) maxFrp = frpVal;
      }

      const bVal = readTemporalNumber(f?.bright_ti4) ?? readTemporalNumber(f?.brightness);
      if (bVal !== null && bVal >= 0) {
        bSum += bVal;
        bCount++;
        if (bVal < minBrightness) minBrightness = bVal;
        if (bVal > maxBrightness) maxBrightness = bVal;
      }

      const c = String(f?.confidence || f?.confidence_label || "").trim().toLowerCase();
      if (c === "h" || c === "high") {
        confHigh++;
      } else if (c === "n" || c === "nominal") {
        confNominal++;
      } else if (c === "l" || c === "low") {
        confLow++;
      } else {
        confOther++;
      }
    }

    return {
      total: fires.length,
      avgFrp: frpCount > 0 ? (frpSum / frpCount).toFixed(2) : null,
      minFrp: frpCount > 0 ? `${minFrp.toFixed(2)} MW` : "Unavailable",
      maxFrp: frpCount > 0 ? `${maxFrp.toFixed(2)} MW` : "Unavailable",
      avgBrightness: bCount > 0 ? (bSum / bCount).toFixed(1) : null,
      minBrightness: bCount > 0 ? `${minBrightness.toFixed(1)} K` : "Unavailable",
      maxBrightness: bCount > 0 ? `${maxBrightness.toFixed(1)} K` : "Unavailable",
      confHigh,
      confNominal,
      confLow,
      confOther,
      highPct: fires.length > 0 ? ((confHigh / fires.length) * 100).toFixed(1) : "0",
      nominalPct: fires.length > 0 ? ((confNominal / fires.length) * 100).toFixed(1) : "0",
      lowPct: fires.length > 0 ? ((confLow / fires.length) * 100).toFixed(1) : "0"
    };
  }, [fires]);

  if (!stats) {
    return (
      <div className="dashboard-panel">
        <div className="panel-title-row">
          <h3>Thermal Activity Overview</h3>
          <span className="window-pill">{windowLabel}</span>
        </div>
        <div className="panel-empty-state">No thermal observations in the selected dataset and window.</div>
      </div>
    );
  }

  return (
    <div className="dashboard-panel thermal-overview-panel">
      <div className="panel-title-row">
        <div>
          <h3>Thermal Activity Overview</h3>
          <p className="panel-subtitle">
            Statistics for the loaded observations with reported measurements
          </p>
        </div>
        <span className="window-pill">{windowLabel}</span>
      </div>

      <div className="thermal-stats-grid">
        {/* Fire Radiative Power */}
        <div className="stat-card">
          <div className="stat-label">FIRE RADIATIVE POWER (FRP)</div>
          <div className="stat-main-metric">
            <span className={stats.avgFrp === null ? "stat-unit" : "stat-big-val"}>{stats.avgFrp ?? "Unavailable"}</span>
            {stats.avgFrp !== null && <span className="stat-unit">MW avg</span>}
          </div>
          <div className="stat-sub-metrics">
            <span>Min: <strong>{stats.minFrp}</strong></span>
            <span>•</span>
            <span>Max: <strong>{stats.maxFrp}</strong></span>
          </div>
        </div>

        {/* Brightness Temperature */}
        <div className="stat-card">
          <div className="stat-label">BRIGHTNESS TEMPERATURE (4µm)</div>
          <div className="stat-main-metric">
            <span className={stats.avgBrightness === null ? "stat-unit" : "stat-big-val"}>{stats.avgBrightness ?? "Unavailable"}</span>
            {stats.avgBrightness !== null && <span className="stat-unit">K avg</span>}
          </div>
          <div className="stat-sub-metrics">
            <span>Min: <strong>{stats.minBrightness}</strong></span>
            <span>•</span>
            <span>Max: <strong>{stats.maxBrightness}</strong></span>
          </div>
        </div>

        {/* Confidence Breakdown */}
        <div className="stat-card">
          <div className="stat-label">OBSERVATION CONFIDENCE</div>
          <div className="confidence-bars">
            <div className="conf-bar-row">
              <span className="conf-name">Nominal</span>
              <div className="bar-track">
                <div
                  className="bar-fill nominal-fill"
                  style={{ width: `${stats.nominalPct}%` }}
                />
              </div>
              <span className="conf-val">{stats.confNominal} ({stats.nominalPct}%)</span>
            </div>

            <div className="conf-bar-row">
              <span className="conf-name">High</span>
              <div className="bar-track">
                <div
                  className="bar-fill high-fill"
                  style={{ width: `${stats.highPct}%` }}
                />
              </div>
              <span className="conf-val">{stats.confHigh} ({stats.highPct}%)</span>
            </div>

            <div className="conf-bar-row">
              <span className="conf-name">Low</span>
              <div className="bar-track">
                <div
                  className="bar-fill low-fill"
                  style={{ width: `${stats.lowPct}%` }}
                />
              </div>
              <span className="conf-val">{stats.confLow} ({stats.lowPct}%)</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

