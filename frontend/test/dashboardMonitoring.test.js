import assert from "node:assert/strict";
import { test } from "node:test";
import { describeMonitoring } from "../src/utils/dashboardMonitoring.js";

const done = (data) => ({ phase: "done", data });
const missing = { phase: "error" };
const loading = { phase: "loading" };
const successTime = "2026-12-10T10:00:00Z";
const nextTime = "2026-12-10T10:30:00Z";
const scheduler = { status: "success", enabled: true, interval_seconds: 1800,
  is_stale: false, is_syncing: false, last_sync_status: "success",
  last_successful_sync_completed_at: successTime, next_sync_at: nextTime };
const stored = done({ status: "success", stats: { max_date: "2026-12-09", max_date_count: 42 } });

test("the scheduler reports its actual cadence and distinct sync and archive dates", () => {
  const status = describeMonitoring(done(scheduler), stored);
  assert.equal(status.label, "Up to date");
  assert.equal(status.freshness, "Current");
  assert.equal(status.scheduler, "Every 30 min");
  assert.match(status.lastSuccess, /10:00/);
  assert.match(status.nextSync, /10:30/);
  assert.equal(status.date, "2026-12-09");
  assert.equal(status.count, 42);
});

test("disabled synchronization can still have stale stored observations", () => {
  const status = describeMonitoring(done({ ...scheduler, enabled: false, is_stale: true }), stored);
  assert.equal(status.label, "Auto-sync off");
  assert.equal(status.scheduler, "Disabled");
  assert.equal(status.freshness, "Stale");
  assert.equal(status.nextSync, "Not scheduled");
  assert.equal(status.count, 42);
});

test("the disabled scheduler's default stale flag does not confirm freshness", () => {
  const status = describeMonitoring(done({ ...scheduler, enabled: false, is_stale: false }), stored);
  assert.equal(status.label, "Auto-sync off");
  assert.equal(status.freshness, "Unconfirmed");
  assert.match(status.lastSuccess, /10:00/);
  assert.equal(status.nextSync, "Not scheduled");
});

test("stale, failed, partial, and running are distinct monitor states", () => {
  for (const [changes, label] of [
    [{ is_stale: true }, "Stale data"],
    [{ last_sync_status: "failed" }, "Last sync failed"],
    [{ last_sync_status: "partial_error" }, "Partial sync"],
    [{ is_syncing: true, last_sync_status: "failed" }, "Sync in progress"]
  ]) {
    assert.equal(describeMonitoring(done({ ...scheduler, ...changes }), stored).label, label);
  }
});

test("an enabled scheduler without a recorded success is never labeled current", () => {
  const status = describeMonitoring(done({ ...scheduler, last_successful_sync_completed_at: null }), stored);
  assert.equal(status.label, "Awaiting first sync");
  assert.equal(status.freshness, "Unconfirmed");
  assert.equal(status.lastSuccess, "No successful sync");
});

test("stats and sync metadata can independently be loading or unavailable", () => {
  const syncError = describeMonitoring(missing, stored);
  assert.equal(syncError.label, "Status unavailable");
  assert.equal(syncError.count, 42);
  const statsError = describeMonitoring(done(scheduler), missing);
  assert.equal(statsError.label, "Up to date");
  assert.equal(statsError.statsLabel, "Unavailable");
  assert.equal(statsError.date, null);
  assert.equal(statsError.count, null);
  assert.equal(describeMonitoring(loading, loading).label, "Checking status");
  assert.equal(describeMonitoring(loading, loading).statsLabel, "Checking archive");
});

test("zero reported observations and a missing archive date are distinct", () => {
  const zero = describeMonitoring(missing, done({ status: "success", stats: { max_date: "2026-12-09", max_date_count: 0 } }));
  assert.equal(zero.count, 0);
  const absent = describeMonitoring(missing, done({ status: "success", stats: { max_date: null } }));
  assert.equal(absent.statsLabel, "No stored observations");
  assert.equal(absent.date, null);
  assert.equal(absent.count, null);
});

test("archive metadata shows only sources and date bounds reported for the stored dataset", () => {
  const status = describeMonitoring(missing, done({ status: "success", stats: {
    min_date: "2026-09-16", max_date: "2026-09-30",
    sources: ["VIIRS_NOAA20_NRT", "VIIRS_NOAA21_NRT", "VIIRS_NOAA20_NRT", null],
  } }));
  assert.equal(status.coverageStart, "2026-09-16");
  assert.equal(status.date, "2026-09-30");
  assert.deepEqual(status.sources, ["VIIRS_NOAA20_NRT", "VIIRS_NOAA21_NRT"]);
  const unavailable = describeMonitoring(missing, missing);
  assert.equal(unavailable.coverageStart, null);
  assert.deepEqual(unavailable.sources, []);
});

test("malformed monitoring values do not masquerade as observations or a current sync", () => {
  const status = describeMonitoring(done({ ...scheduler, last_successful_sync_completed_at: "invalid", interval_seconds: -15 }),
    done({ status: "success", stats: { max_date: "yesterday", max_date_count: -10 } }));
  assert.equal(status.label, "Awaiting first sync");
  assert.equal(status.scheduler, "Enabled");
  assert.equal(status.date, null);
  assert.equal(status.count, null);
});
