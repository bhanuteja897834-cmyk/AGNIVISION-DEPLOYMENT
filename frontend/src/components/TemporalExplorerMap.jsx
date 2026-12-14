import React, { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CircleMarker, MapContainer, Popup, TileLayer, useMap } from "react-leaflet";
import { formatObservationDateTime } from "../utils/temporalExplorer.js";
import { readTemporalNumber, temporalCoordinates, temporalRiskColor } from "../utils/temporalExplorerView.js";

const defaultCenter = [23.5, 85.5];
const basemaps = {
  satellite: {
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    attribution: "Tiles &copy; Esri",
  },
  standard: {
    url: "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  },
};

export function observeTemporalMapSize(map, ResizeObserverClass = ResizeObserver) {
  const resize = () => map.invalidateSize({ animate: false, pan: false });
  const observer = new ResizeObserverClass(resize);
  observer.observe(map.getContainer());
  map.whenReady(resize);
  return () => {
    observer.disconnect();
    map.off("load", resize);
  };
}

function TemporalMapViewport({ points, centroid, selectedPoint }) {
  const map = useMap();
  useEffect(() => observeTemporalMapSize(map), [map]);

  useEffect(() => {
    const focus = () => {
      map.stop();
      if (selectedPoint) {
        const zoom = Math.max(map.getZoom(), 13);
        if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
          map.setView(selectedPoint, zoom, { animate: false });
        } else {
          map.flyTo(selectedPoint, zoom, { duration: 0.5 });
        }
      } else if (points.length === 1) {
        map.setView(points[0], 12);
      } else if (points.length > 1) {
        map.fitBounds(points, { padding: [35, 35], maxZoom: 14, animate: false });
      } else if (centroid) {
        map.setView(centroid, 12);
      }
    };
    map.whenReady(focus);
    return () => map.off("load", focus);
  }, [map, points, centroid, selectedPoint]);

  return null;
}

const TemporalObservationMarker = memo(function TemporalObservationMarker({ row, index, point, isSelected, datedCount, onSelectIndex, openPopup }) {
  const { observation, timestamp } = row;
  const color = temporalRiskColor(observation.risk_level);
  const brightness = readTemporalNumber(observation.bright_ti4 ?? observation.brightness);
  const frp = readTemporalNumber(observation.frp);
  return (
    <CircleMarker
      center={point}
      radius={isSelected ? 11 : 6}
      pathOptions={{
        color: isSelected ? "#ffffff" : color,
        fillColor: color,
        fillOpacity: isSelected ? 1 : 0.85,
        weight: isSelected ? 3 : 1.5,
      }}
      eventHandlers={{
        click: () => onSelectIndex(index),
        popupopen: ({ target }) => { openPopup.current = { row, marker: target }; },
        popupclose: ({ target }) => {
          if (openPopup.current?.marker === target) openPopup.current = null;
        },
      }}
    >
      <Popup>
        <div className="map-pop">
          <strong>Observation #{index + 1} {datedCount > 0 && index === 0
            ? "(Newest)" : index === datedCount - 1 ? "(Oldest)" : ""}</strong>
          <div>Acquired {formatObservationDateTime(timestamp)}</div>
          <div>Brightness {brightness === null ? "Unavailable" : brightness + " K"}</div>
          <div>FRP {frp === null ? "Unavailable" : frp + " MW"}</div>
          <div>{point[0].toFixed(5)}, {point[1].toFixed(5)}</div>
        </div>
      </Popup>
    </CircleMarker>
  );
});

export default memo(function TemporalExplorerMap({ rows, selectedIndex, onSelectIndex, datedCount, centroid,
  baseLayer, onBaseLayerChange }) {
  const [failedLayer, setFailedLayer] = useState(null);
  const openPopup = useRef(null);
  const markers = useMemo(() => rows.flatMap((row, index) => {
    const point = temporalCoordinates(row.observation);
    return point ? [{ row, index, point }] : [];
  }), [rows]);
  const points = useMemo(() => markers.map(({ point }) => point), [markers]);
  const centroidPoint = useMemo(() => temporalCoordinates(centroid), [centroid]);
  const selectedRow = rows[selectedIndex];
  const selectedPoint = useMemo(() => temporalCoordinates(selectedRow?.observation), [selectedRow]);
  const tileEvents = useMemo(() => ({
    loading: () => setFailedLayer((layer) => layer === baseLayer ? null : layer),
    tileerror: () => setFailedLayer(baseLayer),
  }), [baseLayer]);

  useLayoutEffect(() => {
    const popup = openPopup.current;
    if (popup && popup.row !== selectedRow) popup.marker.closePopup();
  }, [selectedRow]);

  return (
    <section className="explorer-map-card" aria-label="Event spatial footprint">
      <div className="map-card-header">
        <h3>Spatial footprint</h3>
        <div className="map-layer-toggles" role="group" aria-label="Temporal Explorer basemap">
          <button type="button" className="layer-btn" aria-pressed={baseLayer === "satellite"}
            onClick={() => onBaseLayerChange("satellite")}>Satellite</button>
          <button type="button" className="layer-btn" aria-pressed={baseLayer === "standard"}
            onClick={() => onBaseLayerChange("standard")}>Map</button>
        </div>
      </div>
      <div className="explorer-map-frame">
        <MapContainer center={centroidPoint ?? defaultCenter} zoom={11} className="explorer-leaflet-map">
          <TemporalMapViewport points={points} centroid={centroidPoint} selectedPoint={selectedPoint} />
          <TileLayer
            key={baseLayer}
            {...basemaps[baseLayer]}
            maxZoom={18}
            eventHandlers={tileEvents}
          />
          {centroidPoint && (
            <CircleMarker center={centroidPoint} radius={8} pathOptions={{
              color: "#38bdf8", fillColor: "#0284c7", fillOpacity: 0.9, weight: 2,
            }}>
              <Popup>
                <div className="map-pop">
                  <strong>Event centroid</strong>
                  <div>Latitude {centroidPoint[0].toFixed(5)}</div>
                  <div>Longitude {centroidPoint[1].toFixed(5)}</div>
                </div>
              </Popup>
            </CircleMarker>
          )}
          {markers.map(({ row, index, point }) => (
            <TemporalObservationMarker key={row.sourceIndex} row={row} index={index} point={point}
              isSelected={index === selectedIndex} datedCount={datedCount} onSelectIndex={onSelectIndex} openPopup={openPopup} />
          ))}
        </MapContainer>
      </div>
      {failedLayer === baseLayer && (
        <p className="temporal-map-status" role="status">
          Some basemap tiles could not load. {markers.length ? "Observation markers are still available." : "See the ledger for the available observations."}
        </p>
      )}
    </section>
  );
});
