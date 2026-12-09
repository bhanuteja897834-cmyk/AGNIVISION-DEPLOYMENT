const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isCount = (value) => Number.isInteger(value) && value >= 0;
const isMeasurement = (value) => value == null || Number.isFinite(value);
const isDate = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
const hasMeasurements = (value, keys) => isObject(value) && keys.every((key) => isMeasurement(value[key]));
const isMetric = (value) => value == null || hasMeasurements(value, ["mean", "median", "max"]);
const isRegion = (value) => value == null || (isObject(value) && typeof value.name === "string" &&
  ["west", "south", "east", "north"].every((key) => Number.isFinite(value[key])));

export const isHistoricalUnavailable = (data) =>
  typeof data?.status === "string" && data.status.toLowerCase() === "unavailable";

export function historicalDayCount(day) {
  return day.status === "unavailable" ? "Unavailable" : `${day.observation_count} observations`;
}

function isBaselineDay(day) {
  if (!isObject(day) || !isDate(day.date)) return false;
  if (day.status === "unavailable") {
    return day.observation_count === null && day.brightness_ti4 == null && day.frp == null;
  }
  if (day.status === "zero_observations") {
    return day.observation_count === 0 && day.brightness_ti4 == null && day.frp == null;
  }
  return day.status === "valid_with_observations" && isCount(day.observation_count) &&
    day.observation_count > 0 && isMetric(day.brightness_ti4) && isMetric(day.frp);
}

const anomalyMetrics = (metrics) => hasMeasurements(metrics, [
  "observation_count", "observation_days", "mean_brightness", "max_brightness", "mean_frp", "max_frp",
]);

const validators = {
  summary: (data) => typeof data.dataset === "string" && isDate(data.period?.start) && isDate(data.period?.end) &&
    isRegion(data.monitoring_region) && (data.dataset_type == null || typeof data.dataset_type === "string") &&
    isCount(data.statistics?.observation_count) && isMetric(data.statistics.brightness_ti4) && isMetric(data.statistics.frp),
  daily: (data) => Array.isArray(data.days) && data.days.length > 0 && data.days.every(isBaselineDay),
  grid: (data) => isRegion(data.monitoring_region) && Array.isArray(data.cells) && data.total_populated_cells === data.cells.length &&
    data.cells.every((cell) => hasMeasurements(cell, ["center_lat", "center_lon", "lat_min", "lat_max", "lon_min", "lon_max",
      "mean_bright_ti4", "median_bright_ti4", "mean_frp"]) && typeof cell.cell_id === "string" && isCount(cell.observation_count)),
  anomaly: (data) => data.status === "AVAILABLE" && typeof data.interpretation === "string" &&
    anomalyMetrics(data.current_metrics) && anomalyMetrics(data.baseline_metrics) &&
    hasMeasurements(data.comparisons, ["brightness_difference", "brightness_percent_difference", "frp_difference",
      "frp_percent_difference", "observation_activity_ratio"]) && typeof data.grid_cell?.cell_id === "string",
};

export async function fetchHistoricalData(url, kind, { signal, includeUnavailable = false } = {}) {
  let response;
  try {
    response = await fetch(url, { signal });
  } catch {
    throw new Error("Could not connect to the historical baseline service.");
  }
  const data = await response.json().catch(() => null);
  if (isHistoricalUnavailable(data)) {
    const reason = typeof data.reason === "string" && data.reason.trim() ? data.reason : "Historical baseline data is unavailable.";
    if (includeUnavailable) {
      return {
        status: "UNAVAILABLE",
        reason,
        event_id: typeof data.event_id === "string" ? data.event_id : null,
        interpretation: typeof data.interpretation === "string" ? data.interpretation : null,
        current_metrics: anomalyMetrics(data.current_metrics) ? data.current_metrics : null,
      };
    }
    throw new Error(reason);
  }
  if (!response.ok) throw new Error(`The historical baseline service returned HTTP ${response.status}.`);
  if (!isObject(data) || !validators[kind](data)) {
    throw new Error("The historical baseline service returned an invalid response.");
  }
  return data;
}

export async function loadHistoricalBaseline(apiBase, mode, signal) {
  const url = `${apiBase}/historical-baseline`;
  const query = mode ? `?mode=${encodeURIComponent(mode)}` : "";
  const summary = await fetchHistoricalData(`${url}/summary${query}`, "summary", { signal });
  const [daily, grid] = await Promise.all([
    fetchHistoricalData(`${url}/daily${query}`, "daily", { signal }),
    fetchHistoricalData(`${url}/grid${query}`, "grid", { signal }),
  ]);
  return { summary, daily, grid };
}
