import { readTemporalNumber } from "./temporalExplorerView.js";

export const INDIA_BOUNDS = [[6.749, 68.165], [35.496, 97.344]];

const emptyRecords = [];
const formatCount = new Intl.NumberFormat("en-IN");

export function describeMapData(date, hotspots, clusters, incidents) {
  const hotspotState = getLayerState(hotspots);
  const clusterState = getLayerState(clusters);
  const incidentState = getLayerState(incidents);
  const visibleHotspots = hotspotState === "ready" ? hotspots.records : emptyRecords;
  const visibleClusters = clusterState === "ready" ? clusters.records : emptyRecords;
  const visibleIncidents = incidentState === "ready" ? incidents.records : emptyRecords;
  const retryFirms = hotspotState === "error" || clusterState === "error";

  let message = null;
  if (hotspots.loading) {
    message = "Loading observations for " + date;
  } else if (hotspotState === "error" && clusterState === "error") {
    message = "FIRMS data unavailable";
  } else if (hotspotState === "error") {
    message = "FIRMS hotspots unavailable";
  } else if (clusterState === "error") {
    message = "FIRMS clusters unavailable";
  } else if (!visibleHotspots.length && !visibleClusters.length && !visibleIncidents.length) {
    if (incidentState === "loading") message = "Loading detections for " + date;
    else if (incidentState === "error") message = "Detections unavailable";
    else message = "No thermal records for " + date;
  }

  return {
    hotspots: visibleHotspots,
    clusters: visibleClusters,
    incidents: visibleIncidents,
    hotspotState,
    incidentState,
    message,
    retryFirms,
    counts: {
      hotspots: layerCount(hotspotState, hotspots.total),
      clusters: layerCount(clusterState, visibleClusters.length),
      incidents: layerCount(incidentState, visibleIncidents.length),
    },
  };
}

function getLayerState({ loading, error }) {
  if (loading) return "loading";
  return error ? "error" : "ready";
}

function layerCount(state, count) {
  if (state === "loading") return "Loading";
  if (state === "error") return "Unavailable";
  return formatCount.format(count);
}

export const RISK_COLORS = {
  critical: "#ff6989",
  high: "#ffa375",
  moderate: "#ebc471",
  low: "#65cdbc",
  unassessed: "#94a3b8",
};

export const CLUSTER_COLORS = {
  LOW: "#77aaff",
  MODERATE: "#a494ff",
  HIGH: "#eea06f",
  VERY_HIGH: "#ff6989"
};

export function mapCoordinates(latitude, longitude) {
  const lat = readTemporalNumber(latitude);
  const lon = readTemporalNumber(longitude);
  return lat !== null && lon !== null &&
    Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

export function parseMapCoordinates(text) {
  const match = String(text).trim().match(/^([+-]?(?:\d+(?:\.\d+)?|\.\d+))\s*,\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+))$/);
  return match ? mapCoordinates(match[1], match[2]) : null;
}

export function mapMarkStyle(kind, record, zoom) {
  const overview = zoom < 8;
  if (kind === "cluster") {
    const count = Math.max(1, Number(record.observation_count) || 1);
    const color = CLUSTER_COLORS[record.frp_intensity] || CLUSTER_COLORS.LOW;
    return { radius: Math.min(22, (overview ? 4 : 7) + Math.log2(count + 1) * 2.5),
      color, fillColor: color, opacity: 0.86, fillOpacity: overview ? 0.12 : 0.2, weight: overview ? 1.2 : 1.8 };
  }
  if (kind === "hotspot") {
    const frp = Math.sqrt(Math.max(0, Number(record.frp) || 0));
    return { radius: Math.min(overview ? 3 : 7, (overview ? 1.6 : 3) + frp / 2),
      color: "#ffe2aa", fillColor: "#f6ab55", opacity: 0.9, fillOpacity: 0.83, weight: overview ? 0.35 : 0.8 };
  }
  const color = RISK_COLORS[String(record.risk_level || "").toLowerCase()] || RISK_COLORS.unassessed;
  return { radius: overview ? 4.6 : 7, color, fillColor: color, opacity: 0.9,
    fillOpacity: overview ? 0.04 : 0.18, weight: overview ? 1.1 : 1.7, dashArray: overview ? "2 2" : "3 2" };
}
