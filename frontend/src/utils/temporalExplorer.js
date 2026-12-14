const dayMs = 86_400_000;
const relativeDays = { "24h": 1, "3d": 3, "7d": 7 };
const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function utcDayStart(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const timestamp = Date.parse(value + "T00:00:00Z");
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value ? timestamp : null;
}

function explicitTimestamp(value) {
  if (typeof value !== "string") return null;
  const fields = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?(Z|([+-])(\d{2})(?::?(\d{2}))?)$/i.exec(value.trim());
  if (!fields) return null;
  const [, date, hours, minutes, seconds = "00", fraction = "", , sign, offsetHours = "00", offsetMinutes = "00"] = fields;
  const day = utcDayStart(date);
  if (day === null || +hours > 23 || +minutes > 59 || +seconds > 59 ||
      +offsetHours > 23 || +offsetMinutes > 59) return null;

  const offset = (sign === "-" ? -1 : 1) * (+offsetHours * 60 + +offsetMinutes);
  return day + ((+hours * 60 + +minutes - offset) * 60 + +seconds) * 1000 +
    Number(fraction.slice(0, 3).padEnd(3, "0"));
}

export function observationTimestamp(observation) {
  const explicit = explicitTimestamp(observation.acquisition_datetime);
  if (explicit !== null) return explicit;

  // The independent FIRMS date/time pair is defined in UTC. A naive ISO string is not.
  const date = observation.acq_date;
  const day = utcDayStart(typeof date === "string" ? date.trim() : date);
  const time = observation.acq_time;
  if (day === null || (typeof time !== "string" && !Number.isInteger(time))) return null;
  const digits = String(time).trim();
  if (!/^\d{1,4}$/.test(digits)) return null;
  const padded = digits.padStart(4, "0");
  const hours = Number(padded.slice(0, 2));
  const minutes = Number(padded.slice(2));
  return hours <= 23 && minutes <= 59 ? day + (hours * 60 + minutes) * 60_000 : null;
}

export function normalizeObservationTimeline(observations) {
  const rows = observations.map((observation, sourceIndex) => ({
    observation,
    timestamp: observationTimestamp(observation),
    identity: String(observation.observation_id ?? observation.id ?? observation.raw_hash ?? ""),
    sourceIndex,
  }));
  rows.sort((a, b) => {
    if (a.timestamp !== b.timestamp) {
      if (a.timestamp === null) return 1;
      if (b.timestamp === null) return -1;
      return b.timestamp - a.timestamp;
    }
    if (a.identity < b.identity) return -1;
    if (a.identity > b.identity) return 1;
    return a.sourceIndex - b.sourceIndex;
  });
  const firstUndated = rows.findIndex((row) => row.timestamp === null);
  const datedCount = firstUndated === -1 ? rows.length : firstUndated;
  return {
    rows,
    datedCount,
    earliest: datedCount ? rows[datedCount - 1].timestamp : null,
    latest: datedCount ? rows[0].timestamp : null,
  };
}

export function observationWindow(preset, earliest, latest, from = "", to = "") {
  if (preset === "all" || (preset === "custom" && !from && !to)) {
    return { from: earliest, to: latest, showAll: true };
  }
  if (preset === "custom") {
    const fromDay = from ? utcDayStart(from) : null;
    const toDay = to ? utcDayStart(to) : null;
    const invalid = Boolean((from && fromDay === null) || (to && toDay === null) ||
      (fromDay !== null && toDay !== null && fromDay > toDay));
    return {
      from: fromDay ?? earliest,
      to: toDay === null ? latest : toDay + dayMs - 1,
      invalid,
    };
  }
  return { from: latest === null ? null : latest - dayMs * relativeDays[preset], to: latest };
}

export function filterObservationTimeline(rows, window) {
  if (window.showAll) return rows;
  if (window.invalid) return [];
  return rows.filter(({ timestamp }) => timestamp !== null &&
    (window.from === null || timestamp >= window.from) &&
    (window.to === null || timestamp <= window.to));
}

export function formatObservationDate(timestamp) {
  if (timestamp == null) return "Unavailable";
  const date = new Date(timestamp);
  return `${months[date.getUTCMonth()]} ${date.getUTCDate()}, ${date.getUTCFullYear()}`;
}

export function formatObservationTime(timestamp) {
  if (timestamp == null) return "Unavailable";
  const clock = new Date(timestamp).toISOString().slice(11, 23);
  const precision = clock.endsWith(".000") ? (clock.slice(6, 8) === "00" ? 5 : 8) : 12;
  return clock.slice(0, precision) + " UTC";
}

export function formatObservationDateTime(timestamp) {
  return timestamp == null ? "Unavailable" :
    `${formatObservationDate(timestamp)} · ${formatObservationTime(timestamp)}`;
}

export function observationAcquisitionLabels(observation) {
  const timestamp = observationTimestamp(observation);
  return {
    date: formatObservationDate(timestamp ?? utcDayStart(observation.acq_date)),
    time: formatObservationTime(timestamp),
  };
}
