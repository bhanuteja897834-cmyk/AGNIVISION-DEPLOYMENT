import assert from "node:assert/strict";
import { test } from "node:test";
import {
  filterObservationTimeline,
  formatObservationDateTime,
  normalizeObservationTimeline,
  observationTimestamp,
  observationWindow,
} from "../src/utils/temporalExplorer.js";
import { createObservationPlayback } from "../src/utils/observationPlayback.js";

const instant = (acquisition_datetime, observation_id) => ({ acquisition_datetime, observation_id });

test("explicit UTC and signed offsets produce the same epoch milliseconds", () => {
  const expected = Date.UTC(2026, 5, 1, 0, 15, 32, 250);
  for (const value of [
    "2026-06-01T00:15:32.250Z",
    "2026-06-01T05:45:32.250+05:30",
    "2026-05-31T20:15:32.250-04:00",
    "2026-06-01T05:45:32.250+0530",
  ]) {
    assert.equal(observationTimestamp(instant(value)), expected, value);
  }
  assert.equal(observationTimestamp(instant("1970-01-01T00:00Z")), 0);
  assert.equal(formatObservationDateTime(expected), "Jun 1, 2026 · 00:15:32.250 UTC");
});

test("naive ISO timestamps require an independent valid FIRMS UTC date/time pair", () => {
  const naive = instant("2026-06-01T12:15:00");
  assert.equal(observationTimestamp(naive), null);
  for (const acq_time of ["0715", "715", 715]) {
    assert.equal(observationTimestamp({ ...naive, acq_date: "2026-06-01", acq_time }), Date.UTC(2026, 5, 1, 7, 15));
  }
  assert.equal(observationTimestamp({ acq_date: "2026-06-01", acq_time: 0 }), Date.UTC(2026, 5, 1));
  assert.equal(observationTimestamp({
    acquisition_datetime: "2026-06-01T14:00:00+02:00", acq_date: "2026-06-01", acq_time: 715,
  }), Date.UTC(2026, 5, 1, 12));
});

test("invalid timestamps and absent times never manufacture an instant", () => {
  for (const record of [
    {}, { acq_date: "2026-06-01" }, { acq_date: "2026-06-01", acq_time: "" },
    { acq_date: "2026-02-29", acq_time: "0800" }, { acq_date: "2026-06-01", acq_time: "2460" },
    { acq_date: "2026-06-01", acq_time: "07150" }, instant("2026-06-01"),
    instant("2026-02-30T12:00:00Z"), instant("2026-06-01T24:00:00Z"),
    instant("2026-06-01T13:00:00+04:99"), instant("not a timestamp"),
  ]) assert.equal(observationTimestamp(record), null, JSON.stringify(record));
  assert.equal(formatObservationDateTime(null), "Unavailable");
  assert.equal(observationTimestamp({ acq_date: "2024-02-29", acq_time: "0800" }), Date.UTC(2024, 1, 29, 8));
});

test("timeline is newest-first with stable ties, and retains the untouched source rows", () => {
  const records = [
    instant("2026-06-01T12:00:00Z", "bravo"),
    instant("2026-06-01T16:00:00+04:00", "alpha"),
    instant("2026-06-01T12:00:00Z", "alpha"),
    instant("2026-06-01T11:30:00Z", "earlier"),
    instant("no timestamp", "undated"),
  ].map(Object.freeze);
  const { rows, datedCount, earliest, latest } = normalizeObservationTimeline(Object.freeze(records));
  assert.deepEqual(rows.map(({ sourceIndex }) => sourceIndex), [1, 2, 0, 3, 4]);
  assert.equal(datedCount, 4);
  assert.equal(earliest, Date.UTC(2026, 5, 1, 11, 30));
  assert.equal(latest, Date.UTC(2026, 5, 1, 12));
  assert.equal(rows[0].observation, records[1]);
  assert.equal(rows[4].timestamp, null);
});

test("inclusive custom dates follow the normalized UTC day, including the last millisecond", () => {
  const timeline = normalizeObservationTimeline([
    instant("2026-06-02T05:29:59.999+05:30", "last-millisecond"),
    instant("2026-05-31T20:00:00-04:00", "midnight"),
    instant("2026-06-01T23:59:59.999-00:01", "following-day"),
    instant("2026-06-01T00:01:00+05:30", "previous-day"),
    { observation_id: "unknown", acq_date: "2026-06-01" },
  ]);
  const { rows, earliest, latest } = timeline;
  const select = (preset, from, to) =>
    filterObservationTimeline(rows, observationWindow(preset, earliest, latest, from, to))
      .map(({ observation }) => observation.observation_id);

  assert.deepEqual(select("custom", "2026-06-01", "2026-06-01"), ["last-millisecond", "midnight"]);
  assert.deepEqual(select("custom", "", "2026-06-01"), ["last-millisecond", "midnight", "previous-day"]);
  assert.deepEqual(select("custom", "2026-06-02", ""), ["following-day"]);
  assert.equal(observationWindow("custom", earliest, latest, "2026-06-02", "2026-06-01").invalid, true);
  assert.deepEqual(select("custom", "2026-06-02", "2026-06-01"), []);
  assert.equal(select("all").at(-1), "unknown");
  assert.deepEqual(select("custom", "", ""), select("all"));
});

test("relative windows anchor to the event's latest valid observation and include exact boundaries", () => {
  const timeline = normalizeObservationTimeline([
    instant("2026-06-10T00:30:00Z", "latest"),
    instant("2026-06-09T06:00:00+05:30", "24h-edge"),
    instant("2026-06-09T00:29:59.999Z", "outside-24h"),
    instant("2026-06-07T00:30:00Z", "3d-edge"),
    instant("2026-06-03T00:30:00Z", "7d-edge"),
    instant("2026-06-03T00:29:59.999Z", "outside-7d"),
    instant("2026-06-12T00:30:00", "unknown"),
  ]);
  const select = (preset) => filterObservationTimeline(
    timeline.rows, observationWindow(preset, timeline.earliest, timeline.latest)
  ).map(({ observation }) => observation.observation_id);
  assert.deepEqual(select("24h"), ["latest", "24h-edge"]);
  assert.deepEqual(select("3d"), ["latest", "24h-edge", "outside-24h", "3d-edge"]);
  assert.deepEqual(select("7d"), ["latest", "24h-edge", "outside-24h", "3d-edge", "7d-edge"]);
  const undated = normalizeObservationTimeline([instant("no timestamp")]);
  assert.deepEqual(filterObservationTimeline(undated.rows, observationWindow("7d", null, null)), []);
});

function fakeClock() {
  const pending = new Map();
  let lastId = 0;
  return {
    pending,
    schedule(callback, delay) {
      assert.equal(delay, 1200);
      pending.set(++lastId, callback);
      return lastId;
    },
    cancel: (id) => pending.delete(id),
    tick() {
      assert.equal(pending.size, 1);
      const [[id, callback]] = pending;
      pending.delete(id);
      callback();
    },
  };
}

test("the default playback clock preserves the browser timer receiver", (t) => {
  const clock = fakeClock();
  t.mock.method(globalThis, "setTimeout", function (callback, delay) {
    if (this !== globalThis) throw new TypeError("Illegal invocation");
    return clock.schedule(callback, delay);
  });
  t.mock.method(globalThis, "clearTimeout", function (handle) {
    if (this !== globalThis) throw new TypeError("Illegal invocation");
    clock.cancel(handle);
  });

  for (const count of [2, 133]) {
    const playback = createObservationPlayback(count, count);
    playback.previous();
    playback.play();
    playback.pause();
    assert.deepEqual(playback.getSnapshot(), { index: 1, playing: false });
    assert.equal(clock.pending.size, 0);

    playback.play();
    clock.tick();
    assert.deepEqual(playback.getSnapshot(), { index: 0, playing: false });
    assert.equal(clock.pending.size, 0);

    playback.previous();
    playback.play();
    playback.next();
    assert.deepEqual(playback.getSnapshot(), { index: 0, playing: false });
    assert.equal(clock.pending.size, 0);
  }
});

test("Play starts from the selected observation, owns one timer, and stops at the newest", () => {
  const clock = fakeClock();
  const playback = createObservationPlayback(4, 4, clock);
  playback.select(2);
  playback.play();
  playback.play();
  assert.deepEqual(playback.getSnapshot(), { index: 2, playing: true });
  assert.equal(clock.pending.size, 1);
  clock.tick();
  assert.deepEqual(playback.getSnapshot(), { index: 1, playing: true });
  clock.tick();
  assert.deepEqual(playback.getSnapshot(), { index: 0, playing: false });
  playback.play();
  assert.equal(clock.pending.size, 0);
});

test("Pause, Next, Previous, and scrubbing share one selection and cancel pending ticks", () => {
  const clock = fakeClock();
  const playback = createObservationPlayback(4, 4, clock);
  const states = [];
  const unsubscribe = playback.subscribe(() => states.push(playback.getSnapshot()));
  playback.select(3);
  playback.play();
  const [queuedTick] = clock.pending.values();
  playback.pause();
  queuedTick();
  assert.deepEqual(playback.getSnapshot(), { index: 3, playing: false });

  playback.next();
  playback.previous();
  playback.play();
  playback.select(1);
  assert.deepEqual(states.map(({ index }) => index), [3, 3, 3, 2, 3, 3, 1]);
  assert.deepEqual(playback.getSnapshot(), { index: 1, playing: false });
  assert.equal(clock.pending.size, 0);
  unsubscribe();
});

test("empty, single, and undated observations never start automatic playback", () => {
  const clock = fakeClock();
  for (const count of [0, 1]) {
    const playback = createObservationPlayback(count, count, clock);
    playback.play();
    playback.next();
    playback.previous();
    assert.deepEqual(playback.getSnapshot(), { index: 0, playing: false });
  }
  const playback = createObservationPlayback(3, 2, clock);
  playback.select(2);
  playback.play();
  assert.deepEqual(playback.getSnapshot(), { index: 2, playing: false });
  playback.next();
  assert.deepEqual(playback.getSnapshot(), { index: 1, playing: false });
  assert.equal(clock.pending.size, 0);
});

test("cleanup when a history or filter changes invalidates a queued tick before the replacement starts", () => {
  const clock = fakeClock();
  const obsolete = createObservationPlayback(3, 3, clock);
  obsolete.select(2);
  obsolete.play();
  const [staleTick] = clock.pending.values();
  obsolete.pause();

  const replacement = createObservationPlayback(2, 2, clock);
  assert.deepEqual(replacement.getSnapshot(), { index: 0, playing: false });
  replacement.previous();
  replacement.play();
  staleTick();
  assert.deepEqual(obsolete.getSnapshot(), { index: 2, playing: false });
  assert.deepEqual(replacement.getSnapshot(), { index: 1, playing: true });
  assert.equal(clock.pending.size, 1);
  clock.tick();
  assert.deepEqual(replacement.getSnapshot(), { index: 0, playing: false });
});
