import { useEffect, useMemo, useRef, useState } from "react";
import { normalizeTemporalEventId } from "../api/temporalExplorer.js";
import { readTemporalNumber } from "../utils/temporalExplorerView.js";

const empty = [];
const cacheMs = 25_000;

function riskFromReadings(brightness, frp, confidence) {
  const label = String(confidence ?? "").trim().toLowerCase();
  if (brightness === null || frp === null || !["h", "high", "n", "nominal", "l", "low"].includes(label)) return null;
  const brightnessScore = brightness > 360 ? 40 : brightness > 340 ? 30 : brightness > 320 ? 20 : 10;
  const frpScore = frp > 50 ? 30 : frp > 20 ? 20 : frp > 5 ? 10 : 0;
  const confidenceScore = label === "h" || label === "high" ? 20 : label === "n" || label === "nominal" ? 10 : 0;
  const score = brightnessScore + frpScore + confidenceScore;
  return score >= 70 ? "Critical" : score >= 50 ? "High" : score >= 30 ? "Moderate" : "Low";
}

export function normalizeObservation(record, demo = false) {
  const brightness = readTemporalNumber(record.bright_ti4) ?? readTemporalNumber(record.brightness);
  const frp = readTemporalNumber(record.frp);
  const geo = record.geographic_validation;
  return {
    ...record,
    latitude: readTemporalNumber(record.latitude),
    longitude: readTemporalNumber(record.longitude),
    bright_ti4: brightness,
    brightness,
    bright_ti5: readTemporalNumber(record.bright_ti5),
    frp,
    observation_id: record.observation_id || (!demo && record.id != null ? "OBS-H-" + record.id : null),
    risk_level: record.risk_level || (demo ? null : riskFromReadings(brightness, frp, record.confidence)),
    risk_score: readTemporalNumber(record.risk_score),
    state: record.state || geo?.state || null,
    district: record.district || geo?.district || null,
    city: record.city || geo?.city || null,
    geographic_validation: {
      ...geo,
      domain: geo?.domain || record.domain || null,
      state: geo?.state || record.state || null,
      district: geo?.district || record.district || null,
      city: geo?.city || record.city || null,
    },
  };
}

export function readObservationFeed(data, { demo, start, end }) {
  const list = demo ? data?.fires : data?.hotspots ?? data?.observations;
  if (!Array.isArray(list) || list.some((entry) => !entry || typeof entry !== "object" || Array.isArray(entry)) ||
      ["error", "unavailable", "loading"].includes(String(data?.status).toLowerCase()) ||
      (!demo && ((data.start_date && data.start_date !== start) || (data.end_date && data.end_date !== end)))) {
    throw new Error("The service returned an invalid observation response.");
  }
  const total = demo ? list.length : data.total ?? data.total_matching ?? list.length;
  if (!Number.isSafeInteger(total) || total < list.length) throw new Error("The service returned an invalid observation count.");
  return { fires: list.map((entry) => normalizeObservation(entry, demo)), total };
}

export function observationFeedState(request, result) {
  return result?.request === request ? result : { fires: empty, total: null, error: null, loading: true, online: true };
}

export function unverifiedEventCount(fires, verifiedEvents) {
  const verified = new Set(verifiedEvents.map((record) => normalizeTemporalEventId(record?.event_id)));
  const events = new Set(fires.map((record) => normalizeTemporalEventId(record?.event_id)).filter((id) => /^EVT-\d+$/.test(id)));
  return [...events].filter((id) => !verified.has(id)).length;
}

export function useObservationFeed(apiBase, dataMode, { startDate, endDate }) {
  const demo = dataMode === "eastern_india";
  const start = demo ? "" : startDate;
  const end = demo ? "" : endDate;
  const cache = useRef(new Map());
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const request = useMemo(() => {
    const query = new URLSearchParams({ start_date: start, end_date: end, limit: "10000" });
    const path = demo ? "/fires?mode=eastern_india" : "/api/v1/hotspots?" + query;
    return { url: apiBase + path, demo, start, end, attempt };
  }, [apiBase, demo, start, end, attempt]);

  useEffect(() => {
    const cached = cache.current.get(request.url);
    if (cached && Date.now() - cached.at < cacheMs) {
      setResult({ ...cached.value, request, error: null, loading: false, online: true });
      return;
    }
    if (!request.demo && (!request.start || !request.end || request.start > request.end)) {
      setResult({ request, fires: empty, total: null, error: "Choose a valid observation window.", loading: false, online: true });
      return;
    }
    const controller = new AbortController();
    let active = true;
    let online = false;
    const timeout = setTimeout(() => controller.abort(), 70_000);
    async function load() {
      try {
        const response = await fetch(request.url, { signal: controller.signal });
        online = true;
        if (!response.ok) {
          throw new Error(response.status === 400 ? "The observation window was rejected." : "The observation service returned HTTP " + response.status + ".");
        }
        const value = readObservationFeed(await response.json(), request);
        if (!active) return;
        controller.signal.throwIfAborted();
        cache.current.set(request.url, { at: Date.now(), value });
        setResult({ ...value, request, error: null, loading: false, online });
      } catch (error) {
        if (!active) return;
        const message = controller.signal.aborted ? "The observation request timed out." :
          online ? error instanceof SyntaxError ? "The service returned an invalid observation response." : error.message :
            "Could not reach the observation service.";
        setResult({ request, fires: empty, total: null, error: message, loading: false, online });
      } finally {
        clearTimeout(timeout);
      }
    }
    load();
    return () => { active = false; clearTimeout(timeout); controller.abort(); };
  }, [request]);

  return {
    ...observationFeedState(request, result),
    retry() { cache.current.delete(request.url); setAttempt((value) => value + 1); },
  };
}
