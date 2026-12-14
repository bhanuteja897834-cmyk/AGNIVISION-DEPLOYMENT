import { useEffect, useMemo, useState } from "react";
import { fetchHistoricalData, isHistoricalUnavailable } from "../api/historicalBaseline.js";
import { normalizeTemporalEventId } from "../api/temporalExplorer.js";
import { parseMapCoordinates } from "../utils/geoMapView.js";
import { formatObservationDate } from "../utils/temporalExplorer.js";

export const baselineNumber = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });

export function measure(value, unit = "") {
  if (!Number.isFinite(value)) return "Unavailable";
  return baselineNumber.format(value) + (unit ? " " + unit : "");
}

export function signedMeasure(value, unit) {
  if (!Number.isFinite(value)) return "Unavailable";
  return (value > 0 ? "+" : "") + measure(value, unit);
}

export function archiveDate(date) {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const time = Date.parse(date + "T00:00Z");
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date ? time : null;
}

export function archivePeriod(period) {
  const start = archiveDate(period?.start);
  const end = archiveDate(period?.end);
  return start === null || end === null || start > end ? "Reference dates unavailable" :
    formatObservationDate(start) + " – " + formatObservationDate(end);
}

export const dayLabels = {
  valid_with_observations: "Observations available",
  zero_observations: "Confirmed empty",
  unavailable: "Day unavailable",
};

export const trendMetrics = {
  observation_count: { label: "Detections", unit: "" },
  brightness_ti4: { label: "Brightness temperature", unit: "K" },
  frp: { label: "Fire radiative power", unit: "MW" },
};

export function filterArchiveDays(days, from, to) {
  if (archiveDate(from) === null || archiveDate(to) === null || from > to) return null;
  return days.filter(({ date }) => date >= from && date <= to);
}

export function archiveDayMeasurement(day, metric, statistic) {
  if (day.status === "unavailable") return { value: null, state: "unavailable" };
  if (day.status === "zero_observations") return { value: metric === "observation_count" ? 0 : null, state: "empty" };
  const value = metric === "observation_count" ? day.observation_count : day[metric]?.[statistic];
  if (Number.isFinite(value)) return { value, state: value === 0 ? "zero" : "measured" };
  return { value: null, state: "unrecorded" };
}

export function archiveTrend(days, metric, statistic) {
  const plotted = days.map((day) => ({ day, ...archiveDayMeasurement(day, metric, statistic) }));
  const values = plotted.map(({ value }) => value).filter(Number.isFinite);
  const brightness = metric === "brightness_ti4";
  const min = brightness && values.length ? Math.min(...values) : Math.min(0, ...values);
  const max = values.length ? Math.max(brightness ? -Infinity : 0, ...values) : null;
  const lower = brightness && min === max ? min - 1 : min;
  const upper = max === null ? null : max === lower ? lower + 1 : max;
  const confirmed = days.filter(({ status }) => status !== "unavailable");
  const observed = confirmed.filter(({ status }) => status === "valid_with_observations");
  const count = confirmed.length ? confirmed.reduce((sum, day) => sum + day.observation_count, 0) : null;
  const peak = observed.reduce((best, day) => !best || day.observation_count > best.observation_count ? day : best, null);
  return { plotted, lower, upper, confirmed: confirmed.length, count, peak };
}

export const gridPageSize = 12;

export function searchArchiveGrid(cells, input, sort) {
  const query = input.trim().toLowerCase();
  const position = parseMapCoordinates(query);
  const filtered = !query ? cells : cells.filter((cell) => {
    if (position) {
      return [cell.lat_min, cell.lat_max, cell.lon_min, cell.lon_max].every(Number.isFinite) &&
        position.lat >= cell.lat_min && position.lat < cell.lat_max &&
        position.lon >= cell.lon_min && position.lon < cell.lon_max;
    }
    return cell.cell_id.toLowerCase().includes(query) ||
      [cell.center_lat, cell.center_lon].some((value) => Number.isFinite(value) && String(value).includes(query));
  });
  return [...filtered].sort((a, b) => {
    const first = Number.isFinite(a[sort]) ? a[sort] : -Infinity;
    const second = Number.isFinite(b[sort]) ? b[sort] : -Infinity;
    return (first === second ? 0 : second - first) || b.observation_count - a.observation_count ||
      a.cell_id.localeCompare(b.cell_id);
  });
}

export function baselineReadState(request, settled) {
  if (!request.url) return { status: "idle" };
  return request === settled?.request ? settled.result : { status: "loading" };
}

export function startBaselineRead(request, publish, load = fetchHistoricalData) {
  if (!request.url) return;
  const controller = new AbortController();
  const { signal } = controller;
  function commit(result) {
    if (!signal.aborted) publish({ request, result });
  }
  load(request.url, request.kind, { signal, includeUnavailable: true }).then((data) => {
    if (signal.aborted) return;
    const unavailable = isHistoricalUnavailable(data);
    if (request.eventId && (!unavailable || data.event_id) && normalizeTemporalEventId(data.event_id) !== request.eventId) {
      commit({ status: "error", reason: "The comparison service returned a different event." });
    } else {
      commit(unavailable ? { status: "unavailable", data, reason: data.reason } : { status: "ready", data });
    }
  }).catch((error) => commit({ status: "error", reason: error.message }));
  return () => controller.abort();
}

export function useBaselineRead(url, kind, revision, eventId = "") {
  const [attempt, setAttempt] = useState(0);
  const [settled, setSettled] = useState(null);
  const request = useMemo(() => ({ url, kind, revision, eventId, attempt }), [url, kind, revision, eventId, attempt]);
  useEffect(() => startBaselineRead(request, setSettled), [request]);
  return { ...baselineReadState(request, settled), retry: () => setAttempt((previous) => previous + 1) };
}
