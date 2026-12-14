
from importlib import import_module
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
from fastapi.testclient import TestClient
from sklearn.ensemble import RandomForestClassifier

from backend import main


ml = import_module(main.ml_model_service.__class__.__module__)
V1, V2, V3 = ml.MODEL_VERSION_V1, ml.MODEL_VERSION_V2, ml.MODEL_VERSION_V3
EVENT_ID = "EVT-908001"
OBSERVATION = {
    "latitude": 22.431, "longitude": 87.231, "brightness": 335.0, "bright_t31": 302.0,
    "frp": 22.0, "acq_date": "2026-09-21", "acq_time": "1015", "daynight": "D", "satellite": "NOAA-20",
}
WEATHER = {
    "available": True, "temperature_c": 25.0, "u10": 2.0, "v10": -1.0,
    "wind_speed_mps": 2.2361, "precipitation_mm": 0.0,
}


def forest(feature_count, labels):
    values = np.arange(len(labels) * feature_count, dtype=float).reshape(len(labels), feature_count)
    return RandomForestClassifier(n_estimators=2, bootstrap=False, random_state=0).fit(values, labels)


@pytest.fixture(scope="module")
def estimators():
    return {
        "v1": forest(25, ["AGRICULTURAL_BURNING", "INDUSTRIAL_HEAT", "WILDLAND_FIRE"]),
        "v2": forest(28, list(range(4))),
        "v3": forest(28, ml.TARGET_CLASSES_V3),
        "hierarchical": {"stage1": forest(28, [0, 1]), "stage2a_known": forest(28, list(range(4))),
                         "stage2b_ambig": forest(28, [0, 1])},
    }


@pytest.fixture
def setup_models(monkeypatch, tmp_path, estimators):
    monkeypatch.delenv("AGNIVISION_DEFAULT_MODEL_VERSION", raising=False)
    paths = {key: str(tmp_path / key) for key in estimators}
    loads = []
    context = SimpleNamespace(
        is_ready=True, get_status=lambda: {"is_loaded": context.is_ready},
        compute_distances=lambda *_: (1.0, 2.0, 3.0, None) if context.is_ready else
        (None, None, None, "Synthetic registry unavailable"),
    )
    monkeypatch.setattr(ml, "MODEL_ZIP_PATH", str(tmp_path / "absent.zip"))
    monkeypatch.setattr(ml, "MODEL_CANDIDATE_PATHS_V1", [ml.MODEL_ZIP_PATH, paths["v1"]])
    monkeypatch.setattr(ml, "MODEL_CANDIDATE_PATHS_V2", [paths["v2"]])
    monkeypatch.setattr(ml, "MODEL_CANDIDATE_PATHS_V3_FLAT", [paths["v3"]])
    monkeypatch.setattr(ml, "MODEL_CANDIDATE_PATHS_V3", [paths["v3"], paths["hierarchical"]])
    monkeypatch.setattr(ml, "context_registry_manager", context)
    monkeypatch.setattr(ml, "get_weather_for_location", lambda *_: WEATHER)
    monkeypatch.setattr(main, "find_event", lambda event_id, **_: {"observations": [OBSERVATION]} if event_id == EVENT_ID else None)

    def setup(*available, corrupt=(), mislabeled=None):
        for key in (*available, *corrupt):
            Path(paths[key]).touch()

        def load(filename):
            key = Path(filename).name
            loads.append(key)
            if key in corrupt:
                raise ValueError("synthetic corrupt estimator")
            return estimators[(mislabeled or {}).get(key, key)]

        monkeypatch.setattr(ml.joblib, "load", load)
        service = ml.MLModelService()
        monkeypatch.setattr(main, "ml_model_service", service)
        return service, loads, context

    return setup


def assert_unavailable(result, version):
    assert result["status"] == "unavailable"
    assert result["requested_model_version"] == version
    assert result["model_version"] is None
    assert result["model_type"] is None
    assert result["predicted_class"] is None
    assert not result.get("fallback_used")


@pytest.mark.parametrize(("available", "ready", "missing", "model_version"), [
    ("v2", "v2", "v3", V3), ("v3", "v3", "v2", V2),
])
def test_routes_serve_only_the_requested_available_model(setup_models, available, ready, missing, model_version):
    _, loads, _ = setup_models(available)
    with_api = TestClient(main.app)
    try:
        assert with_api.get("/health").json()["scope"] == "process_liveness"
        response = with_api.get("/ml/predict", params={"event_id": EVENT_ID, "model_version": ready})
        assert response.status_code == 200
        assert response.json()["status"] == "ready"
        assert response.json()["model_version"] == (V2 if ready == "v2" else V3)
        assert response.json()["model_type"] == "RandomForestClassifier"
        assert not response.json().get("fallback_used")

        response = with_api.get("/ml/predict", params={"event_id": EVENT_ID, "model_version": missing})
        assert response.status_code == 200
        assert_unavailable(response.json(), model_version)
        assert "artifact is missing" in response.json()["reason"]
        metadata = with_api.get("/ml/metadata", params={"version": missing}).json()
        assert metadata["is_loaded"] is False
        assert metadata["observation_dependencies_ready"] is False
        assert metadata["error"] == response.json()["reason"]
    finally:
        with_api.close()
    assert loads == [available]


def test_default_v3_and_on_demand_v2_then_v3(setup_models):
    service, loads, _ = setup_models("v2", "v3")
    assert loads == ["v3"]
    result = service.predict_observation(OBSERVATION)
    assert result["model_version"] == V3
    assert result["requested_model_version"] is None
    for alias, version, classes in (("candidate_b", V2, ml.TARGET_CLASSES_V2), ("6class", V3, ml.TARGET_CLASSES_V3)):
        result = service.predict_observation(OBSERVATION, model_version=alias)
        assert result["status"] == "ready"
        assert result["model_version"] == result["requested_model_version"] == version
        assert result["model_type"] == "RandomForestClassifier"
        assert set(result["probabilities"]) == set(classes)
        assert not result.get("fallback_used")
    assert loads == ["v3", "v2", "v3"]


@pytest.mark.parametrize(("selected", "corrupt", "version"), [("v3", "v3", V3), ("v2", "v2", V2)])
def test_explicit_load_error_never_invokes_older_estimator(setup_models, selected, corrupt, version):
    older = ("v1", "v2") if selected == "v3" else ("v1",)
    service, loads, _ = setup_models(*older, corrupt=(corrupt,))
    loads.clear()
    result = service.predict_observation(OBSERVATION, model_version=selected)
    assert_unavailable(result, version)
    assert "artifact could not be loaded" in result["reason"]
    assert "synthetic corrupt estimator" not in result["reason"]
    assert loads == [corrupt]


def test_prediction_failure_does_not_invoke_an_older_estimator(setup_models, monkeypatch):
    service, loads, _ = setup_models("v2", "v3")

    def fail_predict(_):
        raise ValueError("synthetic inference failure")

    monkeypatch.setattr(service._v3_model, "predict", fail_predict)
    result = service.predict_observation(OBSERVATION, model_version="v3")
    assert_unavailable(result, V3)
    assert result["reason"] == "Model inference failed."
    assert loads == ["v3"]


def test_cached_hierarchical_v3_is_ineligible_for_explicit_v3(setup_models):
    service, loads, _ = setup_models("hierarchical", "v2")
    assert service.predict_observation(OBSERVATION)["model_type"] == "HierarchicalRandomForestClassifier"
    assert_unavailable(service.predict_observation(OBSERVATION, model_version="v3"), V3)
    assert service.get_model_metadata("v3")["is_loaded"] is False
    assert loads == ["hierarchical"]


def test_flat_filename_cannot_disguise_hierarchy(setup_models):
    service, loads, _ = setup_models("v3", mislabeled={"v3": "hierarchical"})
    loads.clear()
    assert_unavailable(service.predict_observation(OBSERVATION, model_version="v3"), V3)
    assert loads == ["v3"]


@pytest.mark.parametrize(("alias", "classes", "version"), [("v2", "v3", V2), ("v3", "v2", V3)])
def test_wrong_class_count_at_expected_path_is_rejected(setup_models, alias, classes, version):
    service, _, _ = setup_models(alias, mislabeled={alias: classes})
    assert_unavailable(service.predict_observation(OBSERVATION, model_version=alias), version)


@pytest.mark.parametrize(("alias", "length", "version"), [("v2", 25, V2), ("v3", 25, V3), ("v1", 28, V1)])
def test_explicit_raw_vector_cannot_select_a_different_version(setup_models, alias, length, version):
    service, loads, _ = setup_models("v1", "v2", "v3")
    assert_unavailable(service.predict_observation([1.0] * length, model_version=alias), version)
    assert loads == ["v3"]


def test_unknown_explicit_version_cannot_select_v1(setup_models):
    service, loads, _ = setup_models("v1", "v3")
    assert_unavailable(service.predict_observation(OBSERVATION, model_version="other"), None)
    assert service.get_model_metadata("other")["is_loaded"] is False
    assert loads == ["v3"]


@pytest.mark.parametrize(("available", "served"), [("v2", V2), ("v1", V1)])
def test_omitted_version_preserves_legacy_fallback_and_reports_actual_version(setup_models, available, served):
    service, loads, _ = setup_models(available)
    result = service.predict_observation(OBSERVATION)
    assert result["status"] == "ready"
    assert result["model_version"] == served
    assert result["model_type"] == "RandomForestClassifier"
    assert result["requested_model_version"] is None
    assert result["fallback_used"] is True
    assert V3 in result["fallback_reason"] and served in result["fallback_reason"]
    assert loads == [available]


def test_unversioned_vector_preserves_legacy_feature_count_routing(setup_models):
    service, loads, _ = setup_models("v1", "v3")
    assert service.predict_observation([1.0] * 25)["model_version"] == V1
    assert service.predict_observation([1.0] * 28)["model_version"] == V3
    assert loads == ["v3", "v1", "v3"]


def test_requested_estimator_and_registry_readiness_are_separate(setup_models):
    service, _, context = setup_models("v2", "v3")
    assert service.get_model_metadata("v3")["observation_dependencies_ready"] is True
    context.is_ready = False
    metadata = service.get_model_metadata("v3")
    assert metadata["is_loaded"] is True
    assert metadata["context_registry_status"]["is_loaded"] is False
    assert metadata["observation_dependencies_ready"] is False
    assert_unavailable(service.predict_observation(OBSERVATION, model_version="v3"), V3)
    assert service.predict_observation([1.0] * 28, model_version="v3")["status"] == "ready"
