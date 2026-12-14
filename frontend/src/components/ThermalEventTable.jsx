import React, { useState, useMemo } from "react";
import { mapCoordinates } from "../utils/geoMapView.js";
import { observationAcquisitionLabels } from "../utils/temporalExplorer.js";
import { readTemporalNumber } from "../utils/temporalExplorerView.js";

const measurementFormat = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });

function formatMeasurement(value, unit) {
  const number = readTemporalNumber(value);
  return number === null ? "Unavailable" : `${measurementFormat.format(number)} ${unit}`;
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

function confidenceLabel(val) {
  if (val === null || val === undefined || val === "") return "—";
  const s = String(val).trim().toLowerCase();
  if (s === "l" || s === "low") return "Low";
  if (s === "n" || s === "nominal") return "Nominal";
  if (s === "h" || s === "high") return "High";
  return String(val);
}

export default function ThermalEventTable({
  fires = [],
  onSelectObservation,
  selectedFire
}) {
  const [page, setPage] = useState(1);
  const pageSize = 15;
  const [filterState, setFilterState] = useState("ALL");
  const [filterRisk, setFilterRisk] = useState("ALL");
  const [filterDomain, setFilterDomain] = useState("ALL");

  // Extract available filter values
  const availableStates = useMemo(() => {
    const s = new Set();
    for (const f of fires) {
      const st = f?.geographic_validation?.state || f?.state;
      if (st && st !== "Not applicable" && st !== "Unassigned") s.add(st);
    }
    return Array.from(s).sort();
  }, [fires]);

  const filteredFires = useMemo(() => {
    return fires.filter((f) => {
      const st = f?.geographic_validation?.state || f?.state;
      if (filterState !== "ALL" && st !== filterState) {
        return false;
      }
      if (filterRisk !== "ALL" && f?.risk_level !== filterRisk) {
        return false;
      }
      const dom = f?.geographic_validation?.domain || f?.domain;
      if (filterDomain !== "ALL" && dom !== filterDomain) {
        return false;
      }
      return true;
    });
  }, [fires, filterState, filterRisk, filterDomain]);

  const totalPages = Math.ceil(filteredFires.length / pageSize) || 1;
  const currentPage = Math.min(page, totalPages);
  const startIndex = (currentPage - 1) * pageSize;
  const paginatedFires = filteredFires.slice(startIndex, startIndex + pageSize);

  return (
    <div className="dashboard-panel thermal-table-panel">
      <div className="panel-title-row">
        <div>
          <h3>Thermal observations</h3>
          <p className="panel-subtitle">
            Individual detections in the selected dataset
          </p>
        </div>
        <div className="table-filter-toolbar">
          <select
            name="observation-state"
            aria-label="Filter observations by state"
            value={filterState}
            onChange={(e) => {
              setFilterState(e.target.value);
              setPage(1);
            }}
            className="table-filter-select"
          >
            <option value="ALL">All States ({availableStates.length})</option>
            {availableStates.map((st) => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </select>

          <select
            name="observation-risk"
            aria-label="Filter observations by risk"
            value={filterRisk}
            onChange={(e) => {
              setFilterRisk(e.target.value);
              setPage(1);
            }}
            className="table-filter-select"
          >
            <option value="ALL">All Risk Levels</option>
            <option value="Critical">Critical</option>
            <option value="High">High</option>
            <option value="Moderate">Moderate</option>
            <option value="Low">Low</option>
          </select>

          <select
            name="observation-domain"
            aria-label="Filter observations by domain"
            value={filterDomain}
            onChange={(e) => {
              setFilterDomain(e.target.value);
              setPage(1);
            }}
            className="table-filter-select"
          >
            <option value="ALL">All Domains</option>
            <option value="LAND">LAND</option>
            <option value="INLAND_WATER">INLAND WATER</option>
            <option value="COASTAL_NEAR_SHORE">COASTAL</option>
            <option value="OFFSHORE_MARINE">MARINE</option>
          </select>
        </div>
      </div>

      <div className="table-responsive" role="region" aria-label="Thermal observation table" tabIndex={0}>
        <table className="observation-table">
          <thead>
            <tr>
              <th>Observation</th>
              <th>Location</th>
              <th>State</th>
              <th>Domain</th>
              <th>FRP</th>
              <th>Brightness</th>
              <th>Confidence</th>
              <th>Risk</th>
              <th>Acquisition Time</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {paginatedFires.length === 0 ? (
              <tr>
                <td colSpan="10" className="table-empty-cell">
                  No observations match the selected criteria.
                </td>
              </tr>
            ) : (
              paginatedFires.map((fire, idx) => {
                const globalIndex = startIndex + idx + 1;
                const isSelected = selectedFire === fire;
                const coordinates = mapCoordinates(fire?.latitude, fire?.longitude);
                const acquisition = observationAcquisitionLabels(fire);
                const geo = fire?.geographic_validation;
                const level = fire?.risk_level || "Unassessed";

                return (
                  <tr
                    key={`obs-${globalIndex}-${fire?.latitude}-${fire?.longitude}-${fire?.acq_time}`}
                    className={`observation-row ${isSelected ? "selected-row" : ""}`}
                    onClick={() => onSelectObservation && onSelectObservation(fire)}
                  >
                    <td>
                      <span className="obs-tag">
                        Obs #{String(globalIndex).padStart(3, "0")}
                      </span>
                    </td>
                    <td>
                      <span className="coord-text">
                        {coordinates ? `${coordinates.lat.toFixed(4)}, ${coordinates.lon.toFixed(4)}` : "Unavailable"}
                      </span>
                    </td>
                    <td>
                      <span className="state-cell">
                        {geo?.state || fire?.state || "Unassigned"}
                      </span>
                    </td>
                    <td>
                      <span className={`domain-chip chip-${geo?.domain || fire?.domain || "UNKNOWN"}`}>
                        {geo?.domain || fire?.domain || "UNKNOWN"}
                      </span>
                    </td>
                    <td>
                      <strong>{formatMeasurement(fire?.frp, "MW")}</strong>
                    </td>
                    <td>
                      <span>{formatMeasurement(fire?.bright_ti4 ?? fire?.brightness, "K")}</span>
                    </td>
                    <td>
                      <span className="conf-cell">
                        {confidenceLabel(fire?.confidence_label || fire?.confidence)}
                      </span>
                    </td>
                    <td>
                      <span className={`risk-badge-cell ${riskClass(level)}`}>
                        {level}{fire?.risk_score !== undefined && fire?.risk_score !== null ? ` (${fire.risk_score})` : ""}
                      </span>
                    </td>
                    <td>
                      <span className="time-cell">
                        {acquisition.date}{" "}
                        {acquisition.time !== "Unavailable" && <small>{acquisition.time}</small>}
                      </span>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="inspect-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (onSelectObservation) onSelectObservation(fire);
                        }}
                      >
                        Inspect
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination Footer */}
      <div className="table-pagination-footer">
        <span className="pagination-info">
          Showing <strong>{paginatedFires.length > 0 ? startIndex + 1 : 0}</strong> to{" "}
          <strong>{Math.min(startIndex + pageSize, filteredFires.length)}</strong> of{" "}
          <strong>{filteredFires.length}</strong> observations
        </span>

        <div className="pagination-controls">
          <button
            type="button"
            className="page-btn"
            disabled={currentPage <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            Previous
          </button>
          <span className="page-current">
            Page {currentPage} of {totalPages}
          </span>
          <button
            type="button"
            className="page-btn"
            disabled={currentPage >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
          >
            Next
          </button>
        </div>
      </div>
    </div>
  );
}

