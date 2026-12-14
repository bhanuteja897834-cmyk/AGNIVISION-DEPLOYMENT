import React, { useEffect, useRef, useState } from "react";
import AccountControl from "./AccountControl.jsx";
import DashboardIcon from "./DashboardIcon.jsx";

const views = [
  ["dashboard", "dashboard", "Dashboard"],
  ["map", "map", "Geo Map"],
  ["temporal", "timeline", "Temporal Explorer"],
  ["evaluation", "radar", "Event Evaluation"],
  ["history", "history", "Historical Baseline"],
  ["verification", "verify", "Verification"]
];

export default function DashboardNavigation({
  setActiveTab, searchText, setSearchText, onSearch, searchNoMatch,
  onDismissSearchNoMatch, dataMode, setDataMode, theme, setTheme
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const dialog = useRef(null);
  const searchBox = useRef(null);

  useEffect(() => {
    if (!searchNoMatch) return;
    const dismissOutside = (event) => {
      if (!searchBox.current?.contains(event.target)) onDismissSearchNoMatch();
    };
    document.addEventListener("pointerdown", dismissOutside);
    return () => document.removeEventListener("pointerdown", dismissOutside);
  }, [searchNoMatch, onDismissSearchNoMatch]);

  function navigate(tab) {
    dialog.current?.close();
    onDismissSearchNoMatch();
    setActiveTab(tab);
  }

  function openMenu() {
    dialog.current?.showModal();
    setMenuOpen(true);
  }

  function navigation() {
    return (
      <>
        <button type="button" className="dashboard-brand" onClick={() => navigate("dashboard")} aria-label="Go to dashboard">
          <span className="dashboard-brand-mark"><DashboardIcon name="satellite" size={21} /></span>
          <span>AGNIVISION<small>Satellite intelligence</small></span>
        </button>
        <nav className="dashboard-nav" aria-label="Primary navigation">
          {views.map(([id, icon, label]) => (
            <button key={id} type="button" aria-current={id === "dashboard" ? "page" : undefined} onClick={() => navigate(id)}>
              <DashboardIcon name={icon} />
              <span>{label}</span>
            </button>
          ))}
        </nav>
        <button type="button" className="dashboard-theme-button" onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>
          <DashboardIcon name={theme === "dark" ? "sun" : "moon"} />
          {theme === "dark" ? "Light appearance" : "Dark appearance"}
        </button>
      </>
    );
  }

  return (
    <>
      <aside className="dashboard-sidebar">{navigation()}</aside>
      <dialog ref={dialog} id="dashboard-menu" className="dashboard-mobile-nav" aria-label="Navigation"
        onClose={() => setMenuOpen(false)}
        onClick={(event) => { if (event.target === event.currentTarget) dialog.current.close(); }}>
        <div className="dashboard-mobile-panel">
          <button type="button" className="dashboard-icon-button mobile-nav-close" aria-label="Close navigation" onClick={() => dialog.current.close()}>
            <DashboardIcon name="close" />
          </button>
          {navigation()}
        </div>
      </dialog>
      <header className="dashboard-topbar">
        <button type="button" className="dashboard-icon-button dashboard-menu-button" aria-label="Open navigation"
          aria-haspopup="dialog" aria-expanded={menuOpen} aria-controls="dashboard-menu" onClick={openMenu}>
          <DashboardIcon name="menu" size={21} />
        </button>
        <form className="dashboard-search" role="search" ref={searchBox} onSubmit={onSearch}>
          <DashboardIcon name="search" />
          <input name="dashboard-search" value={searchText} autoComplete="off" placeholder="Search events, places or coordinates"
            aria-label="Search events, observations, facilities, coordinates"
            onKeyDown={(event) => { if (event.key === "Escape") onDismissSearchNoMatch(); }}
            onChange={(event) => {
              setSearchText(event.target.value);
              if (searchNoMatch) onDismissSearchNoMatch();
            }} />
          {searchNoMatch && (
            <div className="dashboard-search-result" role="status" data-testid="search-empty-state">
              No matching incidents, events, or records found.
              <button type="button" className="dashboard-icon-button" onClick={onDismissSearchNoMatch} aria-label="Dismiss search notification">
                <DashboardIcon name="close" size={16} />
              </button>
            </div>
          )}
        </form>
        <div className="dashboard-top-actions">
          <label className="dashboard-dataset">
            <DashboardIcon name="globe" size={16} />
            <select name="firms-coverage" aria-label="FIRMS Data Coverage" value={dataMode} onChange={(event) => setDataMode(event.target.value)}>
              <option value="india">All-India Coverage</option>
              <option value="eastern_india">Eastern India Demo</option>
            </select>
          </label>
          <AccountControl />
        </div>
      </header>
    </>
  );
}
