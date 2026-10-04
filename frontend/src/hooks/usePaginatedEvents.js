import { useState, useEffect, useCallback } from "react";

const API_BASE = import.meta.env.VITE_API_BASE || "";

/**
 * Reusable server-side pagination hook for the persistent event catalog.
 * Manages page state, total counts, page boundaries, loading states,
 * and direct jumps to specific event IDs (e.g. EVT-002952, EVT-004668).
 */
export function usePaginatedEvents({
  dataMode = "india",
  pageSize = 50,
  initialPage = 1
} = {}) {
  const [page, setPage] = useState(initialPage);
  const [events, setEvents] = useState([]);
  const [totalEvents, setTotalEvents] = useState(0);
  const [totalObservations, setTotalObservations] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const totalPages = Math.max(1, Math.ceil(totalEvents / pageSize));

  // Fetch page data with AbortController
  const fetchPage = useCallback(
    async (targetPage, mode = dataMode) => {
      setLoading(true);
      setError(null);
      try {
        const modeParam = mode ? `&mode=${encodeURIComponent(mode)}` : "";
        const url = `${API_BASE}/events?page=${targetPage}&page_size=${pageSize}${modeParam}`;
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}: Failed to load events`);
        const data = await res.json();

        const count = Number(data?.count || 0);
        const items = Array.isArray(data?.events) ? data.events : [];

        setEvents(items);
        setTotalEvents(count);
        setTotalObservations(Number(data?.total_observations || 0));
        setPage(targetPage);
        return { success: true, count, items };
      } catch (err) {
        setError(err.message || "Failed to load events");
        return { success: false, error: err };
      } finally {
        setLoading(false);
      }
    },
    [dataMode, pageSize]
  );

  // Initial and mode-change load
  useEffect(() => {
    fetchPage(page, dataMode);
  }, [page, dataMode, fetchPage]);

  // Reset to page 1 if dataMode changes
  useEffect(() => {
    setPage(1);
  }, [dataMode]);

  // Pagination navigation helpers
  const goToPage = useCallback(
    (p) => {
      const clamped = Math.max(1, Math.min(totalPages, Number(p) || 1));
      setPage(clamped);
    },
    [totalPages]
  );

  const nextPage = useCallback(() => {
    if (page < totalPages) setPage((p) => p + 1);
  }, [page, totalPages]);

  const prevPage = useCallback(() => {
    if (page > 1) setPage((p) => p - 1);
  }, [page]);

  const firstPage = useCallback(() => {
    setPage(1);
  }, []);

  const lastPage = useCallback(() => {
    setPage(totalPages);
  }, [totalPages]);

  // Jump to specific event ID
  const jumpToEvent = useCallback(
    async (eventId) => {
      if (!eventId) return null;
      const cleanId = String(eventId).trim().toUpperCase();

      // Check if event is in currently loaded page
      const inCurrent = events.find((e) => e.event_id?.toUpperCase() === cleanId);
      if (inCurrent) return inCurrent;

      // Fetch single event detail to verify existence and get full object
      let fetchedEvent = null;
      try {
        const modeParam = dataMode ? `?mode=${encodeURIComponent(dataMode)}` : "";
        const res = await fetch(`${API_BASE}/events/${cleanId}${modeParam}`);
        if (res.ok) {
          fetchedEvent = await res.json();
        }
      } catch {
        // Fallback
      }

      // If numeric event ID (EVT-XXXXXX), calculate and switch to estimated page
      const match = cleanId.match(/^EVT-(\d+)$/i);
      if (match) {
        const seq = parseInt(match[1], 10);
        const estimatedPage = Math.max(1, Math.min(totalPages, Math.ceil(seq / pageSize)));
        if (estimatedPage !== page) {
          setPage(estimatedPage);
        }
      }

      // If fetched, ensure it is added to events list so dropdowns immediately display it
      if (fetchedEvent) {
        setEvents((prev) => {
          if (prev.some((e) => e.event_id?.toUpperCase() === cleanId)) return prev;
          return [fetchedEvent, ...prev];
        });
        return fetchedEvent;
      }

      return null;
    },
    [events, dataMode, pageSize, totalPages, page]
  );

  return {
    events,
    page,
    totalPages,
    totalEvents,
    totalObservations,
    loading,
    error,
    goToPage,
    nextPage,
    prevPage,
    firstPage,
    lastPage,
    hasNext: page < totalPages,
    hasPrev: page > 1,
    refetch: () => fetchPage(page, dataMode),
    jumpToEvent
  };
}
