import { useEffect, useMemo, useState } from "react";
import { loadTemporalCatalog, loadTemporalHistory } from "../api/temporalExplorer.js";

const emptyEvents = [];

export function getTemporalRequestState(request, settled) {
  if (!request.target) return { status: "idle" };
  return settled?.request === request ? settled.result : { status: "loading" };
}

export function startTemporalRequest(request, load, publish) {
  if (!request.target) return;
  const controller = new AbortController();
  load(request, controller.signal).then((result) => {
    if (!controller.signal.aborted) publish({ request, result });
  });
  return () => controller.abort();
}

function useTemporalRequest(mode, target, load) {
  const [attempt, setAttempt] = useState(0);
  const [settled, setSettled] = useState(null);
  // A new request identity also masks an earlier result when returning to the same event.
  const request = useMemo(() => ({ mode, target, attempt }), [mode, target, attempt]);
  useEffect(() => startTemporalRequest(request, load, setSettled), [request, load]);

  return {
    ...getTemporalRequestState(request, settled),
    retry: () => setAttempt((previous) => previous + 1),
  };
}

export function temporalCatalogCursor(cursor, mode) {
  return cursor.mode === mode ? cursor : { mode, page: 1, firstEventId: "" };
}

export function useTemporalCatalog(mode) {
  const [cursor, setCursor] = useState(() => ({ mode, page: 1, firstEventId: "" }));
  const current = temporalCatalogCursor(cursor, mode);
  if (current !== cursor) setCursor(current);

  const { page } = current;
  const catalog = useTemporalRequest(mode, page, loadTemporalCatalog);
  const events = catalog.events ?? emptyEvents;
  const firstEventId = page === 1 ? events[0]?.event_id || current.firstEventId : current.firstEventId;

  return {
    ...catalog,
    events,
    page,
    firstEventId,
    nextPage: () => {
      if (page < catalog.totalPages) setCursor({ mode, firstEventId, page: page + 1 });
    },
    previousPage: () => {
      if (page > 1) setCursor({ mode, firstEventId, page: page - 1 });
    },
  };
}

export function useTemporalHistory(mode, eventId) {
  return useTemporalRequest(mode, eventId, loadTemporalHistory);
}
