import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { transformWithOxc } from "vite";
import { normalizeObservationTimeline } from "../src/utils/temporalExplorer.js";
import { createObservationPlayback } from "../src/utils/observationPlayback.js";
import {
  prepareTemporalChart,
  sampleTemporalSeries,
  temporalLinePath,
  temporalSeriesStats,
  temporalTimeFraction,
} from "../src/utils/temporalChartSeries.js";
import {
  formatTemporalCoordinates,
  observationIndexForKey,
  readTemporalRiskScore,
  temporalCoordinates,
  temporalRiskColor,
} from "../src/utils/temporalExplorerView.js";

const moduleUrl = (source) => "data:text/javascript;base64," + Buffer.from(source).toString("base64");
const reactUrl = JSON.stringify(import.meta.resolve("react"));

// Compile the real views for static rendering with offline substitutes at the browser and API boundaries.
async function compileView(name, overrides = {}) {
  const path = new URL("../src/components/" + name + ".jsx", import.meta.url);
  const source = readFileSync(path, "utf8").replace(/\b(from|import) "([^"]+)"/g, (_, keyword, specifier) => {
    const resolved = overrides[specifier] ??
      (specifier.startsWith(".") ? new URL(specifier, path).href : import.meta.resolve(specifier));
    return keyword + " " + JSON.stringify(resolved);
  });
  const { code } = await transformWithOxc(source, name + ".jsx", { jsx: { runtime: "classic" } });
  return moduleUrl(code);
}

const leafletUrl = moduleUrl([
  "import React from " + reactUrl,
  "export const markers = [], tiles = [];",
  "export const MapContainer = ({ children }) => React.createElement('div', null, children);",
  "export const TileLayer = (props) => { tiles.push(props); return null; };",
  "export const CircleMarker = ({ children, ...props }) => {",
  "  markers.push(props);",
  "  return React.createElement('div', { 'data-marker': props.center.join(',') }, children);",
  "};",
  "export const Popup = ({ children }) => React.createElement('aside', null, children);",
  "export const useMap = () => null;",
].join("\n"));
const { markers, tiles } = await import(leafletUrl);
const mapUrl = await compileView("TemporalExplorerMap", { "react-leaflet": leafletUrl });
const chartsUrl = await compileView("TemporalExplorerCharts");
const { default: MapPanel, observeTemporalMapSize } = await import(mapUrl);
const { default: Charts } = await import(chartsUrl);

const observations = [
  {
    observation_id: "latest", acquisition_datetime: "2026-06-02T18:00+05:30",
    latitude: 0, longitude: 0, bright_ti4: 345, frp: 0, risk_score: 0, risk_level: "LOW",
  },
  {
    observation_id: "earlier", acquisition_datetime: "2026-06-01T09:15Z",
    latitude: 23.5, longitude: 85.5, bright_ti4: 310, frp: 21, risk_score: null,
  },
  {
    observation_id: "undated", latitude: null, longitude: "", risk_score: " ",
  },
];
const { rows, datedCount } = normalizeObservationTimeline(observations);
const render = (Component, props) => renderToStaticMarkup(React.createElement(Component, props));
const ignoreSelection = () => {};

test("risk distinguishes measured zero from missing and invalid values", () => {
  for (const value of [null, undefined, "", " ", false, NaN, Infinity, "not a score", -1, 101]) {
    assert.equal(readTemporalRiskScore(value), null);
  }
  assert.equal(readTemporalRiskScore("0"), 0);
  assert.equal(readTemporalRiskScore(64.5), 64.5);
  assert.equal(readTemporalRiskScore(100), 100);
  assert.notEqual(temporalRiskColor(undefined), temporalRiskColor("LOW"));
});

test("geographic rendering preserves real zero coordinates and rejects missing or invalid positions", () => {
  assert.deepEqual(temporalCoordinates({ latitude: "0", longitude: 0 }), [0, 0]);
  assert.equal(formatTemporalCoordinates({ latitude: 0, longitude: 0 }, 2), "0.00\u00b0, 0.00\u00b0");
  assert.equal(formatTemporalCoordinates({ latitude: null, longitude: "" }, 2), "Unavailable");
  assert.equal(temporalCoordinates({ latitude: 91, longitude: 85 }), null);
  assert.equal(temporalCoordinates({ latitude: 23, longitude: -181 }), null);
});

test("keyboard selection uses bounded indices in the same newest-first sequence", () => {
  assert.equal(observationIndexForKey("ArrowRight", 0, 3), 1);
  assert.equal(observationIndexForKey("ArrowLeft", 1, 3), 0);
  assert.equal(observationIndexForKey("ArrowUp", 0, 3), 0);
  assert.equal(observationIndexForKey("ArrowDown", 2, 3), 2);
  assert.equal(observationIndexForKey("Home", 2, 3), 0);
  assert.equal(observationIndexForKey("End", 0, 3), 2);
  assert.equal(observationIndexForKey("Tab", 0, 3), null);
  assert.equal(observationIndexForKey("End", 0, 0), null);
});

test("charts show filtered observations, retain whole-event units, and leave missing risk unscored", () => {
  const props = {
    rows, onSelectIndex: ignoreSelection,
    brightnessSummary: { avg: 340, max: 420 },
    frpSummary: { avg: 0, max: 42 },
  };
  const html = render(Charts, { ...props, selectedIndex: 0 });
  assert.match(html, /Filtered observations, ordered newest first/);
  assert.equal((html.match(/Whole event/g) ?? []).length, 2);
  assert.match(html, /Avg 340 K.*Peak 420 K/);
  assert.match(html, /Avg 0 MW.*Peak 42 MW/);
  assert.match(html, /Observation #1.*Jun 2, 2026.*12:30 UTC.*0 MW/);
  assert.match(html, /Risk 0 \(LOW\)/);
  assert.equal((html.match(/Risk score unavailable/g) ?? []).length, 1);
  assert.doesNotMatch(html, /<rect /);
  assert.match(html, /Excluded from time plots due to missing acquisition time: 1/);
  assert.doesNotMatch(html, /data-source-index="2"/);

  const earlier = render(Charts, { ...props, selectedIndex: 1 });
  assert.match(earlier, /Observation #2.*Jun 1, 2026.*09:15 UTC.*Unavailable/);
  assert.match(earlier, /temporal-missing-marker selected/);
});

const irregularRows = normalizeObservationTimeline([
  { observation_id: "oldest", acquisition_datetime: "2026-06-01T00:00Z", bright_ti4: 330 },
  { observation_id: "z", acquisition_datetime: "2026-06-01T15:30+05:30", bright_ti4: 320 },
  { observation_id: "newest", acquisition_datetime: "2026-06-01T11:00Z", bright_ti4: 340 },
  { observation_id: "a", acquisition_datetime: "2026-06-01T06:00-04:00", bright_ti4: 320 },
  { observation_id: "undated", bright_ti4: 900 },
]).rows;

test("UTC chart marks use a shared proportional scale with unchanged equal-time row identities", () => {
  const chart = prepareTemporalChart(irregularRows);
  const { dated, newest, oldest } = chart;
  assert.deepEqual(dated.map((p) => [p.index, p.sourceIndex]), [[0, 2], [1, 3], [2, 1], [3, 0]]);
  assert.deepEqual(dated.map((p) => temporalTimeFraction(p.timestamp, newest, oldest)), [0, 1 / 11, 1 / 11, 1]);
  assert.equal(temporalTimeFraction(newest, newest, newest), 0.5);
  const markup = render(Charts, { rows: irregularRows, selectedIndex: 1, onSelectIndex: ignoreSelection });
  const brightness = markup.match(/<svg[^>]+Brightness temperature[^>]*>(.*?)<\/svg>/)[1];
  const first = (source) => Number(brightness.match(new RegExp('data-source-index="' + source + '"><circle cx="([^"]+)"'))[1]);
  assert.equal(first(3), first(1));
  assert.ok(Math.abs((first(3) - first(2)) / (first(0) - first(2)) - 1 / 11) < 1e-9);
  assert.match(markup, /Observations at the selected UTC time<select><option value="1" selected="">Observation #2<\/option><option value="2">Observation #3/);
});

test("undated values remain inspectable without affecting the chart scale or summary of dated data", () => {
  const chart = prepareTemporalChart(irregularRows);
  assert.equal(chart.byIndex.has(4), false);
  assert.equal(temporalSeriesStats(chart.dated, "brightness").max, 340);
  const markup = render(Charts, { rows: irregularRows, selectedIndex: 4, onSelectIndex: ignoreSelection });
  assert.match(markup, /Observation #5.*Unavailable.*900 K.*Excluded from time plot/);
  assert.doesNotMatch(markup, /data-source-index="4"/);
  const undated = render(Charts, { rows: irregularRows.slice(4), selectedIndex: 0, onSelectIndex: ignoreSelection });
  assert.match(undated, /No dated observations to plot/);
  assert.doesNotMatch(undated, /<svg|NaN/);
});

test("sparse connectors leave missing brightness and FRP as gaps, while measured zero stays on the plot", () => {
  const fixture = Array.from({ length: 5 }, (_, index) => ({
    acq_date: "2026-06-01", acq_time: 1400 - index * 100,
    bright_ti4: index === 2 ? undefined : 330 - index,
    frp: index === 2 ? "" : index,
    risk_score: index === 2 ? null : index,
  }));
  const chart = prepareTemporalChart(normalizeObservationTimeline(fixture).rows);
  const x = ({ index }) => index;
  const y = (value) => value;
  assert.equal(temporalLinePath(chart.dated, "frp", x, y), "M 0.00 0.00 L 1.00 1.00 M 3.00 3.00 L 4.00 4.00");
  assert.equal(temporalLinePath(chart.dated, "brightness", x, y), "M 0.00 330.00 L 1.00 329.00 M 3.00 327.00 L 4.00 326.00");
  assert.equal(temporalLinePath([chart.dated[0], chart.dated[4]], "frp", x, y), "");
  const markup = render(Charts, { rows: normalizeObservationTimeline(fixture).rows, selectedIndex: 2, onSelectIndex: ignoreSelection });
  assert.equal((markup.match(/temporal-missing-marker selected/g) ?? []).length, 3);
  assert.match(markup, /Risk 0/);
  assert.match(markup, /Risk score unavailable/);
});

function denseRows(count) {
  const epoch = Date.UTC(2026, 5, 1);
  return Array.from({ length: count }, (_, index) => {
    const value = index === 2431 ? 700 : index === 2432 ? 10 : 300 + index % 33;
    return {
      sourceIndex: count - index - 1,
      timestamp: epoch - (index === 3552 ? 3551 : index) * 12000,
      observation: { bright_ti4: value, frp: index >= 4899 && index <= 4901 ? null : value, risk_score: value % 100 },
    };
  });
}

test("dense pixel sampling preserves extrema, edges, tied records and measurement-gap boundaries", () => {
  const chart = prepareTemporalChart(denseRows(8000));
  const desktop = sampleTemporalSeries(chart, "frp", 640);
  const mobile = sampleTemporalSeries(chart, "frp", 220);
  assert.ok(mobile.length < desktop.length && desktop.length < 180);
  assert.deepEqual(mobile, sampleTemporalSeries(chart, "frp", 220));
  const retained = new Set(mobile.map(({ index }) => index));
  for (const index of [0, 7999, 2431, 2432, 3551, 3552, 4898, 4899, 4901, 4902]) {
    assert.ok(retained.has(index), "expected original index " + index);
  }
  assert.equal(chart.byIndex.size, 8000);
  assert.equal(chart.byIndex.get(4900).frp, null);
  assert.deepEqual(mobile.map(({ index }) => index), [...retained].sort((a, b) => a - b));
});

test("large plots bound the number of rendered marks and overlay an otherwise omitted selection", () => {
  const history = denseRows(8000);
  const chart = prepareTemporalChart(history);
  const base = new Set(sampleTemporalSeries(chart, "brightness", 448).map(({ index }) => index));
  const omitted = chart.dated.find(({ index }) => !base.has(index));
  const markup = render(Charts, { rows: history, selectedIndex: omitted.index, onSelectIndex: ignoreSelection });
  assert.ok((markup.match(/data-observation-index=/g) ?? []).length < 375);
  assert.match(markup, new RegExp('data-observation-index="' + omitted.index + '" data-source-index="' + omitted.sourceIndex + '"'));
  assert.match(markup, /Showing \d+ of 8000 dated observations/);
  assert.doesNotMatch(markup, /<path /, "dense charts do not connect over omitted samples");
});

test("chart pointer and tied-time selection use the full observation controller and cancel playback", async () => {
  const reactStub = moduleUrl([
    "import React from " + reactUrl,
    "export const { memo, useEffect, useMemo, useRef, useState } = React;",
    "export const plots = [], pickers = [];",
    "export default { ...React, createElement(type, props, ...children) {",
    "  if (type === 'svg') plots.push(props.onClick);",
    "  if (type === 'select') pickers.push(props.onChange);",
    "  return React.createElement(type, props, ...children);",
    "} };",
  ].join("\n"));
  const { plots, pickers } = await import(reactStub);
  const { default: ClickableCharts } = await import(await compileView("TemporalExplorerCharts", { react: reactStub }));
  let lateTick;
  let cancellations = 0;
  const playback = createObservationPlayback(irregularRows.length, 4, {
    schedule: (callback) => { lateTick = callback; return 1; },
    cancel: () => { cancellations++; },
  });
  playback.select(3);
  playback.play();
  const props = { rows: irregularRows, onSelectIndex: playback.select };
  render(ClickableCharts, { ...props, selectedIndex: 3 });
  plots[0]({ target: { closest: () => ({ dataset: { observationIndex: "2" } }) } });
  assert.deepEqual(playback.getSnapshot(), { index: 2, playing: false });
  assert.equal(cancellations, 1);
  lateTick();
  assert.equal(playback.getSnapshot().index, 2);
  render(ClickableCharts, { ...props, selectedIndex: 2 });
  pickers[0]({ target: { value: "1" } });
  assert.equal(irregularRows[playback.getSnapshot().index].observation.observation_id, "a");
});

test("map shares the selected index, preserves popups, and supplies both basemap attributions", () => {
  markers.length = tiles.length = 0;
  const selected = [];
  const props = {
    rows, datedCount, selectedIndex: 1, onSelectIndex: (index) => selected.push(index),
    centroid: { latitude: 24, longitude: 86 }, onBaseLayerChange: ignoreSelection,
  };
  const html = render(MapPanel, { ...props, baseLayer: "standard" });
  assert.deepEqual(markers.map(({ center, radius }) => [center, radius]), [
    [[24, 86], 8], [[0, 0], 6], [[23.5, 85.5], 11],
  ]);
  assert.match(html, /Observation #2 \(Oldest\).*09:15 UTC.*Brightness 310 K.*FRP 21 MW/);
  assert.match(html, /FRP 0 MW/);
  assert.match(tiles[0].url, /tile\.openstreetmap\.org/);
  assert.match(tiles[0].attribution, /OpenStreetMap/);
  markers[1].eventHandlers.click();
  assert.deepEqual(selected, [0]);

  render(MapPanel, { ...props, baseLayer: "satellite" });
  assert.match(tiles.at(-1).url, /World_Imagery/);
  assert.match(tiles.at(-1).attribution, /Esri/);
});

test("tile errors show feedback without removing the markers, and a new load can clear it", async () => {
  const tileStateReactUrl = moduleUrl([
    "import React from " + reactUrl,
    "export default React;",
    "export const { memo, useEffect, useLayoutEffect, useMemo, useRef } = React;",
    "let state = null;",
    "export const useState = () => [state, (value) => {",
    "  state = typeof value === 'function' ? value(state) : value;",
    "}];",
  ].join("\n"));
  const { default: TileTestMap } = await import(await compileView("TemporalExplorerMap", {
    react: tileStateReactUrl, "react-leaflet": leafletUrl,
  }));
  const props = {
    rows, datedCount, selectedIndex: 0, onSelectIndex: ignoreSelection,
    baseLayer: "satellite", onBaseLayerChange: ignoreSelection,
  };
  assert.doesNotMatch(render(TileTestMap, props), /Some basemap tiles could not load/);
  tiles.at(-1).eventHandlers.tileerror();
  const html = render(TileTestMap, props);
  assert.match(html, /role="status">Some basemap tiles could not load. Observation markers are still available./);
  assert.match(html, /data-marker="23.5,85.5"/);
  tiles.at(-1).eventHandlers.loading();
  assert.doesNotMatch(render(TileTestMap, props), /Some basemap tiles could not load/);
});

test("map observes resize and Leaflet readiness and cleans up both subscriptions", () => {
  const container = {};
  const calls = [];
  let observedResize;
  let ready;
  class FakeResizeObserver {
    constructor(resize) { observedResize = resize; }
    observe(element) { calls.push(["observe", element]); }
    disconnect() { calls.push(["disconnect"]); }
  }
  const map = {
    getContainer: () => container,
    whenReady: (callback) => { ready = callback; },
    invalidateSize: (options) => calls.push(["invalidate", options]),
    off: (event, callback) => calls.push(["off", event, callback]),
  };
  const cleanup = observeTemporalMapSize(map, FakeResizeObserver);
  assert.deepEqual(calls, [["observe", container]]);
  ready();
  observedResize();
  cleanup();
  assert.deepEqual(calls.slice(1), [
    ["invalidate", { animate: false, pan: false }],
    ["invalidate", { animate: false, pan: false }],
    ["disconnect"],
    ["off", "load", ready],
  ]);
});

test("the Explorer renders the same selected observation in its playback, charts, map, inspector, and ledger", async () => {
  const dataHooksUrl = moduleUrl([
    "export const useTemporalCatalog = () => ({ status: 'ready', events: [], firstEventId: '', page: 1 });",
    "export const useTemporalHistory = (_mode, id) => id === 'MISSING'",
    "  ? { status: 'not-found' }",
    "  : { status: 'ready', data: { event_id: id, observations: " + JSON.stringify(observations) + " } };",
  ].join("\n"));
  const { default: Explorer } = await import(await compileView("TemporalExplorer", {
    "../hooks/useTemporalExplorerData.js": dataHooksUrl,
    "./TemporalExplorerCharts.jsx": chartsUrl,
    "./TemporalExplorerMap.jsx": mapUrl,
    "./TemporalExplorer.css": moduleUrl(""),
  }));
  const html = render(Explorer, { eventId: "EVT-TEST" });
  assert.match(html, /EVT-TEST \(Selected event\)/);
  assert.match(html, /aria-label="Observation scrubber"[^>]*aria-valuetext="Observation 1 of 3,.*12:30 UTC/);
  assert.match(html, /Observation #1 \(Newest\).*12:30 UTC.*FRP 0 MW/);
  assert.match(html, /Observation Inspector.*#1 \(Newest\)/);
  assert.match(html, /<tr class="selected-row">.*Select observation 1.*12:30 UTC.*0\.00 MW/);

  const missing = render(Explorer, { eventId: "MISSING" });
  assert.match(missing, /Event MISSING was not found\./);
  assert.doesNotMatch(missing, /Observation scrubber|Observation charts|Observation Inspector/);
});

test("Temporal Explorer applies a linked observation through playback and hands off that exact row", async () => {
  const effectUrl = moduleUrl([
    "import React from " + reactUrl,
    "export const { memo, useCallback, useMemo, useRef, useState, useSyncExternalStore } = React;",
    "export const effects = []; export const openMap = [];",
    "export const useLayoutEffect = (effect) => effects.push(effect);",
    "export default { ...React, createElement(type, props, ...children) {",
    "  if (props?.className === 'inspect-incident-btn') openMap.push(props.onClick);",
    "  return React.createElement(type, props, ...children);",
    "} };",
  ].join("\n"));
  const playback = createObservationPlayback(observations.length, datedCount);
  const playbackUrl = moduleUrl("export let playback; export const assign = (value) => { playback=value; }; export const createObservationPlayback = () => playback;");
  (await import(playbackUrl)).assign(playback);
  const dataHooksUrl = moduleUrl([
    "export const useTemporalCatalog = () => ({ status: 'ready', events: [], page: 1 });",
    "const observations = " + JSON.stringify(observations) + ";",
    "export const useTemporalHistory = (_mode, id) => ({ status: 'ready', data: { event_id: id, observations } });",
  ].join("\n"));
  const { default: Explorer } = await import(await compileView("TemporalExplorer", {
    react: effectUrl,
    "../hooks/useTemporalExplorerData.js": dataHooksUrl,
    "../utils/observationPlayback.js": playbackUrl,
    "./TemporalExplorerCharts.jsx": chartsUrl,
    "./TemporalExplorerMap.jsx": mapUrl,
    "./TemporalExplorer.css": moduleUrl(""),
  }));
  const { effects, openMap } = await import(effectUrl);
  const handedOff = [];
  const props = {
    eventId: "EVT-TEST", linkedObservation: observations[1],
    onSelectObservation: (...args) => handedOff.push(args),
  };
  render(Explorer, props);
  effects.splice(0).forEach((effect) => effect());
  assert.equal(playback.getSnapshot().index, 1);
  const selected = render(Explorer, props);
  assert.match(selected, /aria-valuetext="Observation 2 of 3,.*09:15 UTC/);
  assert.match(selected, /Observation Inspector.*#2 \(Oldest\)/);
  assert.match(selected, /<tr class="selected-row">.*Select observation 2.*09:15 UTC/);
  openMap.at(-1)();
  assert.deepEqual(handedOff, [[observations[1], "EVT-TEST"]]);
});
