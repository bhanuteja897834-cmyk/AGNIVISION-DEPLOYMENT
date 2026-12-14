import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchFIRMSClusters, fetchFIRMSHotspots } from "../src/api/firmsApi.js";
import { describeMapData, mapMarkStyle, parseMapCoordinates } from "../src/utils/geoMapView.js";

const date = "2026-12-03";
const hotspot = { id: 1, acq_date: date, latitude: 19.076, longitude: 72.8777, frp: 12 };
const cluster = { cluster_id: "cluster-1", observation_count: 13, frp_intensity: "HIGH" };
const incident = { event_id: "EVT-TEST", acq_date: date, risk_level: "High" };
const layer = (records = [], state = {}) => ({ records, total: records.length, ...state });

test("populated Geo Map layers retain independent records and counts", () => {
  const hotspots = [hotspot];
  const clusters = [cluster];
  const incidents = [incident];
  const view = describeMapData(date, layer(hotspots, { total: 5001 }), layer(clusters), layer(incidents));

  assert.strictEqual(view.hotspots, hotspots);
  assert.strictEqual(view.clusters, clusters);
  assert.strictEqual(view.incidents, incidents);
  assert.deepEqual(view.counts, { hotspots: "5,001", clusters: "1", incidents: "1" });
  assert.equal(view.message, null);
  assert.equal(new Set([
    mapMarkStyle("hotspot", hotspot, 5).color,
    mapMarkStyle("cluster", cluster, 5).color,
    mapMarkStyle("incident", incident, 5).color,
  ]).size, 3);
});

test("playback pending data keeps the previous day's hotspot out of rendering and inspection matching", () => {
  const previousDay = { ...hotspot, acq_date: "2026-12-02" };
  const previousIncident = { ...incident, acq_date: previousDay.acq_date };
  const view = describeMapData(date, layer([previousDay], { loading: true }),
    layer([cluster], { loading: true }), layer([previousIncident], { loading: true }));

  assert.deepEqual([view.hotspots, view.clusters, view.incidents], [[], [], []]);
  assert.deepEqual(view.counts, { hotspots: "Loading", clusters: "Loading", incidents: "Loading" });
  assert.equal(view.hotspotState, "loading");
  assert.equal(view.incidentState, "loading");
  assert.equal(view.message, "Loading observations for " + date);
  assert.equal(view.retryFirms, false);
});

test("a confirmed empty day is distinct from pending and failed incident requests", () => {
  const empty = layer();
  const view = describeMapData(date, empty, empty, empty);
  assert.deepEqual(view.counts, { hotspots: "0", clusters: "0", incidents: "0" });
  assert.equal(view.message, "No thermal records for " + date);

  const pending = describeMapData(date, empty, empty, layer([], { loading: true }));
  assert.equal(pending.message, "Loading detections for " + date);
  assert.equal(pending.counts.incidents, "Loading");
  const failed = describeMapData(date, empty, empty, layer([incident], { error: "Service unavailable" }));
  assert.equal(failed.message, "Detections unavailable");
  assert.equal(failed.counts.incidents, "Unavailable");
  assert.deepEqual(failed.incidents, []);
  assert.equal(failed.retryFirms, false);
});

test("a failed FIRMS request leaves the other Geo Map layers usable", () => {
  const failure = { error: "Fixture HTTP 503" };
  const noHotspots = describeMapData(date, layer([hotspot], failure), layer([cluster]), layer([incident]));
  assert.deepEqual(noHotspots.counts, { hotspots: "Unavailable", clusters: "1", incidents: "1" });
  assert.equal(noHotspots.message, "FIRMS hotspots unavailable");
  assert.deepEqual(noHotspots.clusters, [cluster]);
  assert.deepEqual(noHotspots.incidents, [incident]);
  assert.equal(noHotspots.retryFirms, true);

  const noClusters = describeMapData(date, layer([hotspot]), layer([], failure), layer([incident]));
  assert.equal(noClusters.message, "FIRMS clusters unavailable");
  assert.deepEqual(noClusters.hotspots, [hotspot]);
  const bothFailed = describeMapData(date, layer([], failure), layer([], failure), layer([]));
  assert.equal(bothFailed.message, "FIRMS data unavailable");
});

test("synthetic FIRMS responses keep empty, populated, malformed, and failed requests distinct", async (t) => {
  const query = { startDate: date, endDate: date };
  let payloads = { hotspots: { hotspots: [], total: 0 }, clusters: { clusters: [cluster] } };
  t.mock.method(globalThis, "fetch", async (url) => {
    const request = new URL(url, "http://fixture.invalid");
    assert.equal(request.searchParams.get("start_date"), date);
    assert.equal(request.searchParams.get("end_date"), date);
    if (request.pathname === "/api/v1/hotspots") return Response.json(payloads.hotspots);
    assert.equal(request.pathname, "/api/v1/hotspots/clusters");
    return payloads.clusters ? Response.json(payloads.clusters) : new Response(null, { status: 503 });
  });

  const [empty, populated] = await Promise.all([fetchFIRMSHotspots(query), fetchFIRMSClusters(query)]);
  assert.deepEqual(empty.hotspots, []);
  assert.equal(empty.total, 0);
  assert.deepEqual(populated.clusters, [cluster]);

  payloads = { hotspots: { observations: [hotspot], total_matching: 1 }, clusters: null };
  assert.deepEqual((await fetchFIRMSHotspots(query)).hotspots, [hotspot]);
  await assert.rejects(fetchFIRMSClusters(query), /HTTP 503/);
  payloads.hotspots = {};
  await assert.rejects(fetchFIRMSHotspots(query), /hotspot response is unavailable/);
});

test("coordinate search accepts signed coordinates and rejects malformed or out-of-range input", () => {
  assert.deepEqual(parseMapCoordinates(" -19.076, +72.8777 "), { lat: -19.076, lon: 72.8777 });
  for (const input of ["90.01, 180", "0, -181", "19.076 72.8777", "19.076,", ""]) {
    assert.equal(parseMapCoordinates(input), null, input);
  }
});
