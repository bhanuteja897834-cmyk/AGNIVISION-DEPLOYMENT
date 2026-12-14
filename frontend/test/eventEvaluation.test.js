import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { transformWithOxc } from "vite";
import {
  evaluationAssetCount, evaluationCentroid, evaluationComparison, evaluationMeasure,
  evaluationResourceState, evaluationSeries, evaluationUrls, loadEvaluationResource,
  probabilityPercent, startEvaluationResource,
} from "../src/components/eventEvaluationData.js";

const eventId = "EVT-000104";
const observation = {
  observation_id: "OBS-104", acquisition_datetime: "2026-06-01T12:30+05:30",
  bright_ti4: 320, frp: 0,
};

test("Evaluation uses the existing mode, event, baseline and selected-model request contracts", () => {
  const urls = evaluationUrls("", "EVT-12/2", "demo", "v3");
  assert.equal(urls.baseline, "/historical-baseline/summary?mode=demo");
  assert.equal(urls.anomaly, "/events/EVT-12%2F2/anomaly?mode=demo");
  for (const kind of ["evidence", "classification", "assessment"]) {
    assert.equal(urls[kind], "/events/EVT-12%2F2/" + kind + "?mode=demo");
  }
  assert.equal(urls.prediction, "/ml/predict?event_id=EVT-12%2F2&mode=demo&model_version=v3");
  assert.equal(evaluationUrls("", "", "india", "v2").evidence, null);
});

test("requests distinguish a valid result, unavailable prediction and invalid or mismatched payloads", async (t) => {
  const controller = new AbortController();
  const request = { url: "/events/EVT-000104/evidence?mode=india", kind: "evidence", eventId };
  const evidence = {
    status: "success", event_id: eventId, summary: { overall_status: "EVIDENCE_LIMITED" },
    contradictions: ["Facility data has not been obtained."],
    data_quality: { available_evidence: [], missing_evidence: ["Facilities"], limitations: [] },
  };
  let body = evidence;
  let code = 200;
  t.mock.method(globalThis, "fetch", async (url, { signal }) => {
    assert.equal(url, request.url);
    assert.equal(signal, controller.signal);
    return Response.json(body, { status: code });
  });
  assert.deepEqual(await loadEvaluationResource(request, controller.signal), evidence);
  body = { ...evidence, event_id: "EVT-000999" };
  await assert.rejects(loadEvaluationResource(request, controller.signal), /invalid response/);
  body = { ...evidence, contradictions: "not a list" };
  await assert.rejects(loadEvaluationResource(request, controller.signal), /invalid response/);
  body = { event_id: eventId, status: "unavailable", reason: "V3 model unavailable." };
  await assert.rejects(loadEvaluationResource({ ...request, kind: "prediction" }, controller.signal), /V3 model unavailable/);
  code = 503;
  await assert.rejects(loadEvaluationResource(request, controller.signal), /HTTP 503/);
});

test("switching or retrying a resource masks previous data and aborts an obsolete result", async () => {
  const a = { url: "/events/A/evidence", kind: "evidence", eventId: "A", attempt: 0 };
  const b = { ...a, url: "/events/B/evidence", eventId: "B" };
  const delivered = [];
  let signal;
  let finish;
  const abort = startEvaluationResource(a, (result) => delivered.push(result), (_, requestSignal) => {
    signal = requestSignal;
    return new Promise((resolve) => { finish = resolve; });
  });
  abort();
  assert.equal(signal.aborted, true);
  finish({ event_id: "A" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(delivered, []);
  const settled = { request: a, data: { event_id: "A" }, loading: false, error: null };
  assert.equal(evaluationResourceState(a, settled).data.event_id, "A");
  for (const pending of [b, { ...a, attempt: 1 }]) {
    assert.deepEqual(evaluationResourceState(pending, settled), { data: null, loading: true, error: null });
  }
});

test("switching models clears the previous prediction and preserves the exact model diagnostic", async (t) => {
  const modelRequest = (version) => ({
    url: evaluationUrls("", eventId, "eastern_india", version).prediction,
    kind: "prediction", eventId, modelVersion: version, attempt: 0,
  });
  const v2 = modelRequest("v2");
  const v3 = modelRequest("v3");
  const prediction = {
    status: "ready", event_id: eventId, predicted_class: "FOREST_FIRE", confidence: 1,
    probabilities: { FOREST_FIRE: 1 }, model_type: "RandomForestClassifier",
    model_version: "v2_28feature_candidate_b",
  };
  const reason = "The flat V3 model artifact is missing from this backend.";
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.ok(url === v2.url || url === v3.url);
    return Response.json(url === v2.url ? prediction : { status: "unavailable", event_id: eventId, reason });
  });
  const signal = new AbortController().signal;
  const data = await loadEvaluationResource(v2, signal);
  assert.deepEqual(evaluationResourceState(v3, { request: v2, data }), { data: null, loading: true, error: null });
  await assert.rejects(loadEvaluationResource(v3, signal), { message: reason });
});

test("missing measurements leave chart gaps while reported zeros and valid centroids survive", () => {
  const observations = [observation, { frp: " ", bright_ti4: null }, { frp: 4, brightness: "340" }];
  for (const [field, values] of [["frp", [0, 4]], ["brightness", [320, 340]]]) {
    const segments = evaluationSeries(observations, field);
    assert.deepEqual(segments.map((segment) => segment.map(({ value }) => value)), values.map((value) => [value]));
    assert.deepEqual(segments.flat().map(({ index }) => index), [0, 2]);
  }
  assert.equal(evaluationMeasure(0, "MW"), "0 MW");
  assert.equal(evaluationMeasure("", "MW"), "Unavailable");
  assert.equal(evaluationCentroid({}), null);
  assert.deepEqual(evaluationCentroid({ centroid: { latitude: 23.5, longitude: 85.5 } }), { lat: 23.5, lon: 85.5 });
});

test("historical comparison and ML probability never substitute values for missing measurements", () => {
  assert.equal(evaluationComparison(null, 295, 7, "K"), null);
  assert.equal(evaluationComparison(11, undefined, 3, "MW"), null);
  assert.deepEqual(evaluationComparison(0, 0, null, "MW"), { event: 0, reference: 0, band: null });
  assert.equal(evaluationComparison(325, 325, 0, "K").band.width, 0);
  assert.equal(probabilityPercent(0, 2), "0.00");
  assert.equal(probabilityPercent(undefined), null);
  assert.equal(probabilityPercent(1.01), null);
});

test("the offline asset fallback does not report zero for categories outside the industrial index", () => {
  const counts = { industrial: 0, hospitals: 0, power: 0 };
  assert.equal(evaluationAssetCount({ counts }, "hospitals"), 0);
  assert.equal(evaluationAssetCount({ counts, fallback: true }, "industrial"), 0);
  assert.equal(evaluationAssetCount({ counts, fallback: true }, "hospitals"), null);
  assert.equal(evaluationAssetCount({ counts, fallback: true }, "power"), null);
  assert.equal(evaluationAssetCount(null, "industrial"), null);
});

const moduleUrl = (source) => "data:text/javascript;base64," + Buffer.from(source).toString("base64");
const emptyView = moduleUrl("export default () => null;");
const noEffect = "({data:null, loading:false, error:null, retry: () => {}})";
const reactUrl = JSON.stringify(import.meta.resolve("react"));

async function evaluationFixture() {
  const root = new URL("../src/components/EventEvaluation.jsx", import.meta.url);
  const testImports = new Map();
  const fixtureUrl = moduleUrl([
    "export let fixture;",
    "export const setup = (value) => { fixture = value; };",
    "export const useTemporalHistory = (_mode, id) => fixture.history ?? ({status:'ready',data:{...fixture.event,event_id:id},retry:()=>{}});",
    "export const usePaginatedEvents = () => ({events:[],page:1,totalPages:1,totalEvents:0});",
    "export const useAuth=()=>({state:{access:null}, block: () => fixture.readOnly ? 'Analyst permission required.' : null});",
  ].join("\n"));
  testImports.set("react-leaflet", moduleUrl([
    "import React from " + reactUrl + ";",
    "export const MapContainer=({children})=>React.createElement('div',{'data-fixture-map':true},children);",
    "export const CircleMarker=({children})=>children;",
    "export const Popup=({children})=>children;",
    "export const TileLayer=()=>null, Rectangle=()=>null, useMap=()=>null;",
  ].join("\n")));
  testImports.set("./EventEvaluation.css", moduleUrl(""));
  testImports.set("./DashboardIcon.jsx", emptyView);
  testImports.set("../hooks/usePaginatedEvents", fixtureUrl);
  testImports.set("../hooks/useTemporalExplorerData.js", fixtureUrl);
  testImports.set("../auth/AuthProvider.jsx", fixtureUrl);
  testImports.set("./eventEvaluationData.js", moduleUrl([
    "export * from " + JSON.stringify(new URL("./eventEvaluationData.js", root).href) + ";",
    "import { fixture } from " + JSON.stringify(fixtureUrl) + ";",
    "export const useEvaluationResource = (_url, kind) => ({..." + noEffect + ",...fixture.resources?.[kind]});",
  ].join("\n")));
  const source = readFileSync(root, "utf8").replace(/\b(from|import) "([^"]+)"/g, (_, keyword, specifier) => {
    const resolved = testImports.get(specifier) ?? (specifier.startsWith(".") ? new URL(specifier, root).href : import.meta.resolve(specifier));
    return keyword + " " + JSON.stringify(resolved);
  });
  const { code } = await transformWithOxc(source, "EventEvaluation.jsx", { jsx: { runtime: "classic" } });
  return { View: (await import(moduleUrl(code))).default, setup: (await import(fixtureUrl)).setup };
}

test("the evaluation workspace keeps history, evidence, assessment and review distinct and labels partial results", async () => {
  const { View, setup } = await evaluationFixture();
  setup({
    readOnly: true,
    event: {
      observations: [observation],
      frp_summary: { avg: 0, max: 0 }, brightness_summary: { avg: 320 },
      observation_count: 1,
    },
    resources: {
      baseline: { error: "No historical reference is available for this dataset." },
      evidence: { data: { summary: { overall_status: "EVIDENCE_LIMITED" }, contradictions: [], facility_context: { status: "UNAVAILABLE", industrial_count: 0, facilities_count: 0 } } },
      prediction: { data: { status: "ready", predicted_class: "FOREST_FIRE", confidence: 0, probabilities: { FOREST_FIRE: 0 }, model_version: "v2_28feature_candidate_b", model_type: "RandomForestClassifier" } },
      assessment: { error: "Assessment service returned HTTP 503." },
    },
  });
  const output = renderToStaticMarkup(React.createElement(View, { initialEventId: eventId, onOpenTemporal: () => {} }));
  for (const anchor of ["eval-overview", "eval-location", "eval-evidence", "eval-assessments", "eval-review"]) {
    assert.match(output, new RegExp('href="#' + anchor + '"'));
    assert.match(output, new RegExp('id="' + anchor + '"'));
  }
  assert.match(output, /Open in Temporal Explorer/);
  assert.match(output, /2026 · 07:00 UTC/);
  assert.match(output, /Peak FRP<\/dt><dd>0 MW/);
  assert.match(output, /No confirmed event or observation coordinates/);
  assert.doesNotMatch(output, /data-fixture-map|23\.50000|85\.50000/);
  assert.match(output, /No historical reference is available/);
  assert.doesNotMatch(output, /anomaly-bar-track/);
  assert.match(output, /Facility counts unavailable/);
  assert.match(output, /0\.00%/);
  assert.match(output, /Assessment service returned HTTP 503/);
  assert.match(output, /Analyst permission required/);
  assert.doesNotMatch(output, /Review &amp; Confirm Verification/);
});

test("directly opening an event masks analytics while history is loading or the event is absent", async () => {
  const { View, setup } = await evaluationFixture();
  for (const [status, message] of [["loading", /Loading observation history for EVT-000104/], ["not-found", /Event not found/]]) {
    setup({ history: { status } });
    const html = renderToStaticMarkup(React.createElement(View, { initialEventId: " evt-000104 " }));
    assert.match(html, message);
    assert.doesNotMatch(html, /id="eval-event-id"|id="eval-review"/);
  }
});

test("a populated evaluation preserves valid map coordinates, historical comparisons, rules and analyst review", async () => {
  const { View, setup } = await evaluationFixture();
  setup({
    event: {
      event_type: "Single Observation Event", persistence_days: 1,
      spatial_summary: { centroid: { latitude: 23.5, longitude: 85.5 } },
      observations: [{ ...observation, latitude: 23.5, longitude: 85.5 }],
    },
    resources: {
      baseline: { data: { period: { start: "2026-05-01", end: "2026-05-31" } } },
      anomaly: { data: {
        interpretation: "WITHIN_BASELINE", grid_cell: { cell_id: "cell-1", observation_count: 7 },
        current_metrics: { observation_count: 1, mean_brightness: 320, mean_frp: 0 },
        baseline_metrics: { observation_count: 7, mean_brightness: 317, mean_frp: 0 },
        standardized_deviation: { historical_brightness_std: 2, historical_frp_std: null },
        comparisons: { brightness_difference: 3, frp_difference: 0 },
      } },
      classification: { data: {
        classification: "THERMAL_EVENT_UNCERTAIN", method: "RULE_BASED",
        supporting_evidence: ["A single satellite detection."],
        rules_triggered: [{ rule_id: "R1", rule_name: "Limited observation", description: "Additional passes needed." }],
        alternative_explanations: [{ label: "Industrial heat", status: "PLAUSIBLE_ALTERNATIVE" }],
      } },
      assets: { data: { counts: { industrial: 0, power: 0 }, assets: [], fallback: true } },
    },
  });
  const output = renderToStaticMarkup(React.createElement(View, { initialEventId: eventId }));
  assert.match(output, /data-fixture-map/);
  assert.match(output, /23\.50000.*85\.50000/);
  assert.match(output, /May 1, 2026 – May 31, 2026/);
  assert.match(output, /anomaly-comparison-table/);
  assert.equal((output.match(/class="gauge-band-std"/g) ?? []).length, 1);
  assert.match(output, /Event 0 MW · Reference 0 MW/);
  assert.match(output, /Limited observation/);
  assert.match(output, /Offline OpenStreetMap industrial index/);
  assert.match(output, /for="eval-analyst-notes"/);
  assert.match(output, /Review &amp; Confirm Verification/);
});

test("prediction refuses a served-version mismatch or hierarchical V3", async (t) => {
  const request = { url: "/ml/predict?model_version=v3", kind: "prediction", eventId, modelVersion: "v3" };
  const flat = { event_id: eventId, status: "ready", predicted_class: "FOREST_FIRE",
    model_version: "v3_28feature_6class", model_type: "RandomForestClassifier" };
  let result = flat;
  t.mock.method(globalThis, "fetch", async () => Response.json(result));
  assert.deepEqual(await loadEvaluationResource(request), flat);
  for (const wrong of [
    { ...flat, model_version: "v2_28feature_candidate_b" },
    { ...flat, model_type: "HierarchicalRandomForestClassifier" },
    { ...flat, fallback_used: true },
  ]) {
    result = wrong;
    await assert.rejects(loadEvaluationResource(request), /did not serve the selected model/);
  }
});

test("model status reflects exact inference separately from configuration and rules", async () => {
  const { View, setup } = await evaluationFixture();
  const classification = { data: { classification: "THERMAL_EVENT_UNCERTAIN", method: "RULE_BASED" } };
  const ready = { status: "ready", predicted_class: "FOREST_FIRE", confidence: 0.8,
    model_version: "v2_28feature_candidate_b", model_type: "RandomForestClassifier" };

  for (const [prediction, status] of [
    [{ data: ready }, /Model artifact available\. Inference returned a prediction/],
    [{ error: "The selected model could not produce a prediction." },
      /Requested model unavailable for this event\. Model artifact availability unconfirmed/],
    [{ loading: true }, /Checking inference\. Model artifact availability unconfirmed/],
  ]) {
    setup({
      event: { observations: [observation], ml_prediction_v2: ready },
      resources: { classification, prediction },
    });
    const html = renderToStaticMarkup(React.createElement(View, { initialEventId: eventId }));
    assert.match(html, /Configured model: V2/);
    assert.match(html, status);
    assert.doesNotMatch(html, /Random Forest ML active/);
    if (prediction.error) {
      assert.match(html, /The selected model could not produce a prediction/);
      assert.match(html, /Retry model/);
      assert.doesNotMatch(html, /data-class="FOREST_FIRE"/);
    }
  }
});

test("evaluation does not label assessment or history fallback as the selected prediction", async () => {
  const { View, setup } = await evaluationFixture();
  const v1 = { status: "ready", predicted_class: "INDUSTRIAL_HEAT", model_type: "RandomForestClassifier",
    model_version: "v1_25feature_production", fallback_used: true };
  setup({
    event: { observations: [observation], ml_prediction_v2: v1 },
    resources: {
      prediction: { data: v1 },
      assessment: { data: { assessment: "UNCERTAIN", ml_class: "INDUSTRIAL_HEAT", ml_confidence: 0.8 } },
    },
  });
  const html = renderToStaticMarkup(React.createElement(View, { initialEventId: eventId }));
  assert.match(html, /ML classification unavailable/);
  assert.doesNotMatch(html, /data-class="INDUSTRIAL_HEAT"/);
});
