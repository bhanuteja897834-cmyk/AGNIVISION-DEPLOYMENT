import { readTemporalNumber, readTemporalRiskScore } from "./temporalExplorerView.js";

export const temporalMetrics = {
  brightness: (observation) => readTemporalNumber(observation.bright_ti4 ?? observation.brightness),
  frp: (observation) => readTemporalNumber(observation.frp),
  risk: (observation) => readTemporalRiskScore(observation.risk_score),
};

export function prepareTemporalChart(rows) {
  const dated = [];
  const byIndex = new Map();
  const ties = new Map();
  rows.forEach(({ observation, timestamp, sourceIndex }, index) => {
    if (!Number.isFinite(timestamp)) return;
    const point = {
      index, sourceIndex, timestamp,
      brightness: temporalMetrics.brightness(observation),
      frp: temporalMetrics.frp(observation),
      risk: temporalMetrics.risk(observation),
      riskLevel: observation.risk_level,
    };
    byIndex.set(index, point);
    const previous = dated.at(-1);
    if (previous?.timestamp === timestamp) {
      const group = ties.get(timestamp);
      if (group) group.push(point);
      else ties.set(timestamp, [previous, point]);
    }
    dated.push(point);
  });
  // The Explorer already provides stable, newest-first UTC rows.
  return { dated, byIndex, ties, newest: dated[0]?.timestamp, oldest: dated.at(-1)?.timestamp };
}

export function temporalTimeFraction(timestamp, newest, oldest) {
  return newest === oldest ? 0.5 : (newest - timestamp) / (newest - oldest);
}

export function temporalSeriesStats(points, metric) {
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  let count = 0;
  for (const point of points) {
    const value = point[metric];
    if (value === null) continue;
    min = Math.min(min, value);
    max = Math.max(max, value);
    sum += value;
    count++;
  }
  return count ? { min, max, average: sum / count } : null;
}

export function sampleTemporalSeries(chart, metric, width) {
  const { dated, ties, newest, oldest } = chart;
  if (dated.length <= width / 2) return dated;

  // Keep extrema in eight CSS-pixel columns. Keep all ties and both sides of
  // each missing-data boundary, even when that exceeds the usual pixel budget.
  const buckets = Math.max(1, Math.ceil(width / 8));
  const columns = new Array(buckets);
  const keep = new Uint8Array(dated.length);
  keep[0] = keep[dated.length - 1] = 1;
  dated.forEach((point, i) => {
    const value = point[metric];
    const missing = value === null;
    if (ties.has(point.timestamp)) keep[i] = 1;
    if (i > 0 && (dated[i - 1][metric] === null) !== missing) keep[i - 1] = keep[i] = 1;

    const pixel = Math.min(buckets - 1, Math.floor(temporalTimeFraction(point.timestamp, newest, oldest) * buckets));
    const column = columns[pixel] ?? (columns[pixel] = { min: -1, max: -1, missing: -1 });
    if (missing) {
      if (column.missing < 0) column.missing = i;
    } else {
      if (column.min < 0 || value < dated[column.min][metric]) column.min = i;
      if (column.max < 0 || value > dated[column.max][metric]) column.max = i;
    }
  });
  for (const column of columns) {
    if (!column) continue;
    for (const index of [column.min, column.max, column.missing]) {
      if (index >= 0) keep[index] = 1;
    }
  }
  return dated.filter((_, index) => keep[index]);
}

export function temporalLinePath(points, metric, x, y) {
  const commands = [];
  let previous = null;
  for (const point of points) {
    const value = point[metric];
    if (value !== null && previous?.[metric] != null &&
        point.index === previous.index + 1 && point.timestamp !== previous.timestamp) {
      commands.push("M", x(previous).toFixed(2), y(previous[metric]).toFixed(2),
        "L", x(point).toFixed(2), y(value).toFixed(2));
    }
    previous = point;
  }
  return commands.join(" ");
}
