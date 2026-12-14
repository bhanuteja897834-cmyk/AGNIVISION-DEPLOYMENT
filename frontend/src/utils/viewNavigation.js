import { normalizeTemporalEventId, readTemporalEventLink } from "../api/temporalExplorer.js";
import { mapCoordinates } from "./geoMapView.js";
import { observationTimestamp } from "./temporalExplorer.js";

const tabs = new Set(["dashboard", "map", "temporal", "evaluation", "verification"]);
const historyKey = "agnivisionInspection";

export function readViewLocation(location) {
  const query = new URLSearchParams(location.search);
  const eventId = readTemporalEventLink(query);
  const tab = query.get("tab");
  const dataMode = query.get("dataset") === "eastern_india" ? "eastern_india" : "india";
  if (tab === "baseline") return { tab: "history", eventId, dataMode };
  if (tab === "history") return { tab: "temporal", eventId, dataMode };
  if (tabs.has(tab)) return { tab, eventId, dataMode };

  const path = location.pathname.toLowerCase();
  const pathTab = ["verification", "map", "temporal", "history", "evaluation", "dashboard"]
    .find((name) => path.includes(name));
  return { tab: pathTab === "history" ? "temporal" : pathTab || (eventId ? "temporal" : "dashboard"), eventId, dataMode };
}

export function viewUrl(location, tab, eventId) {
  const url = new URL(location.href);
  url.searchParams.set("tab", tab === "history" ? "baseline" : tab);
  if (eventId) {
    if (url.searchParams.has("eventId")) url.searchParams.set("eventId", eventId);
    if (url.searchParams.has("event_id") || !url.searchParams.has("eventId")) url.searchParams.set("event_id", eventId);
  } else {
    url.searchParams.delete("eventId");
    url.searchParams.delete("event_id");
  }
  return url;
}

export function createViewHistory(browser) {
  // Only an opaque key is persisted in browser history. Inspection records stay in this app instance.
  const inspections = new Map();
  const instance = crypto.getRandomValues(new Uint32Array(2)).join("-");
  let nextKey = 0;
  function read() {
    const route = readViewLocation(browser.location);
    const saved = inspections.get(browser.history.state?.[historyKey]);
    const inspection = saved?.tab === route.tab && saved.eventId === route.eventId &&
      saved.dataMode === route.dataMode ? saved.inspection : null;
    return { ...route, inspection };
  }

  function write(method, tab, eventId, inspection, dataMode = read().dataMode, changeDataset = false) {
    const state = { ...browser.history.state };
    if (method === "replaceState") inspections.delete(state[historyKey]);
    delete state[historyKey];
    if (inspection) {
      const key = instance + ":" + ++nextKey;
      inspections.set(key, { tab, eventId, inspection, dataMode });
      state[historyKey] = key;
    }
    const url = viewUrl(browser.location, tab, eventId);
    if (changeDataset) url.searchParams.set("dataset", dataMode);
    browser.history[method](state, "", url);
    return { tab, eventId, inspection, dataMode };
  }

  return {
    read,
    navigate(tab, eventId, inspection = null) {
      const current = read();
      const id = eventId === undefined ? current.eventId : normalizeTemporalEventId(eventId);
      if (current.tab === tab && current.eventId === id && (!inspection || current.inspection === inspection)) return current;
      return write("pushState", tab, id, inspection);
    },
    remember(tab, eventId, inspection) {
      return write("replaceState", tab, normalizeTemporalEventId(eventId), inspection);
    },
    selectDataset(dataMode) {
      const current = read();
      if (dataMode === current.dataMode || (dataMode !== "india" && dataMode !== "eastern_india")) return current;
      // Event IDs may refer to different detections in the new dataset.
      return write("pushState", current.tab, "", null, dataMode, true);
    },
  };
}

const observationId = (value) => String(value ?? "").trim().toUpperCase();

export function findInspectedObservation(rows, observation) {
  if (!observation) return -1;
  const id = observationId(observation.observation_id);
  if (id && id !== "N/A") {
    const index = rows.findIndex((row) => observationId(row.observation.observation_id) === id);
    if (index >= 0) return index;
  }
  if (observation.raw_hash) {
    const index = rows.findIndex((row) => row.observation.raw_hash === observation.raw_hash);
    if (index >= 0) return index;
  }
  if ((!id || id === "N/A") && observation.id != null) {
    const rawId = String(observation.id);
    const index = rows.findIndex(({ observation: row }) => {
      const rowId = observationId(row.observation_id);
      return row.id != null && String(row.id) === rawId &&
        (!rowId || rowId === "N/A" || rowId === observationId("OBS-H-" + rawId));
    });
    if (index >= 0) return index;
  }
  // Some map records use a different identifier namespace. Require an exact, unique acquisition match.
  const time = observationTimestamp(observation);
  const point = mapCoordinates(observation.latitude, observation.longitude);
  if (time === null || !point) return -1;
  let match = -1;
  for (let index = 0; index < rows.length; index++) {
    if (rows[index].timestamp !== time) continue;
    const row = rows[index].observation;
    const other = mapCoordinates(row.latitude, row.longitude);
    if (!other || other.lat !== point.lat || other.lon !== point.lon) continue;
    if (observation.satellite && row.satellite && observation.satellite !== row.satellite) continue;
    if (match !== -1) return -1;
    match = index;
  }
  return match;
}

export function describeMapInspection(observation, dateRange, currentDate) {
  if (!observation) return null;
  const timestamp = observationTimestamp(observation);
  const day = timestamp === null ? observation.acq_date : new Date(timestamp).toISOString().slice(0, 10);
  const midnight = typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(day + "T00:00Z") : NaN;
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== day) {
    return "Inspecting a linked observation with no confirmed acquisition date.";
  }
  if (day < dateRange.startDate || day > dateRange.endDate) {
    return "Inspecting the " + day + " UTC observation outside the map’s selected date range. The map range is unchanged.";
  }
  if (day !== currentDate) return "Inspecting the " + day + " UTC observation. Map layers show " + currentDate + ".";
  return null;
}
