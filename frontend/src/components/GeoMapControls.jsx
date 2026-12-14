import React, { memo, useMemo, useState } from "react";
import DashboardIcon from "./DashboardIcon";
import { RISK_COLORS, CLUSTER_COLORS, mapCoordinates, parseMapCoordinates } from "../utils/geoMapView.js";

const panes = [["incidents", "radar", "Detections"], ["layers", "layers", "Layers"], ["playback", "timeline", "Playback"]];
const names = { critical: "Critical", high: "High", moderate: "Moderate", low: "Low", unassessed: "Unassessed" };
const assetLayers = [["zones", "Proximity rings"], ["industrial", "Industrial facilities"],
  ["architecture", "Buildings"], ["roads", "Roads"], ["hospitals", "Hospitals"],
  ["schools", "Schools"], ["power", "Power infrastructure"]];

export function GeoToolbar({ pane, togglePane, playbackDate, onNavigate, onReset }) {
  const [search, setSearch] = useState("");
  const [error, setError] = useState(false);

  return (
    <header className="geo-toolbar">
      <div className="geo-title">
        <span className="geo-title-icon"><DashboardIcon name="map" size={22} /></span>
        <div><h1>Geo Map</h1><p>{playbackDate || "Observation date unavailable"}</p></div>
      </div>
      <form className="geo-coordinate-search" onSubmit={(event) => {
        event.preventDefault();
        const coordinates = parseMapCoordinates(search);
        setError(coordinates === null);
        if (coordinates) onNavigate(coordinates);
      }}>
        <label htmlFor="geo-coordinates">Coordinates</label>
        <div>
          <DashboardIcon name="search" size={16} />
          <input id="geo-coordinates" name="coordinates" placeholder="Latitude, longitude" autoComplete="off"
            value={search} aria-invalid={error} aria-describedby={error ? "geo-coordinate-error" : undefined}
            onChange={(event) => { setSearch(event.target.value); setError(false); }} />
          <button type="submit" className="geo-action">Go</button>
        </div>
        {error && <p id="geo-coordinate-error" role="alert">Enter latitude from −90 to 90 and longitude from −180 to 180, separated by a comma.</p>}
      </form>
      <div className="geo-tools" role="group" aria-label="Map tools">
        <button type="button" className="geo-action geo-fit" onClick={onReset} title="Fit India overview">
          <DashboardIcon name="expand" size={16} /><span>Fit India</span>
        </button>
        {panes.map(([id, icon, label]) => (
          <button key={id} type="button" className="geo-action" onClick={() => togglePane(id)}
            aria-pressed={pane === id} aria-controls="geo-panel">
            <DashboardIcon name={icon} size={16} /><span>{label}</span>
          </button>
        ))}
      </div>
    </header>
  );
}

function LayerToggle({ name, checked, onChange, detail }) {
  return (
    <label className="geo-toggle">
      <input type="checkbox" name={name} checked={checked} onChange={(event) => onChange(event.target.checked)} />
      <span>{name}</span>{detail != null && <small>{detail}</small>}
    </label>
  );
}

export function GeoLayerControls({
  baseLayer, setBaseLayer, layers, setLayers, showHotspots, setShowHotspots, showClusters, setShowClusters,
  counts, eventFilters, setEventFilters, verification, setVerification, dataMode, setDataMode, hasSelection
}) {
  return (
    <div className="geo-layer-controls">
      <fieldset>
        <legend>Basemap</legend>
        <div className="geo-basemap-options">
          {[["standard", "Standard", "OpenStreetMap"], ["satellite", "Satellite", "Esri"]].map(([value, label, source]) => (
            <label key={value} data-basemap={value}>
              <input type="radio" name="geo-basemap" value={value} checked={baseLayer === value} onChange={() => setBaseLayer(value)} />
              <span><strong>{label}</strong><small>{source}</small></span>
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend>Thermal layers</legend>
        <LayerToggle name="FIRMS hotspots" checked={showHotspots} onChange={setShowHotspots} detail={counts.hotspots} />
        <LayerToggle name="FIRMS clusters" checked={showClusters} onChange={setShowClusters} detail={counts.clusters} />
        <LayerToggle name="Detections by risk" checked={layers.thermal}
          onChange={(checked) => setLayers((previous) => ({ ...previous, thermal: checked }))} detail={counts.incidents} />
        <p>Clusters use up to 10,000 observations per day.</p>
      </fieldset>
      <fieldset>
        <legend>Detection filters</legend>
        {Object.entries(names).map(([risk, label]) => (
          <LayerToggle key={risk} name={label + " risk"} checked={eventFilters[risk]} onChange={(checked) =>
            setEventFilters((previous) => ({ ...previous, [risk]: checked }))} />
        ))}
        <label className="geo-field">Verification status
          <select name="geo-verification" value={verification} onChange={(event) => setVerification(event.target.value)}>
            <option value="ALL">All statuses</option><option value="NEW">New</option>
            <option value="UNDER REVIEW">Under review</option><option value="CONFIRMED">Confirmed</option>
          </select>
        </label>
      </fieldset>
      <fieldset>
        <legend>Nearby infrastructure</legend>
        {!hasSelection && <p>Select a detection or hotspot to show infrastructure and proximity rings.</p>}
        {assetLayers.map(([key, label]) => (
          <LayerToggle key={key} name={label} checked={layers[key]} onChange={(checked) =>
            setLayers((previous) => ({ ...previous, [key]: checked }))} />
        ))}
      </fieldset>
      <label className="geo-field">Dataset coverage
        <select name="geo-coverage" value={dataMode} onChange={(event) => setDataMode(event.target.value)}>
          <option value="india">All-India</option><option value="eastern_india">Eastern India demo</option>
        </select>
      </label>
    </div>
  );
}

export function GeoLegend({ showHotspots, showClusters, showIncidents }) {
  return (
    <details className="geo-legend">
      <summary><DashboardIcon name="layers" size={15} /> Map legend</summary>
      <div className="geo-legend-items">
        {showHotspots && <span><i className="geo-legend-hotspot" /> FIRMS hotspot</span>}
        {showClusters && <div><span><i className="geo-legend-cluster" /> Backend cluster</span>
          <small>Ring size shows observation count. Color shows FRP intensity.</small>
          <div className="geo-legend-key">{Object.entries(CLUSTER_COLORS).map(([label, color]) =>
            <span key={label}><i style={{ color }} />{label.toLowerCase().replaceAll("_", " ")}</span>)}</div>
        </div>}
        {showIncidents && <div><span><i className="geo-legend-incident" /> Detection by risk</span>
          <div className="geo-legend-key">{Object.entries(RISK_COLORS).map(([label, color]) =>
            <span key={label}><i style={{ color }} />{names[label]} risk</span>)}</div>
        </div>}
        {!showHotspots && !showClusters && !showIncidents && <small>Thermal layers are hidden.</small>}
      </div>
    </details>
  );
}

const number = new Intl.NumberFormat("en-IN");
const riskOrder = { critical: 0, high: 1, moderate: 2, low: 3 };
const pageSize = 24;

export const GeoIncidentQueue = memo(function GeoIncidentQueue({
  incidents, hotspots, incidentState, hotspotState, onInspect, persistentCount, highCount, criticalCount, dataMode
}) {
  const [kind, setKind] = useState("incident");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const records = kind === "incident" ? incidents : hotspots;
  const status = kind === "incident" ? incidentState : hotspotState;
  const list = useMemo(() => {
    const query = search.trim().toLowerCase();
    const filtered = query ? records.filter((item) => [
      item.observation_id, item.event_id, item.state, item.city, item.district,
      item.geographic_validation?.state, item.geographic_validation?.city, item.geographic_validation?.district
    ].some((value) => String(value || "").toLowerCase().includes(query))) : records;
    if (kind === "hotspot") return filtered;
    return [...filtered].sort((a, b) => (riskOrder[String(a.risk_level).toLowerCase()] ?? 4) -
      (riskOrder[String(b.risk_level).toLowerCase()] ?? 4));
  }, [records, search, kind]);
  const pages = Math.max(1, Math.ceil(list.length / pageSize));
  const current = Math.min(page, pages);
  return (
    <div className="geo-queue">
      <div className="geo-queue-tabs" role="group" aria-label="Records to browse">
        {[["incident", "By risk"], ["hotspot", "Hotspots"]].map(([id, label]) => (
          <button key={id} type="button" className="geo-action" aria-pressed={kind === id}
            onClick={() => { setKind(id); setPage(1); }}>{label}</button>
        ))}
      </div>
      {kind === "incident" && status === "ready" && <div className="geo-risk-summary">
        <span><strong>{criticalCount}</strong> Critical</span><span><strong>{highCount}</strong> High</span>
        <span><strong>{persistentCount}</strong> Detected over 2+ days</span>
      </div>}
      {kind === "incident" && dataMode === "india" && (
        <p className="geo-note">This list uses up to 10,000 observations from the selected date window.</p>
      )}
      <label className="geo-field" htmlFor="geo-record-search">Find a record
        <input id="geo-record-search" name="record-search" value={search} placeholder="Place or record ID"
          onChange={(event) => { setSearch(event.target.value); setPage(1); }} />
      </label>
      {status === "loading" && <p className="geo-note" role="status">Loading records for this date.</p>}
      {status === "error" && <p className="geo-note" role="status">Records are unavailable for this date.</p>}
      {status === "ready" && !list.length && <p className="geo-note" role="status">{search.trim() ? "No matching records." : "No records match the active date and filters."}</p>}
      {status === "ready" && list.length > 0 && <>
        <ul className="geo-record-list">
          {list.slice((current - 1) * pageSize, current * pageSize).map((item, index) => {
            const coords = mapCoordinates(item.latitude, item.longitude);
            const locality = item.geographic_validation?.city || item.city || item.geographic_validation?.state || item.state;
            const risk = String(item.risk_level || "").toLowerCase();
            const identifier = item.event_id || item.observation_id || (item.id == null ? "Hotspot" : "OBS-H-" + item.id);
            return (
              <li key={identifier + "-" + index}>
                <button type="button" onClick={() => onInspect(kind, item)} disabled={!coords}>
                  <i style={{ color: kind === "hotspot" ? "#f6ab55" : RISK_COLORS[risk] }} />
                  <span><strong>{locality || (coords ? coords.lat.toFixed(3) + ", " + coords.lon.toFixed(3) : identifier)}</strong>
                    <small>{identifier} · {item.acq_date || "Date unavailable"}</small></span>
                  <em>{kind === "incident" ? names[risk] || "Unrated" : item.frp != null ? number.format(item.frp) + " MW" : "Hotspot"}</em>
                  <DashboardIcon name="arrow" size={15} />
                </button>
              </li>
            );
          })}
        </ul>
        {pages > 1 && <div className="geo-queue-pagination">
          <button type="button" className="geo-action" disabled={current === 1} onClick={() => setPage(current - 1)}>Previous</button>
          <span>{current} of {pages}</span>
          <button type="button" className="geo-action" disabled={current === pages} onClick={() => setPage(current + 1)}>Next</button>
        </div>}
      </>}
    </div>
  );
});
