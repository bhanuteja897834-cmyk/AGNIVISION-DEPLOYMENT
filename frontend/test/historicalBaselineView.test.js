import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { transformWithOxc } from "vite";
import {
  archiveDayMeasurement, archivePeriod, archiveTrend, baselineReadState, filterArchiveDays,
  measure, searchArchiveGrid, signedMeasure, startBaselineRead,
} from "../src/components/historicalBaselineView.js";

const period = { start: "2026-06-01", end: "2026-06-04", requested_days: 4 };
const days = [
  { date: "2026-06-01", status: "valid_with_observations", observation_count: 2, frp: { mean: 0 }, brightness_ti4: { mean: 310, median: 305, max: 330 } },
  { date: "2026-06-02", status: "zero_observations", observation_count: 0, frp: null, brightness_ti4: null },
  { date: "2026-06-03", status: "unavailable", observation_count: null, frp: null, brightness_ti4: null },
  { date: "2026-06-04", status: "valid_with_observations", observation_count: 1, frp: null, brightness_ti4: null },
];
const cells = [
  { cell_id: "grid_23.5_86.3", center_lat: 23.55, center_lon: 86.35, lat_min: 23.5, lat_max: 23.6,
    lon_min: 86.3, lon_max: 86.4, observation_count: 2, mean_frp: null, mean_bright_ti4: 315 },
  { cell_id: "grid_23.6_86.3", center_lat: 23.65, center_lon: 86.35, lat_min: 23.6, lat_max: 23.7,
    lon_min: 86.3, lon_max: 86.4, observation_count: 1, mean_frp: 0, mean_bright_ti4: null },
];
const eventId = "EVT-000104";

test("daily chart keeps reported zero, empty days, unrecorded measurements, and failed retrieval separate", () => {
  assert.deepEqual(days.map((day) => archiveDayMeasurement(day, "frp", "mean")), [
    { value: 0, state: "zero" }, { value: null, state: "empty" },
    { value: null, state: "unavailable" }, { value: null, state: "unrecorded" },
  ]);
  assert.deepEqual(archiveDayMeasurement(days[1], "observation_count", "mean"), { value: 0, state: "empty" });
  assert.deepEqual(archiveDayMeasurement(days[0], "brightness_ti4", "median"), { value: 305, state: "measured" });
  assert.deepEqual(archiveDayMeasurement(days[0], "brightness_ti4", "max"), { value: 330, state: "measured" });
  assert.equal(archiveTrend(days, "frp", "mean").upper, 1);
});

test("inclusive date filters compute window coverage without counting unavailable days as zero", () => {
  assert.deepEqual(filterArchiveDays(days, "2026-06-02", "2026-06-03"), days.slice(1, 3));
  assert.equal(filterArchiveDays(days, "2026-02-30", "2026-06-03"), null);
  assert.equal(filterArchiveDays(days, "2026-06-04", "2026-06-03"), null);
  const window = archiveTrend(days.slice(1, 3), "observation_count", "mean");
  assert.equal(window.confirmed, 1);
  assert.equal(window.count, 0);
  assert.equal(window.peak, null);
  const failed = archiveTrend(days.slice(2, 3), "observation_count", "mean");
  assert.equal(failed.count, null);
  assert.equal(failed.upper, null);
  assert.equal(archiveTrend(days, "observation_count", "mean").peak, days[0]);
  assert.equal(archivePeriod({}), "Reference dates unavailable");
});

test("grid search uses actual cell bounds and preserves zero as a sortable value", () => {
  assert.deepEqual(searchArchiveGrid(cells, "GRID_23.5", "observation_count"), [cells[0]]);
  assert.deepEqual(searchArchiveGrid(cells, "23.6, 86.35", "observation_count"), [cells[1]]);
  assert.deepEqual(searchArchiveGrid(cells, "23.9, 86.35", "observation_count"), []);
  assert.deepEqual(searchArchiveGrid(cells, "", "mean_frp"), [cells[1], cells[0]]);
  assert.equal(measure(0, "MW"), "0 MW");
  assert.equal(signedMeasure(null, "%"), "Unavailable");
  assert.equal(signedMeasure(0), "0");
});

test("a routed event change masks an old comparison, aborts it, and rejects a different response ID", async () => {
  const a = { url: "/events/EVT-1/anomaly", eventId: "EVT-1", kind: "anomaly" };
  const b = { url: "/events/EVT-2/anomaly", eventId: "EVT-2", kind: "anomaly" };
  let finish;
  let signal;
  const delivered = [];
  const abort = startBaselineRead(a, (value) => delivered.push(value), (_url, _kind, options) => {
    signal = options.signal;
    return new Promise((resolve) => { finish = resolve; });
  });
  abort();
  assert.equal(signal.aborted, true);
  finish({ status: "AVAILABLE", event_id: "EVT-1" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(delivered, []);
  assert.deepEqual(baselineReadState(b, { request: a, result: { status: "ready" } }), { status: "loading" });
  const mismatched = await new Promise((publish) => startBaselineRead(b, publish, async () => ({ status: "AVAILABLE", event_id: "EVT-1" })));
  assert.equal(mismatched.result.status, "error");
  const unavailable = { status: "UNAVAILABLE", event_id: "EVT-2", current_metrics: { observation_count: 4 }, reason: "Outside region" };
  const matched = await new Promise((publish) => startBaselineRead(b, publish, async () => unavailable));
  assert.deepEqual(matched.result, { status: "unavailable", data: unavailable, reason: "Outside region" });
});

const inline = (code) => "data:text/javascript;base64," + Buffer.from(code).toString("base64");
const root = new URL("../src/components/", import.meta.url);
async function compile(name, replacements = {}) {
  const file = new URL(name + ".jsx", root);
  const source = readFileSync(file, "utf8").replace(/\b(import|from) "([^"]+)"/g, (_, keyword, id) => {
    const imported = replacements[id] ?? (id.startsWith(".") ? new URL(id, file).href : import.meta.resolve(id));
    return keyword + " " + JSON.stringify(imported);
  });
  const { code } = await transformWithOxc(source, name + ".jsx", { jsx: { runtime: "classic" } });
  return inline(code);
}

async function makeFixture() {
  const state = inline([
    "export let fixture;",
    "export function setup(value) { fixture=value; calls.length=0; }",
    "export const calls = [];",
    "export function useBaselineRead(url,kind) {",
    "  calls.push([kind,url]); return url ? {...(fixture[kind] ?? {status:'loading'}),retry:()=>{}} : {status:'idle'};",
    "}",
    "export function useTemporalCatalog() { return fixture.catalog ?? {status:'ready',page:1,totalPages:1,events:[]}; }",
  ].join("\n"));
  const react = inline([
    "import React from " + JSON.stringify(import.meta.resolve("react")) + ";",
    "export const { useMemo, useState } = React; export const buttons = new Map();",
    "export default { ...React, createElement(type, props, ...children) {",
    "  if (type === 'button' && Array.isArray(children)) buttons.set(children.join(''), props);",
    "  return React.createElement(type, props, ...children);",
    "} };",
  ].join("\n"));
  const files = await Promise.all(["HistoricalBaselineTrend", "HistoricalBaselineGrid", "DashboardIcon"].map((name) => compile(name)));
  const view = await compile("HistoryView", {
    react, "./HistoryView.css": inline(""), "./DashboardIcon.jsx": files[2],
    "./HistoricalBaselineTrend.jsx": files[0], "./HistoricalBaselineGrid.jsx": files[1],
    "../hooks/useTemporalExplorerData.js": state,
    "./historicalBaselineView.js": inline(
      "export * from " + JSON.stringify(new URL("historicalBaselineView.js", root).href) +
      ";export {useBaselineRead} from " + JSON.stringify(state) + ";"),
  });
  return { View: (await import(view)).default, ...(await import(state)), buttons: (await import(react)).buttons };
}

const overview = {
  dataset: "VIIRS_NOAA20_SP", dataset_type: "NASA FIRMS Standard Processing",
  monitoring_region: { name: "Eastern India reference", west: 82, east: 90, south: 20, north: 27 },
  period, statistics: { observation_count: 3, brightness_ti4: { mean: 310 }, frp: { mean: 0 } },
  quality: { valid_days: 3, days_with_observations: 2, zero_observation_days: 1, unavailable_days: 1 },
};
const usable = (data) => ({ status: "ready", data });

test("an unavailable summary gates archive detail and comparison requests but retains the linked event", async () => {
  const { View, setup, calls, buttons } = await makeFixture();
  setup({ summary: { status: "unavailable", reason: "Archive has not been retrieved." } });
  const handoffs = [];
  const html = renderToStaticMarkup(React.createElement(View, {
    dataMode: "eastern_india", initialEventId: " evt-000104 ", onOpenEvaluation: (...args) => handoffs.push(args),
  }));
  assert.deepEqual(calls, [
    ["summary", "/historical-baseline/summary?mode=eastern_india"], ["daily", null], ["grid", null], ["anomaly", null],
  ]);
  assert.match(html, /Archive has not been retrieved/);
  assert.doesNotMatch(html, /Archived detections|Daily archive observations/);
  buttons.get("Open Event Evaluation").onClick();
  assert.deepEqual(handoffs, [[eventId]]);
});

test("a confirmed empty archive keeps its summary and trend when the grid request fails", async () => {
  const { View, setup } = await makeFixture();
  setup({
    summary: usable({ ...overview, statistics: { observation_count: 0, brightness_ti4: null, frp: null } }),
    daily: usable({ days: days.slice(1, 3) }),
    grid: { status: "error", reason: "Grid service returned HTTP 503." },
  });
  const html = renderToStaticMarkup(React.createElement(View));
  assert.match(html, /No detections in confirmed data/);
  assert.match(html, /Archived detections<\/dt><dd>0<\/dd>/);
  assert.match(html, /Day unavailable\. Detections Unavailable/);
  assert.match(html, /Confirmed empty\. Detections 0/);
  assert.match(html, /Grid service returned HTTP 503/);
  assert.doesNotMatch(html, /No grid cells contain detections/);
});

test("regional fallback comparison uses returned statistics and links the same event to Temporal Explorer", async () => {
  const { View, setup, buttons, calls } = await makeFixture();
  setup({
    summary: usable(overview),
    daily: usable({ days }),
    grid: usable({ cells, total_populated_cells: cells.length, grid_resolution_deg: 0.1 }),
    anomaly: usable({
      status: "AVAILABLE", event_id: eventId, is_fallback: true, baseline_scope: "regional_fallback",
      interpretation: "INSUFFICIENT_BASELINE", fallback_reason: "No reference detections in the event cell.",
      grid_cell: { cell_id: "grid_99" }, historical_reference_period: period,
      current_metrics: { mean_brightness: 310, mean_frp: 0, observation_count: 1, observation_days: 1 },
      baseline_metrics: { mean_brightness: 305, mean_frp: 0, observation_count: 3 },
      comparisons: { brightness_difference: 5, brightness_percent_difference: null, frp_difference: 0 },
      standardized_deviation: { brightness_z_score: null, frp_z_score: 0 },
    }),
  });
  const handoffs = [];
  const html = renderToStaticMarkup(React.createElement(View, { initialEventId: eventId, onOpenTemporal: (id) => handoffs.push(id) }));
  assert.match(html, /Regional fallback reference/);
  assert.match(html, /No reference detections in the event cell/);
  assert.match(html, /\+5 K<\/td><td>Unavailable<\/td>\s*<td>Unavailable/);
  assert.match(html, /<td>0 MW<\/td><td>0 MW<\/td>/);
  assert.doesNotMatch(html, /Inspect cell<\/a>/);
  assert.equal(calls.find(([kind]) => kind === "anomaly")[1], "/events/" + eventId + "/anomaly?mode=india");
  buttons.get("Open Temporal Explorer").onClick();
  assert.deepEqual(handoffs, [eventId]);
});

test("unavailable event comparison renders current measurements without fabricating historical statistics", async () => {
  const { View, setup } = await makeFixture();
  setup({
    summary: usable(overview),
    anomaly: { status: "unavailable", reason: "Event is outside the region.",
      data: { current_metrics: { observation_count: 1, mean_frp: 0 } } },
  });
  const html = renderToStaticMarkup(React.createElement(View, { initialEventId: eventId }));
  assert.match(html, /Event is outside the region/);
  assert.match(html, /Event mean FRP<\/dt><dd>0 MW/);
  assert.match(html, /Event observation days<\/dt><dd>Unavailable/);
  assert.doesNotMatch(html, /z-score<\/th>|Local grid reference|grid_23/);
});

test("daily observations use one keyboard tab stop and provide bounded arrow, Home and End navigation", async () => {
  const react = inline([
    "import React from " + JSON.stringify(import.meta.resolve("react")) + ";",
    "export const {useMemo,useState}=React; export const keys=[];",
    "export default {...React,createElement(type,props,...children){",
    "  if(props?.className==='baseline-day') keys.push(props);",
    "  return React.createElement(type,props,...children);",
    "}};",
  ].join("\n"));
  const { keys } = await import(react);
  const Trend = (await import(await compile("HistoricalBaselineTrend", { react }))).default;
  renderToStaticMarkup(React.createElement(Trend, { days, period }));
  assert.deepEqual(keys.map(({ tabIndex }) => tabIndex), [0, -1, -1, -1]);
  const focused = [];
  const target = { parentElement: { children: days.map((day) => ({ focus: () => focused.push(day.date) })) } };
  let prevented = 0;
  const key = (pressed) => ({ key: pressed, currentTarget: target, preventDefault: () => { prevented++; } });
  keys[0].onKeyDown(key("ArrowRight"));
  keys[1].onKeyDown(key("End"));
  keys[3].onKeyDown(key("Home"));
  keys[0].onKeyDown(key("Tab"));
  assert.deepEqual(focused, [days[1].date, days[3].date, days[0].date]);
  assert.equal(prevented, 3);
});
