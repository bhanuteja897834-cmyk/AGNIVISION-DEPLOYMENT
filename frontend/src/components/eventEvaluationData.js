import { useEffect, useMemo, useState } from "react";
import { fetchHistoricalData } from "../api/historicalBaseline.js";
import { normalizeTemporalEventId } from "../api/temporalExplorer.js";
import { mapCoordinates } from "../utils/geoMapView.js";
import { readTemporalNumber } from "../utils/temporalExplorerView.js";

const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const optionalRecords = (items) => items == null || (Array.isArray(items) && items.every(record));
const optionalStrings = (items) => items == null || (Array.isArray(items) && items.every((item) => typeof item === "string"));
const strength = (value) => value == null || typeof value === "string";

export function evaluationMeasure(value, unit = "") {
  const number = readTemporalNumber(value);
  return number === null ? "Unavailable" : unit ? number + " " + unit : String(number);
}

export function probabilityPercent(value, precision = 1) {
  const number = readTemporalNumber(value);
  return number === null || number < 0 || number > 1 ? null : (number * 100).toFixed(precision);
}

export function evaluationCentroid(data) {
  const center = data?.spatial_summary?.centroid ?? data?.centroid;
  return mapCoordinates(center?.latitude, center?.longitude);
}

export function evaluationAssetCount(data, field) {
  return data?.fallback && field !== "industrial" ? null : data?.counts?.[field] ?? null;
}

export function evaluationComparison(current, reference, deviation, unit) {
  const event = readTemporalNumber(current);
  const baseline = readTemporalNumber(reference);
  if (event === null || baseline === null) return null;
  const value = readTemporalNumber(deviation);
  const spread = value !== null && value >= 0 ? value : null;
  const min = unit === "MW" ? Math.min(0, event, baseline) : Math.min(event, baseline - (spread ?? 0) * 1.5) - 5;
  const max = unit === "MW" ? Math.max(event, baseline + (spread ?? 0) * 1.5, 5) * 1.2
    : Math.max(event, baseline + (spread ?? 0) * 1.5) + 5;
  const position = (measurement) => (measurement - min) * 100 / (max - min);
  const low = unit === "MW" ? Math.max(min, baseline - (spread ?? 0)) : baseline - (spread ?? 0);
  return {
    event: position(event),
    reference: position(baseline),
    band: spread === null ? null : { from: position(low), width: position(baseline + spread) - position(low) },
  };
}

export function evaluationSeries(observations, field) {
  const segments = [];
  let current = null;
  for (const [index, observation] of observations.entries()) {
    const value = readTemporalNumber(field === "brightness" ? observation.bright_ti4 ?? observation.brightness : observation.frp);
    if (value === null) {
      current = null;
      continue;
    }
    if (!current) {
      current = [];
      segments.push(current);
    }
    current.push({ index, observation, value });
  }
  return segments;
}

export function evaluationUrls(base, eventId, mode, modelVersion) {
  const params = new URLSearchParams({ mode });
  const url = base + "/events/" + encodeURIComponent(eventId);
  const event = (resource) => eventId ? url + "/" + resource + "?" + params : null;
  return {
    baseline: base + "/historical-baseline/summary?" + params,
    anomaly: event("anomaly"),
    evidence: event("evidence"),
    classification: event("classification"),
    assessment: event("assessment"),
    prediction: eventId ? base + "/ml/predict?" + new URLSearchParams({
      event_id: eventId, mode, model_version: modelVersion,
    }) : null,
  };
}

const evaluationModelVersions = { v2: "v2_28feature_candidate_b", v3: "v3_28feature_6class" };

export function isExactEvaluationPrediction(data, selectedVersion) {
  const expected = evaluationModelVersions[selectedVersion];
  return Boolean(expected && data?.status === "ready" && typeof data.predicted_class === "string" &&
    data.model_version === expected && data.model_type === "RandomForestClassifier" && !data.fallback_used);
}

const validators = {
  evidence: (data) => record(data.summary) &&
    ["thermal", "temporal", "spatial"].every((field) => strength(data[field]?.strength)) &&
    optionalStrings(data.contradictions) &&
    ["available_evidence", "missing_evidence", "limitations"].every((field) => optionalStrings(data.data_quality?.[field])),
  classification: (data) => typeof data.classification === "string" &&
    optionalStrings(data.supporting_evidence) && optionalRecords(data.rules_triggered) &&
    optionalRecords(data.alternative_explanations) && optionalStrings(data.limitations),
  assessment: (data) => typeof data.assessment === "string" && strength(data.assessment_confidence) && strength(data.ml_class),
  prediction: (data, modelVersion) => isExactEvaluationPrediction(data, modelVersion),
  assets: (data) => data.ok === true && record(data.counts) && Array.isArray(data.assets) && data.assets.every(record),
};

export async function loadEvaluationResource({ url, kind, eventId, modelVersion }, signal) {
  if (kind === "baseline" || kind === "anomaly") {
    const data = await fetchHistoricalData(url, kind === "baseline" ? "summary" : kind, { signal });
    if (eventId && normalizeTemporalEventId(data.event_id) !== eventId) {
      throw new Error("The historical comparison returned a different event.");
    }
    return data;
  }
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error("Request failed (HTTP " + response.status + ").");
  const data = await response.json().catch(() => null);
  if (!record(data) || (eventId && normalizeTemporalEventId(data.event_id) !== eventId)) {
    throw new Error("The service returned an invalid response for this request.");
  }
  if (data.status?.toString().toLowerCase() === "unavailable") {
    throw new Error(typeof data.reason === "string" && data.reason ? data.reason : "This source is unavailable.");
  }
  if (!validators[kind](data, modelVersion)) {
    throw new Error(kind === "prediction" ? "The response did not serve the selected model." :
      "The service returned an invalid response for this request.");
  }
  return data;
}

export function evaluationResourceState(request, settled) {
  if (!request.url) return { data: null, loading: false, error: null };
  return settled?.request === request ? settled : { data: null, loading: true, error: null };
}

export function startEvaluationResource(request, publish, load = loadEvaluationResource) {
  if (!request.url) return;
  const controller = new AbortController();
  let timer;
  async function read(attempt) {
    try {
      const data = await load(request, controller.signal);
      if (controller.signal.aborted) return;
      if (request.kind === "assets" && data.status === "loading" && !data.cached) {
        if (attempt >= 8) throw new Error("OpenStreetMap context did not finish loading.");
        timer = setTimeout(() => read(attempt + 1), 2500);
      } else {
        publish({ request, data, loading: false, error: null });
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      if (request.kind === "assets" && attempt < 8) {
        timer = setTimeout(() => read(attempt + 1), 2500);
      } else {
        publish({ request, data: null, loading: false, error: error.message || "This source is unavailable." });
      }
    }
  }
  read(1);
  return () => {
    controller.abort();
    clearTimeout(timer);
  };
}

export function useEvaluationResource(url, kind, eventId = null, modelVersion = null) {
  const [attempt, setAttempt] = useState(0);
  const [settled, setSettled] = useState(null);
  const request = useMemo(() => ({ url, kind, eventId, modelVersion, attempt }), [url, kind, eventId, modelVersion, attempt]);
  useEffect(() => startEvaluationResource(request, setSettled), [request]);
  return { ...evaluationResourceState(request, settled), retry: () => setAttempt((previous) => previous + 1) };
}
