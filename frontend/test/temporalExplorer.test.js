import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import {
  loadTemporalCatalog,
  loadTemporalHistory,
  readTemporalEventLink,
  temporalCatalogOptions,
} from "../src/api/temporalExplorer.js";
import {
  getTemporalRequestState,
  startTemporalRequest,
  temporalCatalogCursor,
} from "../src/hooks/useTemporalExplorerData.js";

const firstId = "EVT-000029";
const otherId = "EVT-004668";
const observation = { acq_date: "2026-06-03", acq_time: "1120", frp: null, risk_score: null };
const historyRequest = (target, mode = "india") => ({ mode, target });
const catalogRequest = (target, mode = "india") => ({ mode, target });
const history = (id, observations = [observation]) => ({
  event_id: id, observation_count: observations.length, observations,
});
const catalog = (id, page = 1) => ({
  count: 72,
  total_observations: 7106,
  page,
  page_size: 50,
  total_pages: 2,
  events: [{ event_id: id, observation_count: 1, state: "Jharkhand", risk_level: null, observations: [observation] }],
});

test("direct history reads only the history endpoint and uses the requested dataset mode", async (t) => {
  const payload = history(otherId);
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json(payload));
  const { signal } = new AbortController();

  for (const mode of ["india", "eastern_india"]) {
    assert.deepEqual(await loadTemporalHistory(historyRequest(otherId, mode), signal), {
      status: "ready", data: payload,
    });
  }
  assert.deepEqual(fetch.mock.calls.map(({ arguments: args }) => args), [
    ["/events/EVT-004668/history?mode=india", { signal }],
    ["/events/EVT-004668/history?mode=eastern_india", { signal }],
  ]);
});

test("history distinguishes absent events, server errors, and network failures", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 404 }));
  const request = historyRequest(firstId);
  assert.deepEqual(await loadTemporalHistory(request), { status: "not-found" });
  fetch.mock.mockImplementation(async () => Response.json({ detail: "internal details" }, { status: 503 }));
  assert.deepEqual(await loadTemporalHistory(request), { status: "http-error", httpStatus: 503 });
  fetch.mock.mockImplementation(async () => { throw new TypeError("internal connection details"); });
  assert.deepEqual(await loadTemporalHistory(request), { status: "network-error" });
});

test("only a valid history with the requested identity can succeed with zero observations", async (t) => {
  const payload = history(firstId, []);
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json(payload));
  const request = historyRequest(firstId);
  assert.deepEqual(await loadTemporalHistory(request), { status: "empty", data: payload });

  for (const malformed of [
    null, [], { observations: [] }, { event_id: firstId, observations: null },
    history(otherId, []), history(firstId, [null]), history(firstId, ["bad record"]),
    { ...payload, observation_count: 5 },
  ]) {
    fetch.mock.mockImplementation(async () => Response.json(malformed));
    assert.deepEqual(await loadTemporalHistory(request), { status: "invalid-response" });
  }
  fetch.mock.mockImplementation(async () => new Response("<html>gateway response</html>"));
  assert.deepEqual(await loadTemporalHistory(request), { status: "invalid-response" });
});

test("catalog paging honors the requested page, 50-item limit, and both modes", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async (url) => {
    const params = new URL(url, "https://fixture.invalid").searchParams;
    return Response.json(catalog(firstId, Number(params.get("page"))));
  });
  const pageTwo = await loadTemporalCatalog(catalogRequest(2));
  assert.deepEqual(pageTwo, {
    status: "ready",
    events: [{ event_id: firstId, observation_count: 1, state: "Jharkhand", risk_level: null }],
    totalEvents: 72,
    totalObservations: 7106,
    totalPages: 2,
  });
  const oldCursor = { mode: "india", page: 2, firstEventId: firstId };
  assert.equal(temporalCatalogCursor(oldCursor, "india"), oldCursor);
  const nextCursor = temporalCatalogCursor(oldCursor, "eastern_india");
  assert.deepEqual(nextCursor, { mode: "eastern_india", page: 1, firstEventId: "" });
  await loadTemporalCatalog(catalogRequest(nextCursor.page, nextCursor.mode));

  const urls = fetch.mock.calls.map(({ arguments: [url] }) => new URL(url, "https://fixture.invalid"));
  assert.deepEqual(urls.map((url) => [url.pathname, Object.fromEntries(url.searchParams)]), [
    ["/events", { mode: "india", page: "2", page_size: "50" }],
    ["/events", { mode: "eastern_india", page: "1", page_size: "50" }],
  ]);
});

test("catalog errors and malformed responses cannot appear as a confirmed empty page", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({
    count: 0, page: 1, page_size: 50, total_pages: 1, events: [],
  }));
  const request = catalogRequest(1);
  assert.deepEqual(await loadTemporalCatalog(request), { status: "empty", events: [], totalEvents: 0, totalObservations: null, totalPages: 1 });
  fetch.mock.mockImplementation(async () => new Response(null, { status: 500 }));
  assert.deepEqual(await loadTemporalCatalog(request), { status: "http-error", httpStatus: 500 });
  for (const wrong of [
    { events: [] }, { count: 1, events: [null] }, { count: 0, events: null },
    catalog(firstId, 2),
  ]) {
    fetch.mock.mockImplementation(async () => Response.json(wrong));
    assert.deepEqual(await loadTemporalCatalog(request), { status: "invalid-response" });
  }
});

test("both direct link aliases resolve, and a selection remains available outside the catalog page", () => {
  assert.equal(readTemporalEventLink("?tab=temporal&event_id=%20evt-004668%20"), otherId);
  assert.equal(readTemporalEventLink("?tab=temporal&eventId=evt-000029"), firstId);
  assert.equal(readTemporalEventLink("?event_id=&eventId=evt-000029"), firstId);
  assert.equal(readTemporalEventLink("?tab=temporal"), "");

  const onPage = [{ event_id: firstId }];
  assert.equal(temporalCatalogOptions(onPage, firstId), onPage);
  assert.deepEqual(temporalCatalogOptions(onPage, otherId), [{ event_id: otherId, outsidePage: true }, ...onPage]);
  assert.deepEqual(temporalCatalogOptions([], otherId), [{ event_id: otherId, outsidePage: true }]);
});

test("settled history is immediately hidden on selection, mode change, or retry", () => {
  const first = historyRequest(firstId);
  const loaded = { status: "ready", data: history(firstId) };
  const settled = { request: first, result: loaded };

  assert.equal(getTemporalRequestState(first, settled), loaded);
  assert.deepEqual(getTemporalRequestState(historyRequest(""), settled), { status: "idle" });
  for (const newRequest of [
    historyRequest(otherId),
    historyRequest(firstId, "eastern_india"),
    { ...first, attempt: 1 },
    historyRequest(firstId),
  ]) {
    assert.deepEqual(getTemporalRequestState(newRequest, settled), { status: "loading" });
  }
});

test("switching events aborts the old fetch and an abort-ignoring response cannot replace the new one", async (t) => {
  const earlier = Promise.withResolvers();
  const current = Promise.withResolvers();
  const fetch = t.mock.method(globalThis, "fetch", (url) => url.includes(firstId) ? earlier.promise : current.promise);
  const published = [];
  const oldRequest = historyRequest(firstId);
  const newRequest = historyRequest(otherId);
  const cancelOld = startTemporalRequest(oldRequest, loadTemporalHistory, (result) => published.push(result));
  cancelOld();
  const cancelCurrent = startTemporalRequest(newRequest, loadTemporalHistory, (result) => published.push(result));

  assert.equal(fetch.mock.calls[0].arguments[1].signal.aborted, true);
  assert.equal(fetch.mock.calls[1].arguments[1].signal.aborted, false);
  current.resolve(new Response(null, { status: 404 }));
  await setImmediate();
  earlier.resolve(Response.json(history(firstId)));
  await setImmediate();

  assert.deepEqual(published, [{ request: newRequest, result: { status: "not-found" } }]);
  cancelCurrent();
});

test("changing catalog mode cancels the old page even if its JSON parsing has started", async (t) => {
  const pendingBody = Promise.withResolvers();
  const fetch = t.mock.method(globalThis, "fetch", async (url) => {
    if (url.includes("mode=eastern_india")) return Response.json(catalog(otherId));
    return { ok: true, json: () => pendingBody.promise };
  });
  const published = [];
  const oldRequest = catalogRequest(2);
  const newRequest = catalogRequest(1, "eastern_india");
  const cancelOld = startTemporalRequest(oldRequest, loadTemporalCatalog, (result) => published.push(result));
  await setImmediate();
  cancelOld();
  const cancelCurrent = startTemporalRequest(newRequest, loadTemporalCatalog, (result) => published.push(result));
  await setImmediate();
  pendingBody.resolve(catalog(firstId, 2));
  await setImmediate();

  assert.equal(fetch.mock.calls[0].arguments[1].signal.aborted, true);
  assert.equal(published.length, 1);
  assert.equal(published[0].request, newRequest);
  assert.equal(published[0].result.events[0].event_id, otherId);
  cancelCurrent();
});
