import { formatDisplayUtc } from "./dateUtils.js";

const datePattern = /^\d{4}-\d{2}-\d{2}$/;

export function describeMonitoring(syncState, statsState) {
  const sync = syncState.data?.status === "success" ? syncState.data : null;
  const stats = statsState.data?.status === "success" ? statsState.data.stats : null;
  const lastSuccess = timestamp(sync?.last_successful_sync_completed_at);
  const interval = Number.isInteger(sync?.interval_seconds) && sync.interval_seconds > 0
    ? sync.interval_seconds : null;
  const date = typeof stats?.max_date === "string" && datePattern.test(stats.max_date)
    ? stats.max_date : null;
  const coverageStart = date && typeof stats?.min_date === "string" &&
    datePattern.test(stats.min_date) && stats.min_date <= date ? stats.min_date : null;
  const sources = Array.isArray(stats?.sources)
    ? [...new Set(stats.sources.filter((source) => typeof source === "string" && source.trim()))]
    : [];
  const count = Number.isInteger(stats?.max_date_count) && stats.max_date_count >= 0
    ? stats.max_date_count : null;

  let status = { label: syncState.phase === "loading" ? "Checking status" : "Status unavailable", tone: "muted" };
  if (sync?.is_syncing === true || sync?.last_sync_status === "running") {
    status = { label: "Sync in progress", tone: "blue" };
  } else if (sync?.last_sync_status === "failed" || sync?.last_sync_status === "partial_error") {
    status = { label: sync.last_sync_status === "failed" ? "Last sync failed" : "Partial sync", tone: "warning" };
  } else if (sync?.enabled === false) {
    status = { label: "Auto-sync off", tone: "muted" };
  } else if (sync?.is_stale === true) {
    status = { label: "Stale data", tone: "warning" };
  } else if (sync?.enabled === true && lastSuccess && sync.is_stale === false) {
    status = { label: "Up to date", tone: "success" };
  } else if (sync?.enabled === true && !lastSuccess) {
    status = { label: "Awaiting first sync", tone: "warning" };
  }

  const cadence = interval && (interval % 60 === 0 ? `${interval / 60} min` : `${interval} s`);
  const freshness = sync?.is_stale === true ? "Stale"
    : sync?.enabled === true && sync.is_stale === false && lastSuccess ? "Current" : "Unconfirmed";
  return {
    ...status,
    date,
    coverageStart,
    sources,
    count,
    statsLabel: statsState.phase === "loading" ? "Checking archive" : stats && stats.max_date === null
      ? "No stored observations" : "Unavailable",
    freshness,
    scheduler: sync?.enabled === false ? "Disabled" : sync?.enabled === true
      ? interval ? `Every ${cadence}` : "Enabled" : "Unavailable",
    lastSuccess: lastSuccess || (sync ? "No successful sync" : "Unavailable"),
    nextSync: sync?.enabled === false ? "Not scheduled" : timestamp(sync?.next_sync_at)
      || (sync?.enabled === true ? "Not reported" : "Unavailable")
  };
}

function timestamp(value) {
  return typeof value === "string" && value && Number.isFinite(Date.parse(value))
    ? formatDisplayUtc(value) : null;
}
