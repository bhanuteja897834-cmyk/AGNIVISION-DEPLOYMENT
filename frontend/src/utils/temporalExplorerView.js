export function readTemporalNumber(value) {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function readTemporalRiskScore(value) {
  const score = readTemporalNumber(value);
  return score !== null && score >= 0 && score <= 100 ? score : null;
}

export function temporalRiskColor(level) {
  switch (String(level ?? "").trim().toLowerCase()) {
    case "critical": return "#dc2626";
    case "high": return "#ea580c";
    case "moderate": return "#d97706";
    case "low": return "#16a34a";
    default: return "#64748b";
  }
}

export function temporalCoordinates(observation) {
  const latitude = readTemporalNumber(observation?.latitude);
  const longitude = readTemporalNumber(observation?.longitude);
  return latitude !== null && longitude !== null &&
    Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 ? [latitude, longitude] : null;
}

export function formatTemporalCoordinates(observation, precision) {
  const point = temporalCoordinates(observation);
  return point ? point.map((value) => value.toFixed(precision) + "°").join(", ") : "Unavailable";
}

export function observationIndexForKey(key, index, count) {
  if (count < 1) return null;
  switch (key) {
    case "ArrowLeft":
    case "ArrowUp": return Math.max(0, index - 1);
    case "ArrowRight":
    case "ArrowDown": return Math.min(count - 1, index + 1);
    case "Home": return 0;
    case "End": return count - 1;
    default: return null;
  }
}
