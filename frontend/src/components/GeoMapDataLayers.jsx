import React, { memo, useCallback, useEffect, useRef, useState } from "react";
import { circleMarker, layerGroup } from "leaflet";
import { Popup, useMap } from "react-leaflet";
import { formatObservationDateTime, observationAcquisitionLabels, observationTimestamp } from "../utils/temporalExplorer.js";
import { readTemporalNumber } from "../utils/temporalExplorerView.js";
import { mapCoordinates, mapMarkStyle } from "../utils/geoMapView.js";

function MapRecords({ kind, records, visible, renderer, onPick }) {
  const map = useMap();

  useEffect(() => {
    if (!visible || records.length === 0) return;
    const group = layerGroup().addTo(map);
    const markers = [];
    let frame;
    let index = 0;
    let zoom = map.getZoom();

    function loadBatch() {
      const end = Math.min(index + 360, records.length);
      for (; index < end; index++) {
        const record = records[index];
        const point = kind === "cluster" ? record?.centroid : record;
        const coordinates = mapCoordinates(point?.latitude, point?.longitude);
        if (!coordinates) continue;
        const position = [coordinates.lat, coordinates.lon];
        const marker = circleMarker(position, {
          ...mapMarkStyle(kind, record, zoom), renderer, bubblingMouseEvents: false
        }).on("click", () => onPick(kind, record, position));
        group.addLayer(marker);
        markers.push([marker, record]);
      }
      if (index < records.length) frame = requestAnimationFrame(loadBatch);
    }

    function resizeMarks() {
      const nextZoom = map.getZoom();
      if ((zoom < 8) === (nextZoom < 8)) return;
      zoom = nextZoom;
      for (const [marker, record] of markers) {
        const style = mapMarkStyle(kind, record, zoom);
        marker.setStyle(style);
        marker.setRadius(style.radius);
      }
    }

    map.on("zoomend", resizeMarks);
    frame = requestAnimationFrame(loadBatch);
    return () => {
      cancelAnimationFrame(frame);
      map.off("zoomend", resizeMarks);
      group.remove();
    };
  }, [map, kind, records, visible, renderer, onPick]);

  return null;
}

const CanvasRecords = memo(MapRecords);
const noDate = "Not reported";
const displayDate = (date) => formatObservationDateTime(observationTimestamp({ acquisition_datetime: date }));
const measurement = (value, unit) => {
  const number = readTemporalNumber(value);
  return number === null ? noDate : number.toLocaleString("en-IN", { maximumFractionDigits: 2 }) + " " + unit;
};

function popupDetails(kind, item) {
  if (kind === "cluster") return [
    ["Cluster ID", item.cluster_id],
    ["Observations", item.observation_count],
    ["Operational state", item.operational_state?.replaceAll("_", " ")],
    ["Total FRP", measurement(item.total_frp, "MW")],
    ["Mean / max FRP", measurement(item.mean_frp, "MW") + " / " + measurement(item.max_frp, "MW")],
    ["Persistence", measurement(item.persistence_duration_hours, "h")],
    ["First detection", displayDate(item.first_detected || item.first_detection)],
    ["Last detection", displayDate(item.last_detected || item.latest_detection)],
    ["Satellites", item.satellites?.join(", ")]
  ];
  const acquisition = observationAcquisitionLabels(item);
  const recorded = [
    ["Acquisition date", acquisition.date],
    ["Acquisition time", acquisition.time],
    ["FRP", measurement(item.frp, "MW")],
    ["Brightness", measurement(item.bright_ti4 ?? item.brightness, "K")]
  ];
  if (kind === "hotspot") return [
    ...recorded,
    ["Satellite", item.satellite],
    ["Confidence", { h: "High", n: "Nominal", l: "Low" }[item.confidence] || item.confidence],
    ["Source", item.source],
    ["Event ID", item.event_id]
  ];
  return [
    ["Observation ID", item.observation_id],
    ["Event ID", item.event_id],
    ["Domain", item.geographic_validation?.domain || item.domain],
    ["State", item.geographic_validation?.state || item.state],
    ["Risk score", measurement(item.risk_score, "/ 100")],
    ["Persistence", measurement(item.persistence_days, "days")],
    ...recorded
  ];
}

export default function GeoMapDataLayers({
  hotspots, clusters, incidents, showHotspots, showClusters, showIncidents,
  renderer, onInspect, onEvaluation
}) {
  const map = useMap();
  const [active, setActive] = useState(null);
  const inspectRef = useRef(onInspect);
  useEffect(() => { inspectRef.current = onInspect; }, [onInspect]);
  const pick = useCallback((kind, record, position) => {
    setActive({ kind, record, position });
    if (kind === "incident") inspectRef.current(kind, record);
  }, []);
  useEffect(() => () => renderer.remove(), [renderer]);

  const current = active && (
    (active.kind === "hotspot" && showHotspots && hotspots.includes(active.record)) ||
    (active.kind === "cluster" && showClusters && clusters.includes(active.record)) ||
    (active.kind === "incident" && showIncidents && incidents.includes(active.record))
  ) ? active : null;

  function closePopup() {
    map.closePopup();
    setActive(null);
  }

  return (
    <>
      <CanvasRecords kind="cluster" records={clusters} visible={showClusters} renderer={renderer} onPick={pick} />
      <CanvasRecords kind="hotspot" records={hotspots} visible={showHotspots} renderer={renderer} onPick={pick} />
      <CanvasRecords kind="incident" records={incidents} visible={showIncidents} renderer={renderer} onPick={pick} />
      {current && (
        <Popup position={current.position} maxHeight={360} autoPan={false}
          eventHandlers={{ remove: () => setActive((open) => open === current ? null : open) }}>
          <div className="geo-record-popup">
            <div className="geo-record-title">
              <strong>{current.kind === "cluster" ? "FIRMS cluster" : current.kind === "hotspot" ? "FIRMS hotspot" : "Thermal detection"}</strong>
              {current.kind !== "hotspot" && <span>{(current.record.frp_intensity || current.record.risk_level || "").replaceAll("_", " ")}</span>}
            </div>
            <dl>
              {popupDetails(current.kind, current.record).map(([label, value]) => (
                <div key={label}><dt>{label}</dt><dd>{value ?? noDate}</dd></div>
              ))}
            </dl>
            <p className="geo-coordinates">{current.position.map((coordinate) => coordinate.toFixed(5)).join(", ")}</p>
            {current.kind !== "cluster" && <div className="geo-popup-actions">
              <button type="button" className="geo-action" onClick={() => {
                closePopup();
                onInspect(current.kind, current.record);
              }}>Inspect</button>
              {current.record.event_id && onEvaluation && <button type="button" className="geo-action" onClick={() => onEvaluation(current.record.event_id)}>Evaluate</button>}
            </div>}
          </div>
        </Popup>
      )}
    </>
  );
}
