import React, { useMemo, useState } from "react";
import { formatObservationDate } from "../utils/temporalExplorer.js";
import { observationIndexForKey } from "../utils/temporalExplorerView.js";
import {
  archiveDate, archiveTrend, dayLabels, filterArchiveDays, measure, trendMetrics,
} from "./historicalBaselineView.js";

export default function HistoricalBaselineTrend({ days, period }) {
  const [from, setFrom] = useState(period.start);
  const [to, setTo] = useState(period.end);
  const [metric, setMetric] = useState("observation_count");
  const [statistic, setStatistic] = useState("mean");
  const [selectedDate, setSelectedDate] = useState("");
  const filtered = useMemo(() => filterArchiveDays(days, from, to), [days, from, to]);
  const trend = useMemo(() => filtered && archiveTrend(filtered, metric, statistic), [filtered, metric, statistic]);
  const countMetric = metric === "observation_count";
  const { label, unit } = trendMetrics[metric];
  const selected = trend?.plotted.find(({ day }) => day.date === selectedDate) ?? trend?.plotted[0];
  const baseline = trend?.upper == null ? 0 : Math.max(0, Math.min(1, -trend.lower / (trend.upper - trend.lower)));

  function selectDay(event, index) {
    const next = observationIndexForKey(event.key, index, trend.plotted.length);
    if (next === null) return;
    event.preventDefault();
    event.currentTarget.parentElement.children[next]?.focus();
  }

  return (
    <>
      <div className="baseline-controls">
        <div className="baseline-segmented" role="group" aria-label="Daily chart metric">
          {Object.entries(trendMetrics).map(([key, item]) => (
            <button key={key} type="button" aria-pressed={metric === key} onClick={() => setMetric(key)}>
              {item.label}{item.unit && " (" + item.unit + ")"}
            </button>
          ))}
        </div>
        {!countMetric && (
          <label>Daily statistic
            <select value={statistic} onChange={(event) => setStatistic(event.target.value)}>
              <option value="mean">Mean</option>
              <option value="median">Median</option>
              <option value="max">Maximum</option>
            </select>
          </label>
        )}
      </div>
      <div className="baseline-controls baseline-date-controls">
        <label>From (UTC)
          <input type="date" min={period.start} max={period.end} value={from} onChange={(event) => setFrom(event.target.value)} />
        </label>
        <label>Through (UTC)
          <input type="date" min={period.start} max={period.end} value={to} onChange={(event) => setTo(event.target.value)} />
        </label>
        <button type="button" onClick={() => { setFrom(period.start); setTo(period.end); }}>Full reference period</button>
      </div>

      {filtered === null ? (
        <p className="baseline-notice" role="status">Enter a valid UTC range with the start on or before the end.</p>
      ) : !selected ? (
        <p className="baseline-notice" role="status">The selected dates contain no daily archive records.</p>
      ) : (
        <>
          <div className="baseline-plot-header">
            <strong>{countMetric ? "Daily detections" : label + " · " + (statistic === "max" ? "Maximum" : statistic[0].toUpperCase() + statistic.slice(1))}</strong>
            <span>Tab to the chart and use arrow keys to inspect days.</span>
          </div>
          {trend.upper === null && <p className="baseline-notice" role="status">No values for this metric were reported for the selected dates.</p>}
          <div className="baseline-chart-frame">
            {trend.upper !== null && (
              <div className="baseline-chart-axis" aria-hidden="true">
                <span>{measure(trend.upper, unit)}</span>
                <span>{measure(trend.lower, unit)}</span>
              </div>
            )}
            <div className="baseline-chart-scroll">
              <div className="baseline-day-plot" role="group" aria-label="Daily archive observations"
                style={{ gridTemplateColumns: "repeat(" + trend.plotted.length + ", minmax(36px, 1fr))" }}>
                {trend.plotted.map(({ day, state, value }, index) => {
                  const active = day === selected.day;
                  const fraction = value === null ? null : (value - trend.lower) / (trend.upper - trend.lower);
                  const point = value === 0 || metric === "brightness_ti4";
                  const dateLabel = formatObservationDate(archiveDate(day.date));
                  const announcement = dateLabel + ". " + dayLabels[day.status] + ". " + label + " " + measure(value, unit);
                  return (
                    <button key={day.date} type="button" className="baseline-day" data-day-state={state}
                      aria-label={announcement} title={announcement}
                      aria-pressed={active} tabIndex={active ? 0 : -1}
                      onClick={() => setSelectedDate(day.date)} onFocus={() => setSelectedDate(day.date)}
                      onKeyDown={(event) => selectDay(event, index)}>
                      <span className="baseline-day-values" aria-hidden="true">
                        {fraction !== null && (point ? (
                          <span className="baseline-plot-point" style={{ bottom: fraction * 100 + "%" }} />
                        ) : (
                          <span className="baseline-plot-bar" style={{
                            bottom: Math.min(baseline, fraction) * 100 + "%",
                            height: Math.abs(fraction - baseline) * 100 + "%",
                          }} />
                        ))}
                      </span>
                      <span className={"baseline-day-state state-" + state} aria-hidden="true" />
                      <span aria-hidden="true">{day.date.slice(5)}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
          <div className="baseline-legend" aria-label="Chart legend">
            <span><i className="baseline-day-state state-zero" /> Reported zero</span>
            <span><i className="baseline-day-state state-empty" /> Confirmed empty</span>
            <span><i className="baseline-day-state state-unavailable" /> Day unavailable</span>
            <span><i className="baseline-day-state state-unrecorded" /> Metric unrecorded</span>
          </div>
          <div className="baseline-day-detail" role="status">
            <div>
              <strong>{formatObservationDate(archiveDate(selected.day.date))} UTC</strong>
              <span>{dayLabels[selected.day.status]}</span>
            </div>
            <dl className="baseline-metrics">
              <div><dt>Detections</dt><dd>{measure(selected.day.observation_count)}</dd></div>
              <div><dt>Mean brightness</dt><dd>{measure(selected.day.brightness_ti4?.mean, "K")}</dd></div>
              <div><dt>Peak brightness</dt><dd>{measure(selected.day.brightness_ti4?.max, "K")}</dd></div>
              <div><dt>Mean FRP</dt><dd>{measure(selected.day.frp?.mean, "MW")}</dd></div>
            </dl>
          </div>
          <dl className="baseline-metrics baseline-window-metrics">
            <div><dt>Detections in selected dates</dt><dd>{measure(trend.count)}</dd></div>
            <div><dt>Confirmed days</dt><dd>{trend.confirmed} of {filtered.length}</dd></div>
            <div><dt>Mean count per confirmed day</dt><dd>{trend.confirmed ? measure(trend.count / trend.confirmed, "per day") : "Unavailable"}</dd></div>
            <div><dt>Peak detection day</dt><dd>{trend.peak ? trend.peak.date + " · " + measure(trend.peak.observation_count) : trend.confirmed ? "No detections" : "Unavailable"}</dd></div>
          </dl>
        </>
      )}
    </>
  );
}
