import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { canvas } from "leaflet";
import { Circle, CircleMarker, GeoJSON, MapContainer, Pane, Popup, TileLayer, useMap } from "react-leaflet";

import DashboardIcon from "./DashboardIcon";
import GeoMapDataLayers from "./GeoMapDataLayers";
import { GeoIncidentQueue, GeoLayerControls, GeoLegend, GeoToolbar } from "./GeoMapControls";
import IncidentInspectionDrawer from "./IncidentInspectionDrawer";
import TemporalFirmsControl from "./TemporalFirmsControl";
import { useFIRMSHotspots } from "../hooks/useFIRMSHotspots";
import { normalizeObservation } from "../hooks/useObservationFeed.js";
import { describeMapData, INDIA_BOUNDS, mapCoordinates } from "../utils/geoMapView.js";
import { describeMapInspection } from "../utils/viewNavigation.js";
import indiaOverview from "../assets/indiaOverview.js";
import "./GeoMap.css";

const overviewOptions = { padding: [18, 22], animate: false };
const providers = {
  standard: {
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    url: "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
  },
  satellite: {
    attribution: "Tiles &copy; Esri",
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
  }
};

function MapViewport({ selectedFire, target, onTargetReady }) {
  const map = useMap();
  const acknowledgedTarget = useRef(null);

  useEffect(() => {
    let explore = false;
    let framing = false;
    const markExplored = () => { if (!framing) explore = true; };
    const observer = new ResizeObserver(() => {
      map.invalidateSize({ animate: false });
      if (!explore) {
        framing = true;
        map.fitBounds(INDIA_BOUNDS, overviewOptions);
        framing = false;
      }
    });
    map.on("zoomstart dragstart", markExplored);
    observer.observe(map.getContainer());
    window.__AGNIVISION_MAP__ = map;
    return () => {
      observer.disconnect();
      map.off("zoomstart dragstart", markExplored);
      delete window.__AGNIVISION_MAP__;
    };
  }, [map]);

  useEffect(() => {
    const point = mapCoordinates(selectedFire?.latitude, selectedFire?.longitude);
    if (!point) return;
    const focus = () => moveMap(map, point, Math.max(map.getZoom(), 11));
    map.whenReady(focus);
    return () => map.off("load", focus);
  }, [selectedFire, map]);

  useEffect(() => {
    if (!target || acknowledgedTarget.current === target) return;
    function navigate() {
      acknowledgedTarget.current = target;
      if (target.overview) {
        map.stop().fitBounds(INDIA_BOUNDS, overviewOptions);
      } else {
        moveMap(map, target, target.zoom || 12);
      }
      onTargetReady(target);
    }
    map.whenReady(navigate);
    return () => map.off("load", navigate);
  }, [target, map, onTargetReady]);

  return null;
}

function moveMap(map, point, zoom) {
  map.stop();
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    map.setView([point.lat, point.lon], zoom, { animate: false });
    return;
  }
  map.flyTo([point.lat, point.lon], zoom, { duration: 0.65 });
}

function findMatchingFire(selected, activeClustered, firmsHotspots) {
  if (!selected) return null;

  const selEvtId = selected.event_id ? String(selected.event_id).trim().toUpperCase() : null;
  const selObsId = selected.observation_id ? String(selected.observation_id).trim().toUpperCase() : null;
  const selId = selected.id != null ? String(selected.id) : null;

  // 1. Prefer event_id for persistent / clustered events
  if (selEvtId && selEvtId !== "N/A" && selEvtId !== "EVENT ID UNAVAILABLE") {
    const matchInClusters = (activeClustered || []).find((f) => {
      const eId = f?.event_id ? String(f.event_id).trim().toUpperCase() : null;
      return eId === selEvtId;
    });
    if (matchInClusters) return matchInClusters;

    const matchInHotspots = (firmsHotspots || []).find((h) => {
      const eId = h?.event_id ? String(h.event_id).trim().toUpperCase() : null;
      return eId === selEvtId;
    });
    if (matchInHotspots) return matchInHotspots;
  }

  // 2. Prefer observation_id / hotspot identifier for individual observations
  if (selObsId && selObsId !== "N/A") {
    const matchInClusters = (activeClustered || []).find((f) => {
      const oId = f?.observation_id ? String(f.observation_id).trim().toUpperCase() : null;
      return oId === selObsId;
    });
    if (matchInClusters) return matchInClusters;

    const matchInHotspots = (firmsHotspots || []).find((h) => {
      const oId = h?.observation_id ? String(h.observation_id).trim().toUpperCase() : null;
      const hId = h?.id != null ? `OBS-H-${h.id}` : null;
      return oId === selObsId || (hId && hId.toUpperCase() === selObsId);
    });
    if (matchInHotspots) return matchInHotspots;
  }

  // 3. Fallback to numeric / raw id
  if (selId) {
    const matchInClusters = (activeClustered || []).find(
      (f) => f?.id != null && String(f.id) === selId
    );
    if (matchInClusters) return matchInClusters;

    const matchInHotspots = (firmsHotspots || []).find(
      (h) => h?.id != null && String(h.id) === selId
    );
    if (matchInHotspots) return matchInHotspots;
  }

  return null;
}

export default function GeoMap({
  filteredFires = [],
  incidentLoading,
  incidentError,
  mapTarget,
  consumeMapTarget,
  dateRange,
  setDateRange,
  selectedFire,
  pinnedInspection,
  mapLinkStatus,
  retryMapLink,
  selectIncident,
  closeIncident,
  assets,
  loadingAssets,
  assetError,
  baseLayer,
  setBaseLayer,
  layers,
  setLayers,
  eventFilters,
  setEventFilters,
  verification,
  setVerification,
  verifiedLabel,
  alreadyVerified,
  verifyingEvent,
  verificationMessage,
  verifySelectedEvent,
  helpers,
  dataMode = "india",
  setDataMode,
  onOpenEvaluation,
  onOpenTemporal
}) {
  const {
    num,
    riskClass,
    assetLabel,
    assetIcon,
    assetColor
  } = helpers;

  const {
    hotspots: firmsHotspots,
    clusters: firmsClusters,
    total: firmsTotal,
    loading: firmsLoading,
    error: firmsError,
    clusterError: firmsClusterError,
    startDate: firmsStartDate,
    endDate: firmsEndDate,
    playbackDate: firmsPlaybackDate,
    playbackDates: firmsPlaybackDates,
    isPlaying: firmsIsPlaying,
    togglePlay: toggleFirmsPlay,
    nextDay: nextFirmsDay,
    prevDay: prevFirmsDay,
    setPlaybackDate: setFirmsPlaybackDate,
    activePreset: firmsPreset,
    selectPreset: selectFirmsPreset,
    applyCustomRange: applyFirmsCustomRange,
    retry: retryFirms,
    validationError: firmsValidationError
  } = useFIRMSHotspots({
    initialPreset: dateRange?.preset || "10D",
    externalDateRange: dateRange,
    initialPlaybackDate: selectedFire?.acq_date
  });

  // Sync dateRange back to top-level React state when modified via Geo Map controls
  useEffect(() => {
    if (
      setDateRange &&
      firmsStartDate &&
      firmsEndDate &&
      (firmsStartDate !== dateRange?.startDate ||
        firmsEndDate !== dateRange?.endDate ||
        (firmsPreset && firmsPreset !== dateRange?.preset))
    ) {
      setDateRange({
        preset: firmsPreset,
        startDate: firmsStartDate,
        endDate: firmsEndDate
      });
    }
  }, [firmsStartDate, firmsEndDate, firmsPreset, dateRange?.startDate, dateRange?.endDate, dateRange?.preset, setDateRange]);

  // SINGLE SOURCE OF TRUTH: Filter clustered thermal incidents strictly by active playback/range date
  const activeClusteredFires = useMemo(() => {
    const targetDate = firmsPlaybackDate || firmsStartDate;
    if (!targetDate) return [];
    return (filteredFires || []).filter((f) => {
      const d = f?.acq_date;
      if (!d) return false;
      return d === targetDate;
    });
  }, [filteredFires, firmsPlaybackDate, firmsStartDate]);

  const activeCriticalCount = useMemo(
    () => activeClusteredFires.filter((f) => riskClass(f?.risk_level) === "critical").length,
    [activeClusteredFires, riskClass]
  );

  const activeHighCount = useMemo(
    () => activeClusteredFires.filter((f) => riskClass(f?.risk_level) === "high").length,
    [activeClusteredFires, riskClass]
  );

  const activePersistentCount = useMemo(
    () => activeClusteredFires.filter((f) => num(f?.persistence_days, 1) >= 2).length,
    [activeClusteredFires, num]
  );

  const [showFIRMSHotspots, setShowFIRMSHotspots] = useState(true);
  const [showFIRMSClusters, setShowFIRMSClusters] = useState(true);

  const [highlightedFacility, setHighlightedFacility] = useState(null);

  useEffect(() => {
    setHighlightedFacility(null);
  }, [selectedFire]);

  const currentDate = firmsPlaybackDate || firmsStartDate;
  const inspectionNote = pinnedInspection
    ? describeMapInspection(selectedFire, { startDate: firmsStartDate, endDate: firmsEndDate }, currentDate)
    : null;
  const { hotspotState, incidentState, hotspots, clusters, incidents, counts, message, retryFirms: canRetryFirms } =
    describeMapData(
      currentDate,
      { records: firmsHotspots, total: firmsTotal, loading: firmsLoading, error: firmsError },
      { records: firmsClusters, loading: firmsLoading, error: firmsClusterError },
      { records: activeClusteredFires, loading: incidentLoading, error: incidentError }
    );

  // BUG-004: Reconcile active inspection selection when playback date or date range changes
  useEffect(() => {
    if (!selectedFire || !currentDate || pinnedInspection) return;

    // Only match against records that are ready for the active day.
    const rawMatch = findMatchingFire(selectedFire, incidents, hotspots);

    if (rawMatch) {
      const isAlreadyCurrent =
        selectedFire === rawMatch ||
        (selectedFire.acq_date === currentDate &&
          ((selectedFire.event_id && selectedFire.event_id === rawMatch.event_id) ||
            (selectedFire.observation_id &&
              selectedFire.observation_id === rawMatch.observation_id) ||
            (selectedFire.id != null && rawMatch.id != null && selectedFire.id === rawMatch.id)));

      if (!isAlreadyCurrent && selectIncident) {
        selectIncident(normalizeObservation(rawMatch, dataMode === "eastern_india"));
      }
    } else {
      // Only close an inspection when both sources confirm there is no match.
      if (hotspotState !== "ready" || incidentState !== "ready") return;

      // Truly does not exist in the newly active playback state: close drawer cleanly
      if (closeIncident) {
        closeIncident();
      }
    }
  }, [
    currentDate,
    incidents,
    hotspots,
    hotspotState,
    incidentState,
    selectedFire,
    pinnedInspection,
    dataMode,
    selectIncident,
    closeIncident
  ]);

  const [pane, setPane] = useState(() => window.matchMedia("(max-width: 780px)").matches ? null : "incidents");
  const [viewTarget, setViewTarget] = useState(null);
  const [tileFailure, setTileFailure] = useState(false);
  const renderer = useMemo(() => canvas({ padding: 0.35 }), []);
  const activeTarget = mapTarget || viewTarget;
  const acknowledgeTarget = useCallback((target) => {
    if (target === mapTarget) {
      setViewTarget(target);
      consumeMapTarget(target);
    }
  }, [mapTarget, consumeMapTarget]);

  function inspectRecord(kind, record) {
    selectIncident(kind === "hotspot" ? normalizeObservation(record) : record);
    setPane("incidents");
  }

  function returnToList() {
    setHighlightedFacility(null);
    closeIncident();
  }

  function zoomFacility(facility) {
    const point = mapCoordinates(facility.latitude, facility.longitude);
    if (!point) return;
    setHighlightedFacility(facility);
    setViewTarget({ ...point, zoom: 16 });
  }

  useEffect(() => {
    if (selectedFire) setPane("incidents");
  }, [selectedFire]);

  const selectedCoordinates = mapCoordinates(selectedFire?.latitude, selectedFire?.longitude);
  const searchPin = activeTarget && !activeTarget.zoom && !activeTarget.overview ? activeTarget : null;
  const provider = providers[baseLayer] || providers.standard;
  const panelTitle = pane === "layers" ? "Map layers" : pane === "playback" ? "Observation playback" : "Detection workspace";
  const linkMessages = {
    loading: "Opening the linked event.",
    "not-found": "The linked event was not found in this dataset.",
    empty: "The linked event has no observation records.",
    "http-error": "Could not load the linked event.",
    "network-error": "Could not load the linked event.",
    "invalid-response": "The linked event returned an invalid response.",
    unlocated: "The linked event has no observations with valid map coordinates.",
  };
  const linkMessage = mapLinkStatus && linkMessages[mapLinkStatus];
  const retryLink = ["http-error", "network-error", "invalid-response"].includes(mapLinkStatus);

  return (
    <main className="geo-workspace">
      <GeoToolbar pane={pane} togglePane={(next) => setPane((previous) => previous === next ? null : next)}
        playbackDate={currentDate} onNavigate={setViewTarget} onReset={() => setViewTarget({ overview: true })} />

      <div className="geo-stage" data-panel-open={Boolean(pane)}>
        <section className="geo-map-frame" aria-label="Interactive thermal activity map">
          <MapContainer bounds={INDIA_BOUNDS} boundsOptions={overviewOptions} minZoom={3} maxZoom={19}
            zoomSnap={0.25} zoomControl preferCanvas className="geo-leaflet" data-basemap={baseLayer}>
            <MapViewport selectedFire={selectedFire} target={activeTarget} onTargetReady={acknowledgeTarget} />
            <TileLayer key={baseLayer} className={baseLayer === "standard" ? "geo-street-tiles" : ""}
              {...provider} eventHandlers={{ loading: () => setTileFailure(false), tileerror: () => setTileFailure(true) }} />
            {tileFailure && indiaOverview && (
              <Pane name="geo-reference" style={{ zIndex: 370, pointerEvents: "none" }}>
                <GeoJSON data={indiaOverview} interactive={false} attribution="Boundaries: Natural Earth"
                  style={{ color: "#648cad", weight: 0.85, opacity: 0.8, fillColor: "#31526b", fillOpacity: 0.3 }} />
              </Pane>
            )}

            <GeoMapDataLayers hotspots={hotspots} clusters={clusters} incidents={incidents} showHotspots={showFIRMSHotspots}
              showClusters={showFIRMSClusters} showIncidents={layers.thermal} renderer={renderer}
              onInspect={inspectRecord} onEvaluation={onOpenEvaluation} />

            {selectedCoordinates && (
              <CircleMarker renderer={renderer} center={[selectedCoordinates.lat, selectedCoordinates.lon]} radius={11} interactive={false}
                pathOptions={{ color: "#f7fbff", weight: 2, fill: false }} />
            )}
            {searchPin && (
              <CircleMarker renderer={renderer} center={[searchPin.lat, searchPin.lon]} radius={7}
                pathOptions={{ color: "#fff", fillColor: "#5a9cff", weight: 2.5, fillOpacity: 1 }}>
                <Popup><strong>Coordinate search</strong><p>{searchPin.lat.toFixed(5)}, {searchPin.lon.toFixed(5)}</p></Popup>
              </CircleMarker>
            )}

        {/* PROXIMITY ZONES */}
        {selectedCoordinates &&
          layers.zones &&
          [5000, 2500, 1000].map((radius, index) => {
            const colors = ["#16a34a", "#ea580c", "#dc2626"];
            return (
              <Circle
                renderer={renderer}
                key={`zone-${radius}`}
                center={[selectedCoordinates.lat, selectedCoordinates.lon]}
                radius={radius}
                pathOptions={{
                  color: colors[index],
                  fillColor: colors[index],
                  fillOpacity: 0.025,
                  weight: 2
                }}
              />
            );
          })}

        {/* OVERPASS ASSET MARKERS */}
        {selectedFire &&
          assets?.assets?.map((asset, index) => {
            const lat = num(asset?.latitude, null);
            const lon = num(asset?.longitude, null);
            if (lat === null || lon === null) return null;

            const type = String(asset?.type || "").toLowerCase();
            const visible =
              (type === "building" && layers.architecture) ||
              (type === "industrial" && layers.industrial) ||
              (type === "hospital" && layers.hospitals) ||
              (type === "school" && layers.schools) ||
              (type === "power" && layers.power) ||
              (type === "road" && layers.roads);

            if (!visible) return null;

            const color = assetColor(type);
            const isBuilding = type === "building";

            return (
              <CircleMarker
                renderer={renderer}
                key={`asset-${index}-${lat}-${lon}`}
                center={[lat, lon]}
                radius={isBuilding ? 3 : 6}
                pathOptions={{
                  color,
                  fillColor: color,
                  fillOpacity: isBuilding ? 0.35 : 0.85,
                  weight: isBuilding ? 1 : 2
                }}
              >
                <Popup>
                  <div className="map-popup asset-popup">
                    <div className="popup-kicker">
                      {assetIcon(type)} {assetLabel(type)}
                    </div>
                    <strong>{asset?.name || "Unnamed mapped asset"}</strong>
                    <div className="popup-muted">
                      {lat.toFixed(5)}, {lon.toFixed(5)}
                    </div>
                  </div>
                </Popup>
              </CircleMarker>
            );
          })}
        {/* HIGHLIGHTED FACILITY (WHEN ZOOMED TO FACILITY) */}
        {highlightedFacility &&
          Number.isFinite(Number(highlightedFacility.latitude)) &&
          Number.isFinite(Number(highlightedFacility.longitude)) && (
            <CircleMarker
              renderer={renderer}
              center={[
                Number(highlightedFacility.latitude),
                Number(highlightedFacility.longitude)
              ]}
              radius={12}
              pathOptions={{
                color: "#0284c7",
                fillColor: "#38bdf8",
                fillOpacity: 0.85,
                weight: 3
              }}
            >
              <Popup>
                <div className="map-popup facility-popup">
                  <div className="popup-title-row">
                    <strong>🏢 Mapped Facility</strong>
                    <span className="risk-chip low">
                      {(highlightedFacility.type || "Industrial").toUpperCase()}
                    </span>
                  </div>
                  <div className="popup-divider" />
                  <div className="popup-data-row">
                    <span>Name:</span>
                    <strong>{highlightedFacility.name || "Unnamed facility"}</strong>
                  </div>
                  <div className="popup-data-row">
                    <span>Coordinates:</span>
                    <strong>
                      {Number(highlightedFacility.latitude).toFixed(5)},{" "}
                      {Number(highlightedFacility.longitude).toFixed(5)}
                    </strong>
                  </div>
                </div>
              </Popup>
            </CircleMarker>
          )}
          </MapContainer>
          <div className="geo-map-caption">
            <span className="geo-map-source">{baseLayer === "satellite" ? "Esri satellite" : "Standard basemap"}</span>
            {tileFailure && <span className="geo-map-source" role="status">
              {indiaOverview ? "Basemap tiles unavailable · Reference boundaries shown" : "Basemap tiles unavailable"}
            </span>}
          </div>
          <GeoLegend showHotspots={showFIRMSHotspots} showClusters={showFIRMSClusters} showIncidents={layers.thermal} />
          {(linkMessage || message) && <div className="geo-map-feedback" role="status">
            {linkMessage || message}
            {retryLink && <button type="button" className="geo-action" onClick={retryMapLink}>Retry event</button>}
            {!linkMessage && canRetryFirms && (
              <button type="button" className="geo-action" onClick={retryFirms}>Retry</button>
            )}
          </div>}
        </section>

        <aside id="geo-panel" className="geo-panel" aria-label={panelTitle} hidden={!pane}>
          <div className="geo-panel-header">
            <div><h2>{panelTitle}</h2><p>{currentDate}</p></div>
            <button type="button" className="geo-action geo-dismiss" aria-label="Collapse map panel" onClick={() => setPane(null)}>
              <DashboardIcon name="close" size={16} />
            </button>
          </div>
          <div className="geo-panel-body">
            <div hidden={pane !== "playback"}>
              <TemporalFirmsControl startDate={firmsStartDate} endDate={firmsEndDate} playbackDate={firmsPlaybackDate}
                playbackDates={firmsPlaybackDates} isPlaying={firmsIsPlaying} togglePlay={toggleFirmsPlay}
                nextDay={nextFirmsDay} prevDay={prevFirmsDay} setPlaybackDate={setFirmsPlaybackDate}
                total={firmsTotal} loading={firmsLoading} error={firmsError} activePreset={firmsPreset}
                selectPreset={selectFirmsPreset} applyCustomRange={applyFirmsCustomRange}
                retry={retryFirms} validationError={firmsValidationError} />
            </div>
            {pane === "layers" && <GeoLayerControls baseLayer={baseLayer} setBaseLayer={setBaseLayer} layers={layers} setLayers={setLayers}
              showHotspots={showFIRMSHotspots} setShowHotspots={setShowFIRMSHotspots} showClusters={showFIRMSClusters}
              setShowClusters={setShowFIRMSClusters} counts={counts} eventFilters={eventFilters} setEventFilters={setEventFilters}
              verification={verification} setVerification={setVerification} dataMode={dataMode} setDataMode={setDataMode}
              hasSelection={Boolean(selectedFire)} />}

            <div hidden={pane !== "incidents"}>
              {inspectionNote && <p className="geo-map-source" role="status">{inspectionNote}</p>}
              {!selectedFire ? <GeoIncidentQueue incidents={incidents} hotspots={hotspots} incidentState={incidentState}
                hotspotState={hotspotState} onInspect={inspectRecord} persistentCount={activePersistentCount} dataMode={dataMode}
                highCount={activeHighCount} criticalCount={activeCriticalCount} /> : (
                <IncidentInspectionDrawer selectedFire={selectedFire} fires={activeClusteredFires}
                  closeIncident={returnToList} assets={assets} loadingAssets={loadingAssets} assetError={assetError}
                  onZoomFacility={zoomFacility} verifiedLabel={verifiedLabel} alreadyVerified={alreadyVerified}
                  verifyingEvent={verifyingEvent} verificationMessage={verificationMessage} onVerify={verifySelectedEvent}
                  onOpenHistory={(eventId) => onOpenTemporal(eventId || selectedFire.event_id, selectedFire)}
                  onOpenEvaluation={(eventId) => onOpenEvaluation(eventId || selectedFire.event_id)} />
              )}
            </div>
          </div>
        </aside>
      </div>
      <footer className="geo-status" aria-label="Map data summary">
        <span><DashboardIcon name="satellite" size={15} />{dataMode === "india" ? "All-India" : "Eastern India demo"}</span>
        <span><strong>{counts.hotspots}</strong> hotspots</span>
        <span><strong>{counts.clusters}</strong> clusters · up to 10,000 input observations per day</span>
        <span><strong>{counts.incidents}</strong> detections in risk layer</span>
      </footer>
    </main>
  );
}
