import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { transformWithOxc } from "vite";
import { normalizeObservationTimeline } from "../src/utils/temporalExplorer.js";
import {
  createViewHistory, describeMapInspection, findInspectedObservation, readViewLocation,
} from "../src/utils/viewNavigation.js";

function browserAt(path) {
  const entries = [{ url: new URL(path, "https://agnivision.example"), state: { existing: "keep" } }];
  let index = 0;
  return {
    get location() { return entries[index].url; },
    matchMedia: () => ({ matches: false }),
    history: {
      get length() { return entries.length; },
      get state() { return entries[index].state; },
      pushState(state, _, url) { entries.splice(++index, entries.length, { state, url: new URL(url) }); },
      replaceState(state, _, url) { entries[index] = { state, url: new URL(url) }; },
      back() { index = Math.max(0, index - 1); },
      forward() { index = Math.min(entries.length - 1, index + 1); },
    },
  };
}

const older = {
  event_id: "EVT-100012", observation_id: "OBS-OLD", latitude: 23.55, longitude: 85.6,
  acq_date: "2025-07-01", acq_time: "0530", acquisition_datetime: "2025-07-01T02:00:00-03:30", frp: 0,
};
const newer = { ...older, observation_id: "OBS-NEW", acquisition_datetime: "2025-07-11T08:00Z", acq_date: "2025-07-11" };
const dateRange = { preset: "CUSTOM", startDate: "2025-07-10", endDate: "2025-07-12" };

test("direct event URLs accept both aliases and preserve the legacy Temporal and Baseline routes", () => {
  for (const [path, tab, eventId] of [
    ["/?event_id=evt-100012", "temporal", "EVT-100012"],
    ["/?eventId=%20evt-100012%20", "temporal", "EVT-100012"],
    ["/?eventId=EVT-2&event_id=evt-1", "temporal", "EVT-1"],
    ["/history?eventId=EVT-2", "temporal", "EVT-2"],
    ["/?tab=history", "temporal", ""],
    ["/?tab=baseline", "history", ""],
    ["/evaluation?event_id=EVT-3", "evaluation", "EVT-3"],
    ["/?tab=dashboard&eventId=EVT-3", "dashboard", "EVT-3"],
  ]) {
    assert.deepEqual(readViewLocation(browserAt(path).location), { tab, eventId, dataMode: "india" });
  }
});

test("navigation preserves unrelated parameters, repeated values, hash and the supplied alias", () => {
  const browser = browserAt("/temporal?eventId=evt-7&filter=A&filter=B&mode=demo#ledger");
  const nav = createViewHistory(browser);
  nav.navigate("evaluation", " eVt-8 ");
  const url = browser.location;
  assert.equal(url.pathname, "/temporal");
  assert.equal(url.hash, "#ledger");
  assert.equal(url.searchParams.get("tab"), "evaluation");
  assert.equal(url.searchParams.get("eventId"), "EVT-8");
  assert.equal(url.searchParams.has("event_id"), false);
  assert.deepEqual(url.searchParams.getAll("filter"), ["A", "B"]);
  assert.equal(url.searchParams.get("mode"), "demo");
  assert.equal(browser.history.state.existing, "keep");

  const both = browserAt("/?eventId=old&event_id=old&keep=1");
  createViewHistory(both).navigate("temporal", "EVT-9");
  assert.equal(both.location.searchParams.get("eventId"), "EVT-9");
  assert.equal(both.location.searchParams.get("event_id"), "EVT-9");
});

test("Back and Forward restore the route and clear an event when its history entry has no ID", () => {
  const browser = browserAt("/temporal?unrelated=keep");
  const nav = createViewHistory(browser);
  nav.navigate("temporal", "EVT-12");
  nav.navigate("temporal", " evt-12 ");
  assert.equal(browser.history.length, 2);
  nav.navigate("temporal", "EVT-29");
  browser.history.back();
  assert.equal(nav.read().eventId, "EVT-12");
  browser.history.back();
  assert.deepEqual(nav.read(), { tab: "temporal", eventId: "", inspection: null, dataMode: "india" });
  browser.history.forward();
  browser.history.forward();
  assert.equal(nav.read().eventId, "EVT-29");
  assert.equal(browser.location.searchParams.get("unrelated"), "keep");
});

test("dataset navigation preserves direct links, search parameters, and prior inspection on Back", () => {
  const browser = browserAt("/?tab=map&dataset=eastern_india&eventId=evt-100012&keep=A&keep=B#ledger");
  const nav = createViewHistory(browser);
  const inspection = { observation: older, mode: "eastern_india" };
  nav.remember("map", older.event_id, inspection);
  assert.equal(nav.read().inspection, inspection);
  assert.deepEqual(createViewHistory(browser).read(), {
    tab: "map", eventId: older.event_id, dataMode: "eastern_india", inspection: null,
  });
  nav.selectDataset("india");
  assert.deepEqual(nav.read(), { tab: "map", eventId: "", dataMode: "india", inspection: null });
  assert.deepEqual(browser.location.searchParams.getAll("keep"), ["A", "B"]);
  assert.equal(browser.location.hash, "#ledger");
  browser.history.back();
  assert.equal(nav.read().inspection, inspection);
  browser.history.forward();
  assert.equal(nav.read().dataMode, "india");
});

test("handoff matching uses stable observation identity and refuses an ambiguous time/coordinate match", () => {
  const { rows } = normalizeObservationTimeline([older, newer]);
  assert.equal(findInspectedObservation(rows, { ...older, observation_id: "obs-old" }), 1);
  assert.equal(findInspectedObservation(rows, { ...older, observation_id: "OBS-H-12" }), 1);
  assert.equal(findInspectedObservation(rows, { ...older, observation_id: "OBS-H-12", longitude: 85.7 }), -1);
  const tied = normalizeObservationTimeline([older, { ...older, observation_id: "OTHER" }]).rows;
  assert.equal(findInspectedObservation(tied, { ...older, observation_id: "unknown" }), -1);
  assert.equal(findInspectedObservation(normalizeObservationTimeline([{ id: 0 }]).rows, { id: 0 }), 0);
});

test("historical inspection reports the UTC day outside the range without modifying any dates", () => {
  Object.freeze(dateRange);
  const observation = Object.freeze({ acquisition_datetime: "2025-07-10T00:15+05:30", acq_date: "2025-07-10" });
  assert.match(describeMapInspection(observation, dateRange, "2025-07-11"), /2025-07-09 UTC.*outside.*unchanged/);
  assert.match(describeMapInspection(newer, dateRange, "2025-07-12"), /2025-07-11 UTC.*show 2025-07-12/);
  assert.equal(describeMapInspection(newer, dateRange, "2025-07-11"), null);
  assert.match(describeMapInspection({ acq_date: "2025-02-31" }, dateRange, "2025-07-11"), /no confirmed acquisition date/);
});

const moduleUrl = (source) => "data:text/javascript;base64," + Buffer.from(source).toString("base64");
const blankView = moduleUrl("export default () => null;");
const empty = moduleUrl("");
const reactImport = "import React from " + JSON.stringify(import.meta.resolve("react")) + ";\n";

async function compile(relative, imports, transform = (source) => source) {
  const file = new URL("../src/" + relative, import.meta.url);
  const source = transform(readFileSync(file, "utf8")).replace(/\b(from|import) "([^"]+)"/g, (_, keyword, specifier) => {
    const resolved = imports[specifier] ??
      (specifier.startsWith(".") ? new URL(specifier, file).href : import.meta.resolve(specifier));
    return keyword + " " + JSON.stringify(resolved);
  });
  return import(moduleUrl((await transformWithOxc(source, relative, { jsx: { runtime: "classic" } })).code));
}

test("shared navigation exposes the active workspace and its full name", async () => {
  const { default: Navbar } = await compile("components/Navbar.jsx", { "./AccountControl.jsx": blankView });
  const markup = renderToStaticMarkup(React.createElement(Navbar, { activeTab: "history" }));
  assert.match(markup, /aria-current="page">Historical Baseline<\/button>/);
  assert.equal(markup.match(/aria-current=/g).length, 1);
  assert.match(markup, /aria-expanded="false" aria-controls="primary-navigation" aria-label="Open navigation menu"/);
});

test("dashboard state counts use the singular and plural observation labels", async () => {
  const { default: StateActivity } = await compile("components/StateActivity.jsx", {});
  const fires = ["Goa", "Bihar", "Bihar", "Odisha", "Odisha", "Odisha"]
    .map((state) => ({ geographic_validation: { state } }));
  const markup = renderToStaticMarkup(React.createElement(StateActivity, { fires }));

  assert.match(markup, /class="state-count-tag">1 observation \(/);
  assert.match(markup, /class="state-count-tag">2 observations \(/);
  assert.match(markup, /class="state-count-tag">3 observations \(/);
});


test("dashboard thermal summaries report archive provenance and exclude missing measurements from averages", async () => {
  const { default: ThermalOverview } = await compile("components/ThermalOverview.jsx", {});
  const render = (fires) => renderToStaticMarkup(React.createElement(ThermalOverview, { fires, demo: true }));
  const missing = render([{ frp: null, bright_ti4: null }]);
  assert.match(missing, /Eastern India demo archive/);
  assert.match(missing, /Unavailable/);
  assert.doesNotMatch(missing, /0\.00|MW avg|K avg|NRT/);
  const mixed = render([{ frp: null }, { frp: 0 }, { frp: 8 }]);
  assert.match(mixed, /4\.00<\/span><span class="stat-unit">MW avg/);
  assert.match(mixed, /0\.00 MW/);
});

test("App routes event views and Historical Baseline with one authoritative event ID", async (t) => {
  const viewsUrl = moduleUrl([
    "export const views = {};",
    "export const view = (name) => (props) => { views[name] = props; return null; };",
    "export const Navbar = view('Navbar');",
    "export const DashboardNavigation = view('DashboardNavigation');",
  ].join("\n"));
  const { views } = await import(viewsUrl);
  const historyUrl = moduleUrl("export let history; export function setHistory(value) { history=value; } export const createViewHistory=()=>history;");
  const { setHistory } = await import(historyUrl);
  const browser = browserAt("/?tab=dashboard&eventId=evt-7&keep=1");
  const nav = createViewHistory(browser);
  setHistory(nav);
  const mapHistoryUrl = moduleUrl(`
    export const calls = [];
    export function useTemporalHistory(mode, id) {
      if (!id) return { status: "idle" };
      calls.push([mode, id]);
      return { status: "ready", data: { event_id: id, observations: ${JSON.stringify([older, newer])} } };
    }
  `);
  const { default: App } = await compile("App.jsx", {
    "leaflet/dist/leaflet.css": empty, "./App.css": empty, "./components/Dashboard.css": empty,
    "./components/Navbar": moduleUrl("export { Navbar as default } from " + JSON.stringify(viewsUrl)),
    "./components/DashboardNavigation.jsx": moduleUrl("export { DashboardNavigation as default } from " + JSON.stringify(viewsUrl)),
    "./auth/AuthProvider.jsx": moduleUrl("export const useAuth = () => ({});"),
    "./utils/viewNavigation.js": historyUrl,
    "./hooks/useTemporalExplorerData.js": mapHistoryUrl,
  }, (source) => ("import { view } from " + JSON.stringify(viewsUrl) + ";\n" + source)
    .replace(/lazy\(\(\) => import\("\.\/components\/(\w+)\.jsx"\)\)/g, (_, name) => "view(" + JSON.stringify(name) + ")")
    .replace('const [searchText, setSearchText] = useState("");',
      'const [searchText, setSearchText] = useState(() => window.fixtureSearchText ?? "");')
    .replace('const [mapTarget, setMapTarget] = useState(null);',
      'const mapTarget = window.fixtureMapTarget; const setMapTarget = (target) => { window.fixtureMapTarget = target; };')
    .replace("import.meta.env.VITE_API_BASE", '""'));

  const savedWindow = globalThis.window;
  globalThis.window = browser;
  const render = () => renderToStaticMarkup(React.createElement(App));
  try {
    render();
    views.Dashboard.onSelectObservation(older);
    render();
    assert.equal(views.GeoMap.selectedFire, older);
    assert.equal(views.GeoMap.pinnedInspection, true);
    views.GeoMap.onOpenTemporal(older.event_id, older);
    render();
    assert.equal(views.TemporalExplorer.eventId, older.event_id);
    assert.equal(views.TemporalExplorer.linkedObservation, older);
    views.TemporalExplorer.onSelectEvent("EVT-20");
    render();
    assert.equal(views.TemporalExplorer.eventId, "EVT-20");
    assert.equal(views.TemporalExplorer.linkedObservation, undefined);
    browser.history.back();
    render();
    assert.equal(views.TemporalExplorer.linkedObservation, older);

    const withoutEventId = { ...older, event_id: undefined };
    views.TemporalExplorer.onSelectObservation(withoutEventId, older.event_id);
    render();
    assert.deepEqual(views.GeoMap.selectedFire, older);
    assert.equal(views.GeoMap.pinnedInspection, true);
    browser.history.back();
    render();
    assert.equal(views.TemporalExplorer.linkedObservation, withoutEventId);
    browser.history.forward();
    render();
    assert.deepEqual(views.GeoMap.selectedFire, older);
    views.Navbar.setActiveTab("temporal");
    render();
    assert.deepEqual(views.TemporalExplorer.linkedObservation, older);
    browser.history.back();
    render();

    views.GeoMap.onOpenEvaluation(older.event_id);
    render();
    assert.equal(views.EventEvaluation.initialEventId, older.event_id);
    views.EventEvaluation.onSelectEvent("EVT-90");
    render();
    views.EventEvaluation.onOpenTemporal("EVT-90");
    render();
    assert.equal(views.TemporalExplorer.eventId, "EVT-90");
    const selected = { ...newer, event_id: "EVT-90" };
    views.TemporalExplorer.onOpenEvaluation("EVT-90", selected);
    render();
    assert.equal(views.EventEvaluation.initialEventId, "EVT-90");
    browser.history.back();
    render();
    assert.equal(views.TemporalExplorer.linkedObservation, selected);
    browser.history.forward();
    render();
    views.EventEvaluation.onOpenBaseline("EVT-90");
    render();
    assert.equal(views.HistoryView.initialEventId, "EVT-90");
    browser.history.back();
    render();
    assert.equal(views.EventEvaluation.initialEventId, "EVT-90");
    browser.history.forward();
    render();
    views.HistoryView.onSelectEvent("EVT-23");
    render();
    assert.equal(views.HistoryView.initialEventId, "EVT-23");
    assert.equal(browser.location.searchParams.get("tab"), "baseline");
    views.HistoryView.onOpenTemporal("EVT-23");
    render();
    assert.equal(views.TemporalExplorer.eventId, "EVT-23");
    browser.history.back();
    render();
    assert.equal(views.HistoryView.initialEventId, "EVT-23");
    views.HistoryView.onOpenEvaluation("EVT-23");
    render();
    assert.equal(views.EventEvaluation.initialEventId, "EVT-23");
    assert.equal(browser.location.searchParams.get("eventId"), "EVT-23");
    assert.equal(browser.location.searchParams.get("keep"), "1");
    assert.equal(JSON.stringify(browser.history.state).includes(older.observation_id), false);
    assert.deepEqual((await import(mapHistoryUrl)).calls, [], "In-memory handoffs should not refetch event history");

    const reloaded = browserAt("/?tab=map&event_id=evt-100012&dataset=eastern_india#map");
    setHistory(createViewHistory(reloaded));
    globalThis.window = reloaded;
    render();
    assert.equal(views.GeoMap.dataMode, "eastern_india");
    assert.equal(views.GeoMap.selectedFire.observation_id, newer.observation_id);
    assert.equal(views.GeoMap.pinnedInspection, true);
    assert.deepEqual((await import(mapHistoryUrl)).calls, [["eastern_india", older.event_id]]);

    await t.test("coordinate search from Event Evaluation clears both event aliases and keeps the map target", async () => {
      const searching = browserAt("/?tab=evaluation&event_id=evt-90&eventId=evt-90&dataset=eastern_india&keep=1#review");
      searching.fixtureSearchText = "22.4, 87.2";
      setHistory(createViewHistory(searching));
      globalThis.window = searching;
      render();
      assert.equal(views.EventEvaluation.initialEventId, "EVT-90");
      views.Navbar.onSearch({ preventDefault() {} });
      render();
      assert.equal(searching.location.searchParams.get("tab"), "map");
      assert.equal(searching.location.searchParams.has("event_id"), false);
      assert.equal(searching.location.searchParams.has("eventId"), false);
      assert.equal(searching.location.searchParams.get("keep"), "1");
      assert.equal(searching.location.hash, "#review");
      assert.equal(views.GeoMap.dataMode, "eastern_india");
      assert.equal(views.GeoMap.selectedFire, null);
      assert.deepEqual(views.GeoMap.mapTarget, { lat: 22.4, lon: 87.2 });
      assert.deepEqual((await import(mapHistoryUrl)).calls, [["eastern_india", older.event_id]]);
      searching.history.back();
      render();
      assert.equal(views.EventEvaluation.initialEventId, "EVT-90");
    });
  } finally {
    if (savedWindow === undefined) delete globalThis.window;
    else globalThis.window = savedWindow;
  }
});

test("Geo Map's active-day reconciliation preserves a pinned older observation and its history handoff", async () => {
  const reactStub = moduleUrl(reactImport + [
    "export default React;",
    "export const { useCallback, useMemo, useRef, useState } = React;",
    "export const effects = []; export const useEffect = (effect) => effects.push(effect);",
  ].join("\n"));
  const { effects } = await import(reactStub);
  const drawerUrl = moduleUrl(reactImport + [
    "export let drawer;",
    "export default (props) => { drawer = props; return React.createElement('p', null, props.selectedFire.observation_id); };",
  ].join("\n"));
  const drawerModule = await import(drawerUrl);
  const sourceUrl = moduleUrl("export const useFIRMSHotspots = () => (" + JSON.stringify({
    hotspots: [], clusters: [], total: 0, loading: false, activePreset: dateRange.preset,
    startDate: dateRange.startDate, endDate: dateRange.endDate, playbackDate: newer.acq_date,
  }) + ");");
  const { default: GeoMap } = await compile("components/GeoMap.jsx", {
    react: reactStub,
    leaflet: moduleUrl("export const canvas = () => ({});"),
    "react-leaflet": moduleUrl([
      "const skip = () => null;",
      "export { skip as Circle, skip as CircleMarker, skip as GeoJSON, skip as MapContainer,",
      "skip as Pane, skip as Popup, skip as TileLayer, skip as useMap };",
    ].join("\n")),
    "./DashboardIcon": blankView, "./GeoMapDataLayers": blankView,
    "./GeoMapControls": moduleUrl("export const GeoIncidentQueue=()=>null, GeoLayerControls=()=>null, GeoLegend=()=>null, GeoToolbar=()=>null;"),
    "./IncidentInspectionDrawer": drawerUrl, "./TemporalFirmsControl": blankView,
    "../hooks/useFIRMSHotspots": sourceUrl, "../assets/indiaOverview.json": moduleUrl("export default {};"),
    "./GeoMap.css": empty,
  });
  const changes = [];
  const opened = [];
  const props = {
    filteredFires: [newer], incidentLoading: false, dateRange, selectedFire: older,
    selectIncident: (record) => changes.push(record), closeIncident: () => changes.push("closed"),
    setDateRange: (range) => changes.push(range), baseLayer: "standard", layers: {},
    helpers: { num: Number, riskClass: () => "low" },
    onOpenTemporal: (...args) => opened.push(args),
  };
  const savedWindow = globalThis.window;
  globalThis.window = browserAt("/?tab=map");
  try {
    const markup = renderToStaticMarkup(React.createElement(GeoMap, { ...props, pinnedInspection: true }));
    effects.splice(0).forEach((effect) => effect());
    assert.match(markup, /2025-07-01 UTC observation outside the map/);
    assert.match(markup, /OBS-OLD/);
    assert.deepEqual(changes, []);
    drawerModule.drawer.onOpenHistory(older.event_id);
    assert.deepEqual(opened, [[older.event_id, older]]);
    renderToStaticMarkup(React.createElement(GeoMap, { ...props, pinnedInspection: false }));
    effects.splice(0).forEach((effect) => effect());
    assert.equal(changes[0].observation_id, newer.observation_id);
  } finally {
    if (savedWindow === undefined) delete globalThis.window;
    else globalThis.window = savedWindow;
  }
});
