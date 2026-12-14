import React, { useMemo, useState } from "react";
import { gridPageSize, measure, searchArchiveGrid } from "./historicalBaselineView.js";

function coordinates(lat, lon) {
  return Number.isFinite(lat) && Number.isFinite(lon) ? lat.toFixed(3) + "°, " + lon.toFixed(3) + "°" : "Unavailable";
}

export default function HistoricalBaselineGrid({ grid, query, onChangeQuery, inspectedId, onInspect, eventCellId }) {
  const [sort, setSort] = useState("observation_count");
  const [page, setPage] = useState(1);
  const matches = useMemo(() => searchArchiveGrid(grid.cells, query, sort), [grid.cells, query, sort]);
  const pages = Math.max(1, Math.ceil(matches.length / gridPageSize));
  const current = Math.min(page, pages);
  const rows = matches.slice((current - 1) * gridPageSize, current * gridPageSize);
  const inspected = grid.cells.find(({ cell_id }) => cell_id === inspectedId);

  if (!grid.cells.length) return <p className="baseline-notice" role="status">No grid cells contain detections in this reference period.</p>;
  return (
    <>
      <div className="baseline-controls">
        <label className="baseline-search">Search populated cells
          <input type="search" value={query} placeholder="Cell ID or latitude, longitude"
            onChange={(event) => { onChangeQuery(event.target.value); setPage(1); }} />
        </label>
        <label>Sort by
          <select value={sort} onChange={(event) => { setSort(event.target.value); setPage(1); }}>
            <option value="observation_count">Detection count</option>
            <option value="mean_bright_ti4">Mean brightness</option>
            <option value="mean_frp">Mean FRP</option>
          </select>
        </label>
        {query && <button type="button" onClick={() => { onChangeQuery(""); setPage(1); }}>Clear search</button>}
      </div>
      <p className="baseline-muted">{measure(matches.length)} matching cells of {measure(grid.total_populated_cells)} populated</p>
      {inspected && (
        <div className="baseline-cell-detail" role="status">
          <strong>Inspecting {inspected.cell_id}</strong>
          <p>Center {coordinates(inspected.center_lat, inspected.center_lon)} · {measure(inspected.observation_count)} detections</p>
          <p>This selection is for grid inspection. Event comparisons use the event’s recorded location and the server’s reference scope.</p>
        </div>
      )}
      {rows.length ? (
        <>
          <div className="baseline-table-scroll" role="region" aria-label="Historical grid table" tabIndex={0}>
            <table className="baseline-table">
              <thead><tr>
                <th scope="col">Cell</th><th scope="col">Center</th><th scope="col">Extent</th>
                <th scope="col">Detections</th><th scope="col">Mean brightness</th><th scope="col">Median brightness</th>
                <th scope="col">Mean FRP</th><th scope="col">Inspect</th>
              </tr></thead>
              <tbody>{rows.map((cell) => (
                <tr key={cell.cell_id} data-inspected={cell.cell_id === inspectedId}>
                  <th scope="row">{cell.cell_id}
                    {cell.cell_id === eventCellId && <small>Event cell</small>}
                  </th>
                  <td>{coordinates(cell.center_lat, cell.center_lon)}</td>
                  <td>{coordinates(cell.lat_min, cell.lon_min)} <span aria-label="through">→</span> {coordinates(cell.lat_max, cell.lon_max)}</td>
                  <td>{measure(cell.observation_count)}</td>
                  <td>{measure(cell.mean_bright_ti4, "K")}</td>
                  <td>{measure(cell.median_bright_ti4, "K")}</td>
                  <td>{measure(cell.mean_frp, "MW")}</td>
                  <td><button type="button" aria-pressed={cell.cell_id === inspectedId}
                    aria-label={"Inspect cell " + cell.cell_id} onClick={() => onInspect(cell.cell_id)}>Inspect</button></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          {pages > 1 && <div className="baseline-pagination" aria-label="Historical grid pagination">
            <button type="button" disabled={current <= 1} onClick={() => setPage(current - 1)}>Previous</button>
            <span>Page {current} of {pages}</span>
            <button type="button" disabled={current >= pages} onClick={() => setPage(current + 1)}>Next</button>
          </div>}
        </>
      ) : <p className="baseline-notice" role="status">No populated grid cells match this search. Try another cell ID or coordinate.</p>}
    </>
  );
}
