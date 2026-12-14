from historical_baseline import get_historical_baseline_manager


def test_eastern_event_modes_share_the_eastern_archive_manager():
    eastern = get_historical_baseline_manager("eastern")
    india = get_historical_baseline_manager("india")

    assert eastern is not india
    assert eastern.region["key"] == "eastern"
    assert india.region["key"] == "india"
    for mode in ("eastern_india", "demo", "east", " EASTERN_INDIA "):
        assert get_historical_baseline_manager(mode) is eastern
