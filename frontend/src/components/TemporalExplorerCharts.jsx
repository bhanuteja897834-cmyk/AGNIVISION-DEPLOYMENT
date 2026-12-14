import React, { memo, useEffect, useMemo, useRef, useState } from "react";
import { formatObservationDate, formatObservationDateTime, formatObservationTime } from "../utils/temporalExplorer.js";
import { observationIndexForKey, readTemporalNumber, temporalRiskColor } from "../utils/temporalExplorerView.js";
import {
  prepareTemporalChart, sampleTemporalSeries, temporalLinePath, temporalMetrics, temporalSeriesStats, temporalTimeFraction,
} from "../utils/temporalChartSeries.js";

const metrics = [
  { key: "brightness", title: "Brightness temperature", unit: "K", color: "#f59e0b",
    description: "VIIRS 375 m sensor brightness (T4, Kelvin)" },
  { key: "frp", title: "Fire radiative power", unit: "MW", color: "#ef4444",
    description: "Instantaneous radiative power (megawatts)" },
  { key: "risk", title: "Rule-based risk score", description: "Prototype heuristic, 0–100" },
];
const left = 52;
const right = 20;
const top = 16;

function formatMetric(value, unit) {
  if (value === null) return "Unavailable";
  return unit ? value + " " + unit : String(value);
}

function chartAxis(metric, stats) {
  if (metric.key === "risk") {
    return { min: 0, max: 100, ticks: [
      { value: 0, label: "0" }, { value: 30, label: "30 Mod", color: "#d97706" },
      { value: 60, label: "60 High", color: "#ea580c" }, { value: 80, label: "80 Crit", color: "#dc2626" },
    ] };
  }
  const min = metric.key === "brightness" ? Math.floor((stats?.min ?? 0) - 5) : Math.min(0, Math.floor(stats?.min ?? 0));
  const max = metric.key === "brightness" ? Math.ceil((stats?.max ?? 0) + 5) : Math.max(1, Math.ceil((stats?.max ?? 0) * 1.15));
  const midpoint = Math.round((min + max) / 2);
  return { min, max, ticks: Array.from(new Set([min, midpoint, max]), (value) =>
    ({ value, label: formatMetric(value, metric.unit) })) };
}

function acquisitionTicks(chart, width, x) {
  const { newest, oldest } = chart;
  if (newest === oldest) return [{ x: x({ timestamp: newest }), anchor: "middle", label: formatObservationDateTime(newest) }];
  const sameDay = formatObservationDate(newest) === formatObservationDate(oldest);
  const label = width >= 420 ? formatObservationDateTime : sameDay ? formatObservationTime : formatObservationDate;
  const ticks = [
    { x: x({ timestamp: newest }), anchor: "start", label: label(newest) },
    { x: x({ timestamp: oldest }), anchor: "end", label: label(oldest) },
  ];
  if (width >= 650) {
    const midpoint = Math.round((newest + oldest) / 2);
    if (midpoint !== newest && midpoint !== oldest) ticks.push({ x: x({ timestamp: midpoint }), anchor: "middle", label: label(midpoint) });
  }
  return ticks;
}

function Mark({ point, metric, x, y, baseline, dense, selected = false }) {
  const value = point[metric.key];
  const cx = x(point);
  const cy = value === null ? baseline + 9 : y(value);
  const color = metric.color ?? temporalRiskColor(point.riskLevel);
  const measure = metric.key === "risk"
    ? value === null ? "Risk score unavailable" : "Risk " + value + (point.riskLevel ? " (" + point.riskLevel + ")" : "")
    : formatMetric(value, metric.unit);
  return (
    <g className="chart-interactive-point" data-observation-index={point.index} data-source-index={point.sourceIndex}>
      {selected && <circle cx={cx} cy={cy} r={7} fill="none" stroke="var(--temporal-accent)"
        strokeWidth="2" pointerEvents="none" />}
      {value === null ? (
        <circle cx={cx} cy={cy} r={selected ? 4 : 2.5}
          className={selected ? "temporal-missing-marker selected" : "temporal-missing-marker"} />
      ) : metric.key === "risk" && !dense && value > 0 ? (
        <rect x={cx - 3} y={cy} width={6} height={baseline - cy} fill={color} rx={1} />
      ) : (
        <circle cx={cx} cy={cy} r={selected ? 4 : dense ? 2 : 3.5} fill={color} />
      )}
      <title>{"#" + (point.index + 1) + " · " + formatObservationDateTime(point.timestamp) + " · " + measure}</title>
    </g>
  );
}

const SeriesMarks = memo(function SeriesMarks({ points, metric, x, y, baseline, dense }) {
  // Dense plots use measured points only. Sparse connectors stop at gaps and ties.
  const path = metric.key !== "risk" && !dense ? temporalLinePath(points, metric.key, x, y) : "";
  return (
    <>
      {path && <path d={path} fill="none" stroke={metric.color} strokeWidth="1.5" />}
      {points.map((point) => (
        <Mark key={point.sourceIndex} point={point} metric={metric} x={x} y={y} baseline={baseline} dense={dense} />
      ))}
    </>
  );
});

function TemporalPlot({ chart, metric, width, selectedPoint, onSelectIndex }) {
  const height = metric.key === "risk" ? 132 : 180;
  const baseline = height - 39;
  const plotWidth = Math.max(1, width - left - right);
  const dense = chart.dated.length > plotWidth / 2;
  const stats = useMemo(() => temporalSeriesStats(chart.dated, metric.key), [chart, metric]);
  const points = useMemo(() => sampleTemporalSeries(chart, metric.key, plotWidth), [chart, metric, plotWidth]);
  const { min, max, ticks } = useMemo(() => chartAxis(metric, stats), [metric, stats]);
  const geometry = useMemo(() => ({
    x: (point) => left + plotWidth * temporalTimeFraction(point.timestamp, chart.newest, chart.oldest),
    y: (value) => baseline - (value - min) / (max - min) * (baseline - top),
  }), [chart, plotWidth, baseline, min, max]);
  const { x, y } = geometry;
  const timeTicks = useMemo(() => acquisitionTicks(chart, width, x), [chart, width, x]);
  const handleClick = (event) => {
    const mark = event.target.closest("[data-observation-index]");
    if (mark) onSelectIndex(Number(mark.dataset.observationIndex));
  };
  return (
    <>
      <svg className="time-series-svg" viewBox={"0 0 " + width + " " + height}
        width="100%" height={height} onClick={handleClick} aria-label={metric.title + " by UTC acquisition time"}>
        {stats && ticks.map(({ value, label, color }) => (
          <g key={value}>
            <line x1={left} y1={y(value)} x2={left + plotWidth} y2={y(value)} stroke="#334155" strokeDasharray="3 3" />
            <text x={left - 7} y={y(value) + 3} textAnchor="end" fill={color ?? "#94a3b8"} fontSize="10">{label}</text>
          </g>
        ))}
        {metric.unit && stats && (
          <line x1={left} y1={y(stats.average)} x2={left + plotWidth} y2={y(stats.average)}
            stroke={metric.color} strokeDasharray="4 4">
            <title>{"Mean of dated filtered measurements · " + formatMetric(Number(stats.average.toFixed(2)), metric.unit)}</title>
          </line>
        )}
        <line x1={left} y1={baseline} x2={left + plotWidth} y2={baseline} stroke="#334155" />
        {timeTicks.map((tick) => (
          <text key={tick.anchor} x={tick.x} y={height - 6} textAnchor={tick.anchor} fill="#94a3b8" fontSize="10">{tick.label}</text>
        ))}
        <SeriesMarks points={points} metric={metric} {...geometry} baseline={baseline} dense={dense} />
        {selectedPoint && <Mark point={selectedPoint} metric={metric} {...geometry} baseline={baseline} dense={dense} selected />}
      </svg>
      {!stats && <p className="chart-meta">No measurements reported for dated observations.</p>}
      {points.length < chart.dated.length && (
        <p className="chart-meta">Showing {points.length} of {chart.dated.length} dated observations. The timeline and ledger include all observations in this window.</p>
      )}
    </>
  );
}

export default memo(function TemporalExplorerCharts({ rows, selectedIndex, onSelectIndex, brightnessSummary, frpSummary }) {
  const chart = useMemo(() => prepareTemporalChart(rows), [rows]);
  const [width, setWidth] = useState(520);
  const plotRef = useRef(null);
  useEffect(() => {
    const element = plotRef.current;
    if (!element) return;
    const measure = (size) => { if (size > 72) setWidth(Math.round(size)); };
    measure(element.getBoundingClientRect().width);
    const observer = new ResizeObserver(([entry]) => measure(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const selected = rows[selectedIndex];
  const point = chart.byIndex.get(selectedIndex);
  const ties = point && chart.ties.get(point.timestamp);
  const undatedCount = rows.length - chart.dated.length;
  function handleKey(event) {
    const next = observationIndexForKey(event.key, selectedIndex, rows.length);
    if (next === null) return;
    event.preventDefault();
    if (next !== selectedIndex) onSelectIndex(next);
  }

  return (
    <section className="workspace-charts-col" aria-label="Observation charts">
      <div className="section-title-row">
        <div>
          <h3>Observation charts</h3>
          <span className="section-subtitle">Filtered observations, ordered newest first · UTC acquisition time</span>
        </div>
      </div>
      {undatedCount > 0 && (
        <p className="temporal-chart-note">
          Excluded from time plots due to missing acquisition time: {undatedCount}. Use the timeline or ledger to inspect these observations.
        </p>
      )}
      {chart.dated.length > 0 && <p className="temporal-chart-note">Open markers below the plot indicate unavailable measurements.</p>}
      {ties && (
        <label className="temporal-chart-ties">
          Observations at the selected UTC time
          <select value={selectedIndex} onChange={(event) => onSelectIndex(Number(event.target.value))}>
            {ties.map((entry) => <option key={entry.sourceIndex} value={entry.index}>Observation #{entry.index + 1}</option>)}
          </select>
        </label>
      )}
      {metrics.map((metric, index) => {
        const summary = metric.key === "brightness" ? brightnessSummary : frpSummary;
        return (
          <section key={metric.key} className="chart-panel" aria-label={metric.title}>
            <div className="chart-header">
              <div>
                <h4>{metric.title}</h4>
                <span className="chart-meta">{metric.description}</span>
              </div>
              {metric.unit && (
                <div className="chart-stat-tag">
                  <span>Whole event</span>
                  Avg {formatMetric(readTemporalNumber(summary?.avg), metric.unit)}
                  {" · "}Peak {formatMetric(readTemporalNumber(summary?.max), metric.unit)}
                </div>
              )}
            </div>
            <div ref={index === 0 ? plotRef : undefined} className="temporal-plot-control" role="group"
              aria-label={metric.title + " plot. Use Left or Right Arrow to select an observation."}
              tabIndex={rows.length > 1 ? 0 : undefined} onKeyDown={handleKey}>
              {chart.dated.length ? (
                <TemporalPlot chart={chart} metric={metric} width={width} selectedPoint={point} onSelectIndex={onSelectIndex} />
              ) : <p className="chart-empty">No dated observations to plot.</p>}
            </div>
            {selected && (
              <p className="temporal-plot-selection">
                Observation #{selectedIndex + 1} · {formatObservationDateTime(selected.timestamp)}
                {" · "}{formatMetric(temporalMetrics[metric.key](selected.observation), metric.unit)}
                {!point && " · Excluded from time plot"}
              </p>
            )}
          </section>
        );
      })}
    </section>
  );
});
