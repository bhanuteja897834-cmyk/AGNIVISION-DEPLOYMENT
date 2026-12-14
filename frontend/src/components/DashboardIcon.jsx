import React from "react";

const paths = {
  satellite: "m4 15 5-5m1-1 5-5m-3 13 5-5m1-1 3-3M8 8l8 8m-10-2 4 4m4-12 4 4M4 20a6 6 0 0 0 6-6",
  dashboard: "M3 3h8v8H3zm10 0h8v5h-8zM3 13h8v8H3zm10-3h8v11h-8z",
  map: "m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3zm6-3v15m6-12v15",
  timeline: "M3 12h18M6 8v8m6-12v16m6-12v8",
  radar: "M12 12 21 3m0 9a9 9 0 1 1-9-9m6 9a6 6 0 1 1-6-6m3 6a3 3 0 1 1-3-3",
  history: "M4 11a8 8 0 1 1 1.8 5m-2.8-9v4h4m5-3v5l3 2",
  verify: "M9 5H5v16h14V5h-4m-6-2h6v4H9zm-1 11 3 3 5-6",
  search: "M16 16l5 5M10.5 18a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15Z",
  layers: "m12 3 9 5-9 5-9-5zm-9 9 9 5 9-5M3 16l9 5 9-5",
  risk: "M12 4 3 20h18L12 4Zm0 6v4m0 3v.1",
  clock: "M12 8v5l3 2m6-3a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z",
  calendar: "M3 6h18v15H3zm0 4h18M8 3v5m8-5v5m-8 6h2m4 0h2",
  arrow: "M5 12h14m-6-6 6 6-6 6",
  expand: "M8 5H5v3m11-3h3v3M5 16v3h3m11-3v3h-3",
  menu: "M4 6h16M4 12h16M4 18h16",
  close: "m6 6 12 12M18 6 6 18",
  sun: "M12 2v2m0 16v2M2 12h2m16 0h2M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2m-2 5a5 5 0 1 1-10 0 5 5 0 0 1 10 0Z",
  moon: "M21 13A9 9 0 1 1 11 3a7 7 0 0 0 10 10Z",
  activity: "M3 12h4l3-7 4 14 3-7h4",
  globe: "M3 12h18m-9-9a15 15 0 0 1 0 18 15 15 0 0 1 0-18Zm9 9a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z",
  refresh: "M20 8a8 8 0 1 0 0 8m0-12v4h-4"
};

export default function DashboardIcon({ name, size = 18 }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" focusable="false">
      <path d={paths[name]} />
    </svg>
  );
}
