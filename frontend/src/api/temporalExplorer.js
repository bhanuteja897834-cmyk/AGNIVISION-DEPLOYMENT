const API_BASE = import.meta.env?.VITE_API_BASE || "";

export const TEMPORAL_CATALOG_PAGE_SIZE = 50;

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const invalidResponse = { status: "invalid-response" };

export function normalizeTemporalEventId(value) {
  return typeof value === "string" ? value.trim().toUpperCase() : "";
}

export function readTemporalEventLink(search) {
  const params = new URLSearchParams(search);
  return normalizeTemporalEventId(params.get("event_id")) || normalizeTemporalEventId(params.get("eventId"));
}

export function temporalCatalogOptions(events, eventId) {
  if (!eventId || events.some((event) => event.event_id === eventId)) return events;
  return [{ event_id: eventId, outsidePage: true }, ...events];
}

async function requestJson(path, signal, read) {
  let response;
  try {
    response = await fetch(API_BASE + path, { signal });
  } catch {
    return { status: "network-error" };
  }
  if (!response.ok) return { status: "http-error", httpStatus: response.status };

  let data;
  try {
    data = await response.json();
  } catch {
    return invalidResponse;
  }
  return read(data);
}

export function loadTemporalCatalog({ mode, target: page }, signal) {
  const params = new URLSearchParams({ mode, page: String(page), page_size: String(TEMPORAL_CATALOG_PAGE_SIZE) });
  return requestJson("/events?" + params, signal, (data) => {
    if (!Array.isArray(data?.events) || !Number.isSafeInteger(data.count) || data.count < 0 ||
        (data.page != null && data.page !== page) ||
        (data.page_size != null && data.page_size !== TEMPORAL_CATALOG_PAGE_SIZE) ||
        (data.total_pages != null && (!Number.isSafeInteger(data.total_pages) || data.total_pages < 1))) {
      return invalidResponse;
    }

    const events = [];
    const seen = new Set();
    for (const event of data.events) {
      const eventId = normalizeTemporalEventId(event?.event_id);
      if (!eventId || seen.has(eventId)) return invalidResponse;
      seen.add(eventId);
      events.push({
        event_id: eventId,
        observation_count: event.observation_count,
        state: event.state,
        risk_level: event.risk_level,
      });
    }
    return {
      status: events.length ? "ready" : "empty",
      events,
      totalEvents: data.count,
      totalObservations: Number.isSafeInteger(data.total_observations) && data.total_observations >= 0
        ? data.total_observations : null,
      totalPages: data.total_pages ?? Math.max(1, Math.ceil(data.count / TEMPORAL_CATALOG_PAGE_SIZE)),
    };
  });
}

export async function loadTemporalHistory({ mode, target: eventId }, signal) {
  const path = "/events/" + encodeURIComponent(eventId) + "/history?" + new URLSearchParams({ mode });
  const result = await requestJson(path, signal, (data) => {
    if (normalizeTemporalEventId(data?.event_id) !== eventId || !Array.isArray(data.observations) ||
        !data.observations.every(isRecord) ||
        (data.observation_count != null && data.observation_count !== data.observations.length)) {
      return invalidResponse;
    }
    return { status: data.observations.length ? "ready" : "empty", data };
  });
  return result.status === "http-error" && result.httpStatus === 404 ? { status: "not-found" } : result;
}
