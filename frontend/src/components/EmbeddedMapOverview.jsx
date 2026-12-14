import React, { useEffect, useState } from "react";
import { CircleMarker, GeoJSON, MapContainer, Popup, TileLayer, useMap } from "react-leaflet";
import DashboardIcon from "./DashboardIcon";
import { mapCoordinates } from "../utils/geoMapView.js";
import indiaOverview from "../assets/indiaOverview.js";

const indiaBounds = [[6.749, 68.165], [35.496, 97.344]];
const boundsOptions = { padding: [12, 16], maxZoom: 5 };
const riskColors = { critical: "#ff627e", high: "#ff9b66", moderate: "#ffcc72", low: "#57cab1", unassessed: "#94a3b8" };

function MapResize() {
  const map = useMap();
  useEffect(() => {
    let keepOverview = true;
    let fitting = false;
    function retainUserView() {
      if (!fitting) keepOverview = false;
    }
    const observer = new ResizeObserver(() => {
      map.invalidateSize({ animate: false });
      if (keepOverview) {
        fitting = true;
        map.fitBounds(indiaBounds, { ...boundsOptions, animate: false });
        fitting = false;
      }
    });
    map.on("zoomstart dragstart", retainUserView);
    observer.observe(map.getContainer());
    return () => {
      observer.disconnect();
      map.off("zoomstart dragstart", retainUserView);
    };
  }, [map]);
  return null;
}

export default function EmbeddedMapOverview({ fires, loading, unavailable, demo, onSelectObservation, onOpenMap }) {
  const [tilesUnavailable, setTilesUnavailable] = useState(false);
  const points = fires.flatMap((fire) => {
    const coordinates = mapCoordinates(fire.latitude, fire.longitude);
    return coordinates ? [{ fire, ...coordinates }] : [];
  });
  function openMap() {
    if (points.length) onSelectObservation(points[0].fire);
    else onOpenMap();
  }

  return (
    <section className="dashboard-panel embedded-map-panel" aria-labelledby="overview-map-title">
      <div className="panel-title-row">
        <div>
          <h3 id="overview-map-title">Thermal activity map</h3>
          <p className="panel-subtitle">{demo ? "Eastern India demo" : "India · VIIRS observations"}{!loading && !unavailable && " · " + points.length.toLocaleString("en-IN") + " mapped"}</p>
        </div>
        <button type="button" className="dashboard-button map-open" onClick={openMap}>
          <DashboardIcon name="expand" size={16} /> Open map
        </button>
      </div>

      <div className="embedded-map-container" aria-label="Thermal observation map">
        <MapContainer bounds={indiaBounds} boundsOptions={boundsOptions} minZoom={3} maxZoom={11} zoomSnap={0.25}
          scrollWheelZoom={false} preferCanvas className="dashboard-leaflet-map">
          <MapResize />
          <TileLayer attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
            eventHandlers={{ loading: () => setTilesUnavailable(false), tileerror: () => setTilesUnavailable(true) }} />
          {indiaOverview && <GeoJSON data={indiaOverview} interactive={false} attribution="Boundaries: Natural Earth"
            style={{ color: "#5f90b8", weight: 0.8, opacity: 0.72, fillColor: "#35668d", fillOpacity: 0.23 }} />}
          {points.map(({ fire, lat, lon }, index) => {
            const reportedRisk = String(fire.risk_level ?? "").toLowerCase();
            const risk = Object.hasOwn(riskColors, reportedRisk) ? reportedRisk : "unassessed";
            const color = riskColors[risk];
            const brightness = fire.bright_ti4 ?? fire.brightness;
            const priority = risk === "critical" || risk === "high";
            return (
              <CircleMarker key={fire.observation_id || [lat, lon, index].join("-")} center={[lat, lon]}
                radius={priority ? 6 : 4} pathOptions={{ color: priority ? "#ffe8c5" : color,
                  fillColor: color, fillOpacity: 0.9, weight: priority ? 1.5 : 1 }}>
                <Popup>
                  <div className="map-popup fire-popup">
                    <div className="popup-title-row">
                      <strong>Thermal observation</strong>
                      <span className={"risk-chip " + risk}>{risk.toUpperCase()}</span>
                    </div>
                    <div className="popup-divider" />
                    <div className="popup-data-row"><span>Coordinates</span><strong>{lat.toFixed(4)}, {lon.toFixed(4)}</strong></div>
                    <div className="popup-data-row"><span>State</span><strong>{fire.geographic_validation?.state || fire.state || "Unassigned"}</strong></div>
                    <div className="popup-data-row"><span>FRP</span><strong>{fire.frp == null ? "Unavailable" : `${fire.frp} MW`}</strong></div>
                    <div className="popup-data-row"><span>Brightness</span><strong>{brightness == null ? "Unavailable" : `${brightness} K`}</strong></div>
                    <button type="button" className="popup-action" onClick={() => onSelectObservation(fire)}>Inspect in Geo Map</button>
                  </div>
                </Popup>
              </CircleMarker>
            );
          })}
        </MapContainer>
        {(loading || unavailable || !points.length) && (
          <div className="dashboard-map-message">{loading ? "Loading observations" : unavailable
            ? "Observations unavailable" : "No mapped observations in this window"}</div>
        )}
      </div>

      <div className="dashboard-map-footer">
        <div className="dashboard-map-legend" aria-label="Map risk legend">
          {Object.entries(riskColors).map(([level, color]) => (
            <span key={level}><i style={{ background: color }} />{level}</span>
          ))}
        </div>
        {tilesUnavailable && <span className="dashboard-map-tiles">Some basemap tiles are unavailable</span>}
      </div>
    </section>
  );
}
