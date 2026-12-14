import React, { useEffect, useState } from "react";
import MetricCard from "./MetricCard";
import DashboardIcon from "./DashboardIcon";
import CategorySummaryStrip from "./CategorySummaryStrip";
import ThermalOverview from "./ThermalOverview";
import RiskDistribution from "./RiskDistribution";
import EventGrowth from "./EventGrowth";
import StateActivity from "./StateActivity";
import EmbeddedMapOverview from "./EmbeddedMapOverview";
import RecentNotifications from "./RecentNotifications";
import ThermalEventTable from "./ThermalEventTable";
import VerificationSummary from "./VerificationSummary";
import DataSources from "./DataSources";
import { fetchFIRMSStats, fetchFIRMSSyncStatus } from "../api/firmsApi.js";
import { calculateDateRange, formatDisplayDate } from "../utils/dateUtils.js";
import { describeMonitoring } from "../utils/dashboardMonitoring.js";
import { unverifiedEventCount } from "../hooks/useObservationFeed.js";

const API_BASE = import.meta.env.VITE_API_BASE || "";
const presets = [["TODAY", "Today"], ["3D", "3 days"], ["7D", "7 days"], ["10D", "10 days"], ["30D", "30 days"]];
const pending = { phase: "loading" };
const numberFormat = new Intl.NumberFormat("en-IN");

function DateRangeSelector({ range, onChange, demo }) {
  const [draft, setDraft] = useState(range);
  useEffect(() => {
    setDraft({ startDate: range.startDate, endDate: range.endDate });
  }, [range.startDate, range.endDate, range.preset]);

  const invalid = draft.startDate && draft.endDate && draft.startDate > draft.endDate;
  function editDate(field, value) {
    const next = { ...draft, [field]: value };
    setDraft(next);
    if (next.startDate && next.endDate && next.startDate <= next.endDate) {
      onChange({ ...next, preset: "CUSTOM" });
    }
  }

  return (
    <section className="dashboard-window" aria-labelledby="observation-window">
      <div className="window-heading"><DashboardIcon name="calendar" size={17} /><h2 id="observation-window">Observation window</h2></div>
      <div className="dashboard-presets" role="group" aria-label="Date range presets">
        {presets.map(([key, label]) => (
          <button key={key} type="button" aria-pressed={range.preset === key} onClick={() => {
            const next = calculateDateRange(key);
            setDraft(next);
            onChange(next);
          }}>{label}</button>
        ))}
      </div>
      <div className="dashboard-dates">
        <label>From<input type="date" name="observation-start" value={draft.startDate} aria-label="Start date" aria-invalid={Boolean(invalid)} onChange={(event) => editDate("startDate", event.target.value)} /></label>
        <label>To<input type="date" name="observation-end" value={draft.endDate} aria-label="End date" aria-invalid={Boolean(invalid)} onChange={(event) => editDate("endDate", event.target.value)} /></label>
      </div>
      {invalid && <p className="dashboard-date-note" role="alert">Choose an end date on or after the start date.</p>}
      {demo && <p className="dashboard-date-note">Demo observations use a fixed archive. The date window still applies to All-India clusters.</p>}
    </section>
  );
}

function useMonitoring() {
  const [sync, setSync] = useState(pending);
  const [stats, setStats] = useState(pending);

  useEffect(() => {
    let controller;
    function refresh() {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      function load(request, update) {
        request({ signal }).then(
          (data) => { if (!signal.aborted) update({ phase: "done", data }); },
          () => { if (!signal.aborted) update({ phase: "error" }); }
        );
      }
      load(fetchFIRMSSyncStatus, setSync);
      load(fetchFIRMSStats, setStats);
    }
    refresh();
    const timer = setInterval(refresh, 25000);
    return () => {
      clearInterval(timer);
      controller?.abort();
    };
  }, []);

  return describeMonitoring(sync, stats);
}

function useClusterCount(start, end) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const query = new URLSearchParams({ start_date: start, end_date: end });
        const response = await fetch(API_BASE + "/api/v1/hotspots/clusters?" + query, { signal: controller.signal });
        if (!response.ok) throw new Error("Clusters unavailable");
        const data = await response.json();
        if (!Array.isArray(data?.clusters)) throw new Error("Unexpected cluster response");
        if (!controller.signal.aborted) setResult({ start, end, count: data.clusters.length });
      } catch {
        if (!controller.signal.aborted) setResult({ start, end, count: null });
      }
    }
    load();
    return () => controller.abort();
  }, [start, end]);
  return result?.start === start && result?.end === end ? result.count : undefined;
}

function MonitoringStatus({ monitoring }) {
  const { label, tone, date, count, scheduler, lastSuccess, nextSync, statsLabel, freshness } = monitoring;
  return (
    <section className="dashboard-monitor" aria-label="NASA FIRMS monitoring">
      <div className="dashboard-monitor-title">
        <span className="dashboard-monitor-icon"><DashboardIcon name="satellite" size={19} /></span>
        <div><h2>NASA FIRMS</h2><span>All-India stored observations</span></div>
      </div>
      <div className="dashboard-status" data-tone={tone} aria-live="polite">{label}</div>
      <dl className="dashboard-monitor-values">
        <div><dt>Latest stored date</dt><dd>{date ? formatDisplayDate(date) : statsLabel}{date && count != null && <small> · {numberFormat.format(count)} obs.</small>}</dd></div>
        <div><dt>Scheduler</dt><dd>{scheduler}</dd></div>
        <div><dt>Last successful sync</dt><dd>{lastSuccess}</dd><dd className="dashboard-freshness" data-stale={freshness === "Stale"}>Freshness: {freshness.toLowerCase()}</dd></div>
        <div><dt>Next scheduled sync</dt><dd>{nextSync}</dd></div>
      </dl>
    </section>
  );
}

function Metric({ title, count, icon, note, badge, badgeType }) {
  return (
    <MetricCard title={title} icon={<DashboardIcon name={icon} size={19} />}
      value={count === undefined ? "…" : count === null ? "—" : numberFormat.format(count)}
      subtext={count === undefined ? "Loading" : count === null ? "Unavailable" : note}
      badge={count != null ? badge : undefined} badgeType={badgeType} />
  );
}

export default function Dashboard({
  fires, loading, error, verifiedEvents, loadingVerified, verificationUnavailable,
  onSelectObservation, onInspectCoordinates, selectedFire, dateRange, setDateRange,
  dataMode, observationTotal, onRetryObservations, onOpenMap
}) {
  const monitoring = useMonitoring();
  const clusters = useClusterCount(dateRange.startDate, dateRange.endDate);
  const demo = dataMode === "eastern_india";
  const observations = loading ? undefined : error ? null : fires.length;
  const verified = loadingVerified ? undefined : verificationUnavailable ? null : verifiedEvents.length;
  const pendingVerification = observations === undefined || verified === undefined ? undefined
    : observations === null || verified === null ? null : unverifiedEventCount(fires, verifiedEvents);
  const assessed = fires.filter((fire) => ["low", "moderate", "high", "critical"].includes(String(fire.risk_level).toLowerCase()));
  const highRisk = observations == null ? observations : observations > 0 && assessed.length === 0 ? null :
    assessed.filter((fire) => ["high", "critical"].includes(String(fire.risk_level).toLowerCase())).length;
  const confirmed = verifiedEvents.filter((record) => record?.label && String(record.label).toUpperCase() !== "UNKNOWN").length;
  const latest = monitoring.date;
  const canSelectLatest = latest && !demo && (latest < dateRange.startDate || latest > dateRange.endDate);
  const selectLatest = canSelectLatest
    ? () => setDateRange({ startDate: latest, endDate: latest, preset: "CUSTOM" })
    : undefined;
  const verificationData = verified != null ? verifiedEvents : [];

  return (
    <main id="dashboard-main" className="intelligence-dashboard">
      <div className="dashboard-heading">
        <div>
          <div className="dashboard-context"><DashboardIcon name="globe" size={15} />{demo ? "Eastern India demo" : "India monitoring"}</div>
          <h1>Satellite intelligence</h1>
          <p>Thermal detections, spatial activity and event verification.</p>
        </div>
        <button type="button" className="dashboard-button primary" onClick={onOpenMap}>
          <DashboardIcon name="map" /> Open Geo Map <DashboardIcon name="arrow" size={16} />
        </button>
      </div>

      <DateRangeSelector range={dateRange} onChange={setDateRange} demo={demo} />
      <MonitoringStatus monitoring={monitoring} />

      <section className="dashboard-metrics" aria-label="Observation and verification metrics">
        <Metric title="Thermal observations" count={observations == null ? observations : observationTotal ?? observations} icon="activity"
          note={demo ? "Fixed demo archive" : "Selected date window"} />
        <Metric title="Spatial clusters" count={clusters} icon="layers" note="All-India · up to 10,000 observations per window" />
        <Metric title="High-risk detections" count={highRisk} icon="risk" note="Among loaded observations with a risk rating"
          badge={assessed.length > 0 ? Math.round(highRisk * 100 / assessed.length) + "%" : undefined} badgeType="danger" />
        <Metric title="Pending verification" count={pendingVerification} icon="clock" note="Persistent events linked to loaded observations" />
        <Metric title="Verified events" count={verified} icon="verify" note={confirmed + " confirmed in public registry"} />
      </section>

      {loading && <div className="dashboard-feedback" role="status"><span className="dashboard-spinner" /> Loading observations for the selected window…</div>}
      {!loading && error && <div className="dashboard-feedback warning" role="status"><DashboardIcon name="risk" /><span><strong>Observations unavailable</strong> {error === "Failed to fetch" ? "Could not reach the data service." : error}</span><button type="button" className="dashboard-button" onClick={onRetryObservations}>Retry observations</button></div>}
      {observations != null && observationTotal > observations && (
        <p className="dashboard-feedback" role="status">
          Showing {numberFormat.format(observations)} of {numberFormat.format(observationTotal)} observations. The map and observation analytics use up to 10,000 records per window.
        </p>
      )}
      {observations === 0 && <div className="dashboard-feedback"><DashboardIcon name="activity" /><span><strong>No observations returned</strong> for this {demo ? "demo archive" : "date window"}.</span>{selectLatest && <button type="button" className="dashboard-button" onClick={selectLatest}>View {formatDisplayDate(latest)} <DashboardIcon name="arrow" size={14} /></button>}</div>}

      <section className="dashboard-workspace" aria-label="Monitoring workspace">
        <EmbeddedMapOverview fires={observations != null ? fires : []} loading={loading} unavailable={Boolean(error)}
          demo={demo} onOpenMap={onOpenMap} onSelectObservation={onSelectObservation} />
        <RecentNotifications fires={observations != null ? fires : []} verifiedEvents={verificationData}
          loading={loading} unavailable={Boolean(error)} onInspectObservation={onSelectObservation} />
      </section>

      {observations != null && (
        <>
          <section className="dashboard-section" aria-label="Thermal observation queue">
            <ThermalEventTable fires={fires} onSelectObservation={onSelectObservation} selectedFire={selectedFire} />
          </section>
          <section className="dashboard-section" aria-labelledby="dashboard-analysis">
            <div className="dashboard-section-heading"><h2 id="dashboard-analysis">Observation analytics</h2><span>{demo ? "Demo archive" : "Loaded observations · up to 10,000 per window"}</span></div>
            <CategorySummaryStrip fires={fires} verifiedEvents={verifiedEvents} verificationAvailable={verified != null} />
            <div className="dashboard-analytics">
              <ThermalOverview fires={fires} demo={demo} />
              <RiskDistribution fires={fires} />
              <EventGrowth key={demo ? dataMode : `${dataMode}:${dateRange.startDate}:${dateRange.endDate}`} fires={fires} />
              <StateActivity fires={fires} />
            </div>
          </section>
        </>
      )}

      <section className="dashboard-section" aria-label="Verification and data sources">
        {verificationUnavailable && !loadingVerified
          ? <div className="dashboard-feedback warning" role="status">The public verification summary is currently unavailable.</div>
          : <VerificationSummary verifiedEvents={verifiedEvents} loading={loadingVerified} onInspectCoordinates={onInspectCoordinates} />}
        <DataSources monitoring={monitoring} />
      </section>
    </main>
  );
}
