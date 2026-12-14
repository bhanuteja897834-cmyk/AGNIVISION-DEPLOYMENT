import React, { useState } from "react";
import "./HistoryView.css";
import BaselineUnavailable from "./BaselineUnavailable.js";
import DashboardIcon from "./DashboardIcon.jsx";
import HistoricalBaselineTrend from "./HistoricalBaselineTrend.jsx";
import HistoricalBaselineGrid from "./HistoricalBaselineGrid.jsx";
import { normalizeTemporalEventId, temporalCatalogOptions } from "../api/temporalExplorer.js";
import { useTemporalCatalog } from "../hooks/useTemporalExplorerData.js";
import { archivePeriod, measure, signedMeasure, useBaselineRead } from "./historicalBaselineView.js";

const apiBase = import.meta.env?.VITE_API_BASE || "";
const interpretations = {
  WITHIN_BASELINE: "Within reference range",
  ELEVATED: "Elevated above reference",
  HIGHLY_ELEVATED: "Highly elevated above reference",
  BELOW_BASELINE: "Below reference",
  INSUFFICIENT_BASELINE: "Insufficient reference data",
};

function ReadState({ request, label }) {
  if (request.status === "loading") return <p className="baseline-notice" role="status">Loading {label}.</p>;
  if (request.status !== "error" && request.status !== "unavailable") return null;
  return (
    <div className="baseline-notice" role="status">
      <strong>{label.charAt(0).toUpperCase() + label.slice(1)} unavailable</strong>
      <p>{request.reason}</p>
      <button type="button" onClick={request.retry}>Retry</button>
    </div>
  );
}

function ArchiveOverview({ summary, grid }) {
  const { statistics, quality, dataset, dataset_type: type, period } = summary;
  const region = summary.monitoring_region ?? grid?.monitoring_region;
  return (
    <section className="baseline-overview" aria-labelledby="baseline-period">
      <div className="baseline-source">
        <span className="baseline-chip">{statistics.observation_count === 0 ? "No detections in confirmed data" : "Archive available"}</span>
        <h2 id="baseline-period">{archivePeriod(period)}</h2>
        <p>{region?.name ?? "Reference region unavailable"}</p>
        {region && <p className="baseline-coordinates">{region.west}° to {region.east}° longitude · {region.south}° to {region.north}° latitude</p>}
        <p className="baseline-muted">{dataset}{type && " · " + type}</p>
      </div>
      <dl className="baseline-metrics baseline-overview-metrics">
        <div><dt>Archived detections</dt><dd>{measure(statistics.observation_count)}</dd></div>
        <div><dt>Confirmed archive days</dt><dd>{measure(quality?.valid_days)}{Number.isFinite(period.requested_days) && " of " + period.requested_days}</dd></div>
        <div><dt>Regional mean brightness</dt><dd>{measure(statistics.brightness_ti4?.mean, "K")}</dd></div>
        <div><dt>Regional mean FRP</dt><dd>{measure(statistics.frp?.mean, "MW")}</dd></div>
      </dl>
      <details className="baseline-archive-details">
        <summary>Archive statistics and coverage</summary>
        <dl className="baseline-metrics">
          <div><dt>Days with detections</dt><dd>{measure(quality?.days_with_observations)}</dd></div>
          <div><dt>Confirmed empty days</dt><dd>{measure(quality?.zero_observation_days)}</dd></div>
          <div><dt>Unavailable days</dt><dd>{measure(quality?.unavailable_days)}</dd></div>
          <div><dt>Records discarded during validation</dt><dd>{measure(quality?.discarded_observation_count)}</dd></div>
          <div><dt>Median brightness</dt><dd>{measure(statistics.brightness_ti4?.median, "K")}</dd></div>
          <div><dt>Maximum brightness</dt><dd>{measure(statistics.brightness_ti4?.max, "K")}</dd></div>
          <div><dt>Median FRP</dt><dd>{measure(statistics.frp?.median, "MW")}</dd></div>
          <div><dt>Maximum FRP</dt><dd>{measure(statistics.frp?.max, "MW")}</dd></div>
        </dl>
      </details>
    </section>
  );
}

function EventCatalog({ eventId, catalog, onSelectEvent }) {
  const [input, setInput] = useState("");
  const options = temporalCatalogOptions(catalog.events, eventId);
  const listFailed = ["network-error", "invalid-response", "http-error"].includes(catalog.status);
  return (
    <>
      <div className="baseline-controls baseline-event-controls">
        <label>Event catalog
          <select value={eventId} onChange={(event) => onSelectEvent(event.target.value)}>
            <option value="">Select an event</option>
            {options.map((event) => <option key={event.event_id} value={event.event_id}>
              {event.event_id}{event.outsidePage ? " (selected)" : event.state ? " · " + event.state : ""}
            </option>)}
          </select>
        </label>
        <div className="baseline-pagination" aria-label="Event catalog pagination">
          <button type="button" disabled={catalog.status === "loading" || catalog.page <= 1}
            onClick={catalog.previousPage}>Previous</button>
          <span>Page {catalog.page}{catalog.totalPages != null && " of " + catalog.totalPages}</span>
          <button type="button" disabled={catalog.status === "loading" || catalog.page >= (catalog.totalPages ?? 1)}
            onClick={catalog.nextPage}>Next</button>
        </div>
        <form className="baseline-event-search" onSubmit={(event) => {
          event.preventDefault();
          const id = normalizeTemporalEventId(input);
          if (id) { onSelectEvent(id); setInput(""); }
        }}>
          <label>Event ID
            <input type="search" value={input} placeholder="EVT-000029" autoComplete="off" spellCheck={false}
              onChange={(event) => setInput(event.target.value)} />
          </label>
          <button type="submit" disabled={!input.trim()}>Compare</button>
        </form>
      </div>
      {catalog.status === "loading" && <p className="baseline-muted" role="status">Loading event catalog.</p>}
      {catalog.status === "empty" && <p className="baseline-muted" role="status">No events listed on this catalog page.</p>}
      {listFailed && <p className="baseline-notice" role="status">The event catalog could not be loaded. You can still enter an event ID.{" "}
        <button type="button" onClick={catalog.retry}>Retry catalog</button>
      </p>}
    </>
  );
}

function CurrentEventMetrics({ data }) {
  return <dl className="baseline-metrics">
    <div><dt>Event detections</dt><dd>{measure(data.observation_count)}</dd></div>
    <div><dt>Event observation days</dt><dd>{measure(data.observation_days)}</dd></div>
    <div><dt>Event mean brightness</dt><dd>{measure(data.mean_brightness, "K")}</dd></div>
    <div><dt>Event mean FRP</dt><dd>{measure(data.mean_frp, "MW")}</dd></div>
  </dl>;
}

function Comparison({ anomaly, eventId, grid, onLocate }) {
  const event = anomaly.current_metrics;
  const reference = anomaly.baseline_metrics;
  const changes = anomaly.comparisons;
  const deviations = anomaly.standardized_deviation;
  const rows = [
    ["Mean brightness", event.mean_brightness, reference.mean_brightness, changes.brightness_difference,
      changes.brightness_percent_difference, deviations?.brightness_z_score, "K"],
    ["Mean FRP", event.mean_frp, reference.mean_frp, changes.frp_difference,
      changes.frp_percent_difference, deviations?.frp_z_score, "MW"],
  ];
  const eventCell = anomaly.grid_cell?.cell_id;
  const canLocate = grid?.cells.some((cell) => cell.cell_id === eventCell);
  return (
    <div className="baseline-comparison">
      <div className="baseline-comparison-head">
        <div>
          <strong>{eventId}</strong>
          <p>{anomaly.is_fallback ? "Regional fallback reference" : anomaly.baseline_scope === "0.1_degree_spatial_grid"
            ? "Local grid reference" : "Historical reference"}{anomaly.baseline_source && " · " + anomaly.baseline_source}</p>
        </div>
        <span className="baseline-chip" data-interpretation={anomaly.interpretation}>
          {interpretations[anomaly.interpretation] ?? anomaly.interpretation}
        </span>
      </div>
      {anomaly.interpretation_summary && <p>{anomaly.interpretation_summary}</p>}
      {anomaly.is_fallback && anomaly.fallback_reason && <p className="baseline-notice">{anomaly.fallback_reason}</p>}
      <dl className="baseline-metrics baseline-comparison-coverage">
        <div><dt>Reference period</dt><dd>{archivePeriod(anomaly.historical_reference_period)}</dd></div>
        <div><dt>Event’s grid cell</dt><dd>{eventCell || "Unavailable"}{canLocate && (
          <a className="baseline-inline-link" href="#baseline-grid" onClick={() => onLocate(eventCell)}>Inspect cell</a>
        )}</dd></div>
        <div><dt>Event observation days</dt><dd>{measure(event.observation_days)}</dd></div>
        <div><dt>Detection count ratio</dt><dd>{measure(changes.observation_activity_ratio, "×")}</dd></div>
      </dl>
      <div className="baseline-table-scroll" role="region" aria-label="Event and reference comparison" tabIndex={0}>
        <table className="baseline-table">
          <thead><tr><th scope="col">Measurement</th><th scope="col">Selected event</th><th scope="col">Reference</th>
            <th scope="col">Difference</th><th scope="col">Relative change</th><th scope="col">z-score</th></tr></thead>
          <tbody>
            {rows.map(([label, current, base, delta, percent, z, unit]) => <tr key={label}>
              <th scope="row">{label}</th>
              <td>{measure(current, unit)}</td><td>{measure(base, unit)}</td>
              <td>{signedMeasure(delta, unit)}</td><td>{signedMeasure(percent, "%")}</td>
              <td>{signedMeasure(z)}</td>
            </tr>)}
            <tr><th scope="row">Detections</th><td>{measure(event.observation_count)}</td>
              <td>{measure(reference.observation_count)}</td><td colSpan={3}>Count ratio shown above</td>
            </tr>
          </tbody>
        </table>
      </div>
      {deviations?.note && <p className="baseline-muted">{deviations.note}</p>}
      <p className="baseline-muted">The detection ratio compares reported counts over the event and reference windows. The server supplies the differences and z-scores.</p>
    </div>
  );
}

export default function HistoryView({
  initialEventId, dataMode = "india", onSelectEvent, onOpenTemporal, onOpenEvaluation,
}) {
  const [revision, setRevision] = useState(0);
  const [gridQuery, setGridQuery] = useState("");
  const [inspectedCell, setInspectedCell] = useState(null);
  const eventId = normalizeTemporalEventId(initialEventId);
  const catalog = useTemporalCatalog(dataMode);
  const query = new URLSearchParams({ mode: dataMode });
  const archive = apiBase + "/historical-baseline/";
  const summary = useBaselineRead(archive + "summary?" + query, "summary", revision);
  const ready = summary.status === "ready";
  const daily = useBaselineRead(ready ? archive + "daily?" + query : null, "daily", revision);
  const grid = useBaselineRead(ready ? archive + "grid?" + query : null, "grid", revision);
  const comparison = useBaselineRead(ready && eventId
    ? apiBase + "/events/" + encodeURIComponent(eventId) + "/anomaly?" + query : null, "anomaly", revision, eventId);

  function reloadArchive() {
    setRevision((previous) => previous + 1);
  }

  function locateCell(cellId) {
    setInspectedCell({ mode: dataMode, cellId });
    setGridQuery(cellId);
  }

  return (
    <main className="baseline-workspace" aria-labelledby="baseline-title">
      <header className="baseline-header">
        <div className="baseline-heading">
          <span className="baseline-symbol"><DashboardIcon name="history" size={24} /></span>
          <div>
            <h1 id="baseline-title">Historical Baseline</h1>
            <p>Explore archived satellite detections and compare an event with its historical reference.</p>
          </div>
        </div>
        <button type="button" disabled={summary.status === "loading"} onClick={reloadArchive}>
          <DashboardIcon name="refresh" size={16} /> Reload archive
        </button>
      </header>

      <nav className="baseline-nav" aria-label="Historical Baseline sections">
        {ready && <a href="#baseline-trends"><DashboardIcon name="activity" /> Daily trends</a>}
        <a href="#baseline-comparison"><DashboardIcon name="radar" /> Event comparison</a>
        {ready && <a href="#baseline-grid"><DashboardIcon name="layers" /> Spatial grid</a>}
        <a href="#baseline-methods"><DashboardIcon name="satellite" /> Provenance</a>
      </nav>

      {summary.status === "loading" && <p className="baseline-notice" role="status">Loading the archive summary.</p>}
      {(summary.status === "error" || summary.status === "unavailable") && (
        <BaselineUnavailable className="baseline-notice" reason={summary.reason}>
          <button type="button" onClick={reloadArchive}>Retry archive</button>
        </BaselineUnavailable>
      )}
      {ready && <ArchiveOverview summary={summary.data} grid={grid.data} />}

      {ready && <section id="baseline-trends" className="baseline-panel" aria-labelledby="baseline-trend-title" tabIndex={-1}>
        <h2 id="baseline-trend-title">Daily trends</h2>
        <p>Inspect reported measurements and archive coverage for each UTC day.</p>
        {daily.status === "ready"
          ? <HistoricalBaselineTrend days={daily.data.days} period={summary.data.period} />
          : <ReadState request={daily} label="daily archive" />}
      </section>}

      <section id="baseline-comparison" className="baseline-panel" aria-labelledby="baseline-comparison-title" tabIndex={-1}>
        <h2 id="baseline-comparison-title">Event comparison</h2>
        <p>Compare a persistent event with the historical measurements available for its location.</p>
        <EventCatalog eventId={eventId} catalog={catalog} onSelectEvent={onSelectEvent} />
        {!eventId && <p className="baseline-notice">Select an event from the catalog or enter its ID.</p>}
        {eventId && !ready && <p className="baseline-notice">The comparison requires a confirmed archive summary.</p>}
        {comparison.status !== "ready" && <ReadState request={comparison} label="event comparison" />}
        {comparison.status === "unavailable" && comparison.data.current_metrics && (
          <div className="baseline-event-only"><strong>Reported event measurements</strong>
            <CurrentEventMetrics data={comparison.data.current_metrics} />
          </div>
        )}
        {comparison.status === "ready" && <Comparison anomaly={comparison.data} eventId={eventId} grid={grid.data} onLocate={locateCell} />}
        {eventId && <div className="baseline-actions" aria-label="Open selected event">
          {onOpenEvaluation && <button type="button" onClick={() => onOpenEvaluation(eventId)}>Open Event Evaluation</button>}
          {onOpenTemporal && <button type="button" onClick={() => onOpenTemporal(eventId)}>Open Temporal Explorer</button>}
        </div>}
      </section>

      {ready && <section id="baseline-grid" className="baseline-panel" aria-labelledby="baseline-grid-title" tabIndex={-1}>
        <h2 id="baseline-grid-title">Spatial grid</h2>
        <p>Browse cells with archived detections{Number.isFinite(grid.data?.grid_resolution_deg)
          ? " at " + grid.data.grid_resolution_deg + "° resolution." : "."}</p>
        {grid.status === "ready" ? (
          <HistoricalBaselineGrid grid={grid.data} query={gridQuery} onChangeQuery={setGridQuery}
            inspectedId={inspectedCell?.mode === dataMode ? inspectedCell.cellId : null}
            onInspect={(cellId) => setInspectedCell({ mode: dataMode, cellId })}
            eventCellId={comparison.data?.grid_cell?.cell_id} />
        ) : <ReadState request={grid} label="spatial grid" />}
      </section>}

      <section id="baseline-methods" className="baseline-panel baseline-methods" aria-labelledby="baseline-method-title" tabIndex={-1}>
        <h2 id="baseline-method-title">Provenance and interpretation</h2>
        <ul>
          <li>The reference uses NASA FIRMS Standard Processing archive data. Coverage and dates are reported by the archive service.</li>
          <li>Confirmed empty days count as zero detections. Unavailable days and unreported thermal measurements remain missing.</li>
          <li>The server computes event comparisons using observed measurements and a local cell or documented regional fallback.</li>
          <li>Historical departures provide context for satellite detections. Establishing the physical source requires independent evidence.</li>
        </ul>
      </section>
    </main>
  );
}
