import React, { useEffect, useState, useRef } from "react";
import AccountControl from "./AccountControl.jsx";

export default function Navbar({
  activeTab = "dashboard",
  setActiveTab,
  searchText = "",
  setSearchText,
  onSearch,
  searchNoMatch = false,
  onDismissSearchNoMatch,
  isOnline = true,
  dataMode = "india",
  setDataMode,
  theme = "light",
  setTheme
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const searchBoxRef = useRef(null);
  const menuToggleRef = useRef(null);

  useEffect(() => {
    const closeOnEscape = (event) => {
      if (event.key === "Escape") {
        if (menuOpen) {
          setMenuOpen(false);
          menuToggleRef.current?.focus();
        }
        if (onDismissSearchNoMatch) onDismissSearchNoMatch();
      }
    };

    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [menuOpen, onDismissSearchNoMatch]);

  useEffect(() => {
    if (!searchNoMatch) return;
    const handleClickOutside = (event) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(event.target)) {
        if (onDismissSearchNoMatch) onDismissSearchNoMatch();
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [searchNoMatch, onDismissSearchNoMatch]);

  const navigateTo = (tab) => {
    if (onDismissSearchNoMatch) onDismissSearchNoMatch();
    setActiveTab(tab);
    setMenuOpen(false);
  };

  return (
    <header className="topbar">
      <button
        type="button"
        className="brand"
        onClick={() => navigateTo("dashboard")}
        aria-label="Go to dashboard"
      >
        <div className="brand-icon">🔥</div>
        <div>
          <div className="brand-title">AGNIVISION-GIS</div>
          <div className="brand-subtitle">SATELLITE THERMAL INTELLIGENCE</div>
        </div>
      </button>

      <button
        type="button"
        className="mobile-menu-toggle"
        ref={menuToggleRef}
        onClick={() => setMenuOpen((open) => !open)}
        aria-expanded={menuOpen}
        aria-controls="primary-navigation"
        aria-label={menuOpen ? "Close navigation menu" : "Open navigation menu"}
      >
        <span aria-hidden="true">{menuOpen ? "×" : "☰"}</span>
        <span className="mobile-menu-label">Menu</span>
      </button>

      <div className={`topbar-content ${menuOpen ? "menu-open" : ""}`}>
      <nav className="nav-tabs" id="primary-navigation" aria-label="Primary navigation">
        <button
          type="button"
          className={`nav-tab-btn ${activeTab === "dashboard" ? "active" : ""}`}
          aria-current={activeTab === "dashboard" ? "page" : undefined}
          onClick={() => navigateTo("dashboard")}
        >
          Dashboard
        </button>
        <button
          type="button"
          className={`nav-tab-btn ${activeTab === "verification" ? "active" : ""}`}
          aria-current={activeTab === "verification" ? "page" : undefined}
          onClick={() => navigateTo("verification")}
        >
          Verification
        </button>
        <button
          type="button"
          className={`nav-tab-btn ${activeTab === "map" ? "active" : ""}`}
          aria-current={activeTab === "map" ? "page" : undefined}
          onClick={() => navigateTo("map")}
        >
          Geo Map
        </button>
        <button
          type="button"
          className={`nav-tab-btn ${activeTab === "temporal" ? "active" : ""}`}
          aria-current={activeTab === "temporal" ? "page" : undefined}
          onClick={() => navigateTo("temporal")}
        >
          Temporal Explorer
        </button>
        <button
          type="button"
          className={`nav-tab-btn ${activeTab === "evaluation" ? "active" : ""}`}
          aria-current={activeTab === "evaluation" ? "page" : undefined}
          onClick={() => navigateTo("evaluation")}
        >
          Event Evaluation
        </button>
        <button
          type="button"
          className={`nav-tab-btn ${activeTab === "history" ? "active" : ""}`}
          aria-current={activeTab === "history" ? "page" : undefined}
          onClick={() => navigateTo("history")}
        >
          Historical Baseline
        </button>
      </nav>

      <form
        ref={searchBoxRef}
        className={`search-box ${searchNoMatch ? "has-no-match" : ""}`}
        onSubmit={onSearch}
        role="search"
      >
        <span aria-hidden="true">⌕</span>
        <input
          className="search-input"
          value={searchText}
          onChange={(e) => {
            setSearchText(e.target.value);
            if (searchNoMatch && onDismissSearchNoMatch) {
              onDismissSearchNoMatch();
            }
          }}
          placeholder="Search events, observations, facilities, coordinates..."
          aria-label="Search events, observations, facilities, coordinates"
          autoComplete="off"
        />
        {searchNoMatch && (
          <div
            className="search-empty-state"
            data-testid="search-empty-state"
            role="status"
            aria-live="polite"
          >
            <span className="search-empty-icon" aria-hidden="true">⚠</span>
            <div className="search-empty-content">
              <span className="search-empty-text">
                No matching incidents, events, or records found.
              </span>
            </div>
            <button
              type="button"
              className="search-empty-dismiss"
              onClick={(e) => {
                e.stopPropagation();
                if (onDismissSearchNoMatch) onDismissSearchNoMatch();
              }}
              aria-label="Dismiss search notification"
            >
              ×
            </button>
          </div>
        )}
      </form>

      <div className="coverage-selector">
        <span className="coverage-label">DATASET:</span>
        <select
          value={dataMode}
          onChange={(e) => setDataMode && setDataMode(e.target.value)}
          className="coverage-select"
          aria-label="FIRMS Data Coverage"
        >
          <option value="india">All-India Coverage</option>
          <option value="eastern_india">Eastern India Demo</option>
        </select>
      </div>

      <div className="theme-toggle-pill" role="group" aria-label="Theme selector">
        <button
          type="button"
          className={`theme-pill-btn ${theme === "light" ? "active" : ""}`}
          onClick={() => setTheme && setTheme("light")}
          title="Switch to Light Theme"
          aria-pressed={theme === "light"}
        >
          ☀ Light
        </button>
        <button
          type="button"
          className={`theme-pill-btn ${theme === "dark" ? "active" : ""}`}
          onClick={() => setTheme && setTheme("dark")}
          title="Switch to Dark Theme"
          aria-pressed={theme === "dark"}
        >
          🌙 Dark
        </button>
      </div>

      <AccountControl />

      <div className="system-pill">
        <span className={isOnline ? "online-dot" : "offline-dot"} />
        {isOnline ? "SYSTEM ONLINE" : "SYSTEM OFFLINE"}
      </div>
      </div>
    </header>
  );
}

