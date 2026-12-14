import assert from "node:assert/strict";
import { test } from "node:test";
import {
  normalizeObservation, observationFeedState, readObservationFeed, unverifiedEventCount,
} from "../src/hooks/useObservationFeed.js";
import { mapCoordinates } from "../src/utils/geoMapView.js";
import { observationAcquisitionLabels } from "../src/utils/temporalExplorer.js";

const window = { demo: false, start: "2025-07-01", end: "2025-07-11" };

test("the shared feed preserves measured zero, unavailable readings, and original provenance", () => {
  const recorded = { id: 1, latitude: 0, longitude: "0", frp: 0, bright_ti4: 0, brightness: 310, confidence: "nominal" };
  const incomplete = { id: 2, latitude: null, longitude: " ", frp: null, confidence: "low", source: "Archive fixture" };
  const { fires: [zero, missing], total } = readObservationFeed({ hotspots: [recorded, incomplete], total: 20 }, window);
  assert.equal(total, 20);
  assert.equal(zero.frp, 0);
  assert.equal(zero.brightness, 0);
  assert.equal(zero.risk_level, "Low");
  assert.deepEqual(mapCoordinates(zero.latitude, zero.longitude), { lat: 0, lon: 0 });
  assert.equal(missing.frp, null);
  assert.equal(missing.brightness, null);
  assert.equal(missing.risk_level, null);
  assert.equal(missing.geographic_validation.domain, null);
  assert.equal(missing.source, "Archive fixture");
  assert.equal(mapCoordinates(missing.latitude, missing.longitude), null);
  assert.equal(mapCoordinates(91, 10), null);
});

test("the feed distinguishes confirmed empty data from malformed and out-of-window results", () => {
  assert.deepEqual(readObservationFeed({ hotspots: [], total: 0 }, window), { fires: [], total: 0 });
  for (const body of [null, {}, { hotspots: [false] }, { hotspots: [], status: "unavailable" },
    { hotspots: [], end_date: "2025-07-09" }, { hotspots: [{ id: 0 }], total: 0 },
    { hotspots: [], total: "0" }]) {
    assert.throws(() => readObservationFeed(body, window), /invalid observation/);
  }
  const demo = readObservationFeed({ fires: [{ id: "A", bright_ti4: 332, frp: 8, confidence: "high" }] }, { demo: true });
  assert.equal(demo.total, 1);
  assert.equal(demo.fires[0].risk_level, null);
});

test("a changed query masks previous observations, totals, and failures immediately", () => {
  const request = { ...window };
  const result = { request, fires: [{ id: 1 }], total: 1, error: "old", loading: false, online: false };
  assert.equal(observationFeedState(request, result), result);
  assert.deepEqual(observationFeedState({ ...request }, result), {
    fires: [], total: null, error: null, loading: true, online: true,
  });
});

test("map and dashboard acquisition labels preserve UTC rollover and never manufacture a time", () => {
  assert.deepEqual(observationAcquisitionLabels(normalizeObservation({
    acquisition_datetime: "2025-07-10T00:15:00+05:30", acq_date: "2025-07-10",
  })), { date: "Jul 9, 2025", time: "18:45 UTC" });
  assert.deepEqual(observationAcquisitionLabels(normalizeObservation({ acq_date: "2025-07-10", acq_time: null })),
    { date: "Jul 10, 2025", time: "Unavailable" });
  assert.equal(observationAcquisitionLabels(normalizeObservation({ acq_date: "2025-07-10", acq_time: 0 })).time, "00:00 UTC");
});

test("dashboard verification count matches distinct loaded events against the public registry", () => {
  const fires = ["EVT-1", "evt-1", "EVT-2", "N/A", null].map((event_id) => ({ event_id }));
  assert.equal(unverifiedEventCount(fires, [{ event_id: "evt-2" }, { event_id: "EVT-900" }]), 1);
  assert.equal(unverifiedEventCount([], [{ event_id: "EVT-900" }]), 0);
});
