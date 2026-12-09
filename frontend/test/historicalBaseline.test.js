import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { fetchHistoricalData, historicalDayCount, loadHistoricalBaseline } from "../src/api/historicalBaseline.js";
import BaselineUnavailable from "../src/components/BaselineUnavailable.js";

const url = "https://history.example.invalid/fixture";
const response = (body, status = 200) => new Response(JSON.stringify(body), { status });

test("the historical unavailable response carries its reason into the shared view", async (t) => {
  t.mock.method(globalThis, "fetch", async () => response({ status: "unavailable", reason: "No usable archive cache." }));
  await assert.rejects(fetchHistoricalData(url, "summary"), error => {
    const html = renderToStaticMarkup(createElement(BaselineUnavailable, { reason: error.message }));
    assert.match(html, /Historical baseline unavailable/);
    assert.match(html, /No usable archive cache\./);
    assert.doesNotMatch(html, /\b0 observations\b|Historical Baseline: Active/i);
    return true;
  });
});

test("uppercase anomaly status is unavailable and cannot render comparison statistics", async (t) => {
  t.mock.method(globalThis, "fetch", async () => response({ status: "UNAVAILABLE", reason: "Archive unavailable." }));
  await assert.rejects(fetchHistoricalData(url, "anomaly"), /Archive unavailable/);
  const data = await fetchHistoricalData(url, "anomaly", { includeUnavailable: true });
  assert.equal(data.status, "UNAVAILABLE");
  assert.equal(data.reason, "Archive unavailable.");
  assert.equal(data.current_metrics, null);
});

test("HTTP errors, bad JSON, invalid shapes, and failed requests have safe errors", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => response({}, 502));
  await assert.rejects(fetchHistoricalData(url, "summary"), /HTTP 502/);
  fetch.mock.mockImplementation(async () => new Response("<html>bad response</html>"));
  await assert.rejects(fetchHistoricalData(url, "summary"), /invalid response/);
  fetch.mock.mockImplementation(async () => response({ days: [null] }));
  await assert.rejects(fetchHistoricalData(url, "daily"), /invalid response/);
  fetch.mock.mockImplementation(async () => { throw new Error("internal network detail"); });
  await assert.rejects(fetchHistoricalData(url, "grid"), { message: "Could not connect to the historical baseline service." });
});

test("confirmed zero, unavailable, and observed days keep distinct counts and labels", async (t) => {
  const days = [
    { date: "2026-06-01", status: "valid_with_observations", observation_count: 2 },
    { date: "2026-06-02", status: "zero_observations", observation_count: 0 },
    { date: "2026-06-03", status: "unavailable", observation_count: null },
  ];
  const fetch = t.mock.method(globalThis, "fetch", async () => response({ days }));
  const result = await fetchHistoricalData(url, "daily");
  assert.deepEqual(result.days.map(historicalDayCount), ["2 observations", "0 observations", "Unavailable"]);
  fetch.mock.mockImplementation(async () => response({ days: [{ ...days[2], observation_count: 0 }] }));
  await assert.rejects(fetchHistoricalData(url, "daily"), /invalid response/);
});

test("a valid baseline summary with zero observations remains available", async (t) => {
  const expected = {
    dataset: "VIIRS_NOAA20_SP",
    period: { start: "2026-06-01", end: "2026-06-30" },
    statistics: { observation_count: 0, brightness_ti4: null, frp: null },
  };
  t.mock.method(globalThis, "fetch", async () => response(expected));
  assert.deepEqual(await fetchHistoricalData(url, "summary"), expected);
});

test("History View requests only the summary when the baseline is unavailable", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => response({ status: "unavailable", reason: "Archive unavailable." }));
  await assert.rejects(loadHistoricalBaseline("", "eastern"), /Archive unavailable/);
  assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), ["/historical-baseline/summary?mode=eastern"]);
});
