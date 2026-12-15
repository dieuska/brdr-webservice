import json
import logging
import os
import re
from collections.abc import Callable
from typing import Any, Literal, Optional, TypeVar

import requests
import uvicorn
from brdr.aligner import Aligner
from brdr.be.grb.loader import GRBActualLoader
from brdr.configs import AlignerConfig, ProcessorConfig
from brdr.enums import AlignerResultType
from brdr.loader import DictLoader, OGCFeatureAPIReferenceLoader, WFSReferenceLoader
from brdr.processor import (
    AlignerGeometryProcessor,
    DieussaertGeometryProcessor,
    NetworkGeometryProcessor,
    SnapGeometryProcessor,
    TopologyProcessor,
)
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from shapely.geometry import shape

from brdr_webservice_typings import (
    AdpfCollectionsResponse,
    AdpfCollectionSummary,
    BulkViewerResponse,
    BulkViewerSummary,
    RequestBody,
    RequestParams,
    ViewerResponse,
    VersionResponse,
)
from brdr_webservice_auth import AuthMiddleware
from brdr_webservice_version import APP_VERSION, version_info

port = int(os.environ.get("BRDR_PORT", "80"))
host = "0.0.0.0"

app = FastAPI(
    title="brdr-webservice",
    version=APP_VERSION,
    docs_url="/docs",
    redoc_url="/redoc",
    openapi_url="/openapi.json",
)
logger = logging.getLogger(__name__)
ADPF_COLLECTIONS_URL = (
    "https://geo.api.vlaanderen.be/Adpf/ogc/features/v1/collections"
)
VERSION_HEADER = "X-BRDR-Webservice-Version"
# Middleware added later wraps middleware added earlier: authentication sits inside
# CORS, so preflights and 401 responses still carry the CORS headers.
app.add_middleware(AuthMiddleware)
_cors_origins_env = os.environ.get("BRDR_CORS_ORIGINS")
app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins_env.split(",") if _cors_origins_env else [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:8081",
        "http://127.0.0.1:8081",
    ],
    allow_origin_regex=os.environ.get(
        "BRDR_CORS_ORIGIN_REGEX",
        r"^https?://(localhost|127\.0\.0\.1):517\d$",
    ),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=[VERSION_HEADER],
)


@app.middleware("http")
async def add_version_header(request, call_next):
    response = await call_next(request)
    response.headers[VERSION_HEADER] = APP_VERSION
    return response


@app.get("/health", include_in_schema=False)
def get_health():
    """Unauthenticated liveness probe (e.g. for Azure health checks)."""
    return {"status": "ok"}


@app.get("/version", response_model=VersionResponse)
def get_version():
    """Release version, build info and brdr library version of this service."""
    return version_info()

frontend_dist_dir = os.path.join(os.path.dirname(__file__), "frontend_dist")
local_viewer_dist_dir = os.path.join(
    os.path.dirname(__file__), "..", "..", "apps", "brdr-viewers", "dist"
)

viewer_static_dir = None
for candidate in (frontend_dist_dir, local_viewer_dist_dir):
    if os.path.isdir(candidate):
        viewer_static_dir = candidate
        break

if viewer_static_dir:
    legacy_assets_dir = os.path.join(viewer_static_dir, "assets")
    if os.path.isdir(legacy_assets_dir):
        app.mount("/assets", StaticFiles(directory=legacy_assets_dir), name="viewer-assets")


def _viewer_html_file(filename: str) -> str:
    if not viewer_static_dir:
        raise HTTPException(status_code=404, detail="Viewer assets not found")
    path = os.path.join(viewer_static_dir, filename)
    if not os.path.isfile(path):
        raise HTTPException(status_code=404, detail=f"Missing viewer asset: {filename}")
    return path


def _format_distance_key(value: Any) -> str:
    return f"{float(value):.1f}"


def _normalize_empty_geometry(
    geometry: Optional[dict[str, Any]],
) -> Optional[dict[str, Any]]:
    # brdr returns empty results as empty geometries, e.g. an empty GeometryCollection
    # or {"type": "LineString", "coordinates": []}. The viewer response model rejects
    # those, so treat them as missing (callers then fall back to a degenerate geometry).
    if isinstance(geometry, dict) and not (
        geometry.get("coordinates") or geometry.get("geometries")
    ):
        return None
    return geometry


def _extract_distance_data(
    feature_collection: dict[str, Any], selected_feature_id: Any
) -> dict[str, dict[str, Any]]:
    distance_data: dict[str, dict[str, Any]] = {}
    for feature in feature_collection.get("features", []):
        properties = feature.get("properties", {}) or {}
        feature_ids = (
            feature.get("id"),
            properties.get("id"),
            properties.get("brdr_id"),
        )
        if not any(str(candidate) == str(selected_feature_id) for candidate in feature_ids if candidate is not None):
            continue

        relevant_distance = properties.get("brdr_relevant_distance")
        if relevant_distance is None:
            continue

        key = _format_distance_key(relevant_distance)
        distance_data[key] = {
            "geometry": _normalize_empty_geometry(feature.get("geometry")),
            "properties": properties,
            "diff_area": properties.get("brdr_diff_area"),
            "evaluation": properties.get("brdr_evaluation"),
            "prediction_score": properties.get("brdr_prediction_score"),
        }

    return distance_data


def _empty_geometry_like(geometry: dict[str, Any]) -> dict[str, Any]:
    geom_type = geometry.get("type")
    coordinates = geometry.get("coordinates", [])

    base_point = [0.0, 0.0]
    try:
        if geom_type == "Point":
            base_point = coordinates
        elif geom_type in ("MultiPoint", "LineString"):
            base_point = coordinates[0]
        elif geom_type == "MultiLineString":
            base_point = coordinates[0][0]
        elif geom_type == "MultiPolygon":
            base_point = coordinates[0][0][0]
        else:
            base_point = coordinates[0][0]
    except (IndexError, TypeError):
        pass

    if geom_type == "Point":
        return {"type": "Point", "coordinates": base_point}
    if geom_type == "MultiPoint":
        return {"type": "MultiPoint", "coordinates": [base_point]}
    if geom_type == "LineString":
        return {"type": "LineString", "coordinates": [base_point, base_point]}
    if geom_type == "MultiLineString":
        return {"type": "MultiLineString", "coordinates": [[base_point, base_point]]}

    ring = [base_point, base_point, base_point, base_point]
    if geom_type == "MultiPolygon":
        return {"type": "MultiPolygon", "coordinates": [[ring]]}
    return {"type": "Polygon", "coordinates": [ring]}


def _safe_float(value: Any) -> Optional[float]:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _diff_metric_for_geometry(
    geometry: Optional[dict[str, Any]],
) -> Literal["area", "length", "count"]:
    geom_type = (geometry or {}).get("type")
    if geom_type in ("Polygon", "MultiPolygon"):
        return "area"
    if geom_type in ("LineString", "MultiLineString"):
        return "length"
    return "count"


def _extract_diff_value_from_properties(
    properties: dict[str, Any],
    metric: Literal["area", "length", "count"],
) -> Optional[float]:
    metric_candidates = {
        # Prefer BRDR internal index metrics first (used during evaluation/prediction),
        # then fall back to legacy/public diff fields.
        "area": [
            "brdr_sym_diff_area_index",
            "brdr_diff_area_index",
            "brdr_diff_area",
        ],
        "length": [
            "brdr_diff_length_index",
            "brdr_diff_length",
            "brdr_diff_perimeter",
        ],
        "count": [
            "brdr_diff_count",
            "brdr_diff_points",
            "brdr_diff_point_count",
        ],
    }

    for key in metric_candidates[metric]:
        numeric = _safe_float(properties.get(key))
        if numeric is not None:
            return abs(numeric)

    if metric == "area":
        return None

    for key, value in properties.items():
        if not key.startswith("brdr_diff_"):
            continue
        numeric = _safe_float(value)
        if numeric is not None:
            return abs(numeric)

    return None


def _is_prediction_step(evaluation: Any, prediction_score: Any) -> bool:
    if isinstance(evaluation, str) and "prediction" in evaluation.lower():
        return True
    if prediction_score is not None:
        try:
            return float(prediction_score) > 0
        except (TypeError, ValueError):
            return False
    return False


def _parse_brdr_metadata(value: Any) -> Any:
    if value is None:
        return None
    if isinstance(value, str):
        try:
            return json.loads(value)
        except json.JSONDecodeError:
            return value
    return value


def build_viewer_response(
    actualiser_result: dict[str, Any],
    feature_id: Optional[str] = None,
    include_metadata: bool = False,
) -> dict[str, Any]:
    result_fc = actualiser_result.get("result", {}) or {}
    result_features = result_fc.get("features", [])
    if not result_features:
        raise ValueError("No result features available")

    selected_feature_id: Any = feature_id
    if selected_feature_id is None:
        available_ids = []
        for feature in result_features:
            properties = feature.get("properties", {}) or {}
            candidate_id = (
                feature.get("id")
                or properties.get("id")
                or properties.get("brdr_id")
            )
            if candidate_id is not None:
                available_ids.append(candidate_id)
        available_unique_ids = list(dict.fromkeys(available_ids))
        if len(available_unique_ids) > 1:
            raise ValueError(
                "Multiple input features detected; pass feature_id query parameter"
            )
        selected_feature_id = available_unique_ids[0] if available_unique_ids else None

    if selected_feature_id is None:
        raise ValueError("Could not determine feature ID for viewer response")

    result_by_distance = _extract_distance_data(
        actualiser_result.get("result", {}) or {}, selected_feature_id
    )
    diff_min_by_distance = _extract_distance_data(
        actualiser_result.get("result_diff_min", {}) or {}, selected_feature_id
    )
    diff_plus_by_distance = _extract_distance_data(
        actualiser_result.get("result_diff_plus", {}) or {}, selected_feature_id
    )

    if not result_by_distance:
        raise ValueError(f"No results found for feature_id '{selected_feature_id}'")

    ordered_distances = sorted(result_by_distance.keys(), key=float)
    diff_metric: Literal["area", "length", "count"] = _diff_metric_for_geometry(
        result_by_distance[ordered_distances[0]].get("geometry")
    )
    series = {}
    diffs = {}
    predictions = {}
    prediction_scores = {}
    evaluations = {}
    metadata = {} if include_metadata else None

    for distance_key in ordered_distances:
        result_geometry = result_by_distance[distance_key]["geometry"]
        if result_geometry is None:
            continue

        diff_min_geometry = diff_min_by_distance.get(distance_key, {}).get("geometry")
        diff_plus_geometry = diff_plus_by_distance.get(distance_key, {}).get("geometry")

        fallback_geometry = _empty_geometry_like(result_geometry)
        series[distance_key] = {
            "result": result_geometry,
            "result_diff_min": diff_min_geometry or fallback_geometry,
            "result_diff_plus": diff_plus_geometry or fallback_geometry,
        }

        numeric_diff_value = _extract_diff_value_from_properties(
            result_by_distance[distance_key].get("properties", {}) or {},
            diff_metric,
        )

        diffs[distance_key] = numeric_diff_value or 0.0
        predictions[distance_key] = _is_prediction_step(
            result_by_distance[distance_key].get("evaluation"),
            result_by_distance[distance_key].get("prediction_score"),
        )
        evaluation = result_by_distance[distance_key].get("evaluation")
        evaluations[distance_key] = str(evaluation) if evaluation is not None else None
        try:
            prediction_scores[distance_key] = float(
                result_by_distance[distance_key].get("prediction_score") or 0.0
            )
        except (TypeError, ValueError):
            prediction_scores[distance_key] = 0.0

        if include_metadata:
            metadata[distance_key] = _parse_brdr_metadata(
                (result_by_distance[distance_key].get("properties") or {}).get(
                    "brdr_metadata"
                )
            )

    if not series:
        raise ValueError(f"No geometries found for feature_id '{selected_feature_id}'")

    response = {
        "series": series,
        "diffs": diffs,
        "diff_metric": diff_metric,
        "predictions": predictions,
        "prediction_scores": prediction_scores,
        "evaluations": evaluations,
    }
    if include_metadata:
        response["metadata"] = metadata
    return response


PROCESSORS = {
    "AlignerGeometryProcessor": AlignerGeometryProcessor,
    "DieussaertGeometryProcessor": DieussaertGeometryProcessor,
    "NetworkGeometryProcessor": NetworkGeometryProcessor,
    "SnapGeometryProcessor": SnapGeometryProcessor,
    "TopologyProcessor": TopologyProcessor,
}
THRESHOLD_OVERLAP_PERCENTAGE = 50
AREA_LIMIT = 100000
GRB_PARTITION = 1000


def _param(params: RequestParams, name: str) -> Any:
    """Return a request parameter, falling back to the model default for null/empty values."""
    value = getattr(params, name)
    if value is None or value == "":
        return RequestParams.model_fields[name].default
    return value


def _relevant_distances(max_relevant_distance: float, step: float) -> list[float]:
    """Distances from 0 to max (inclusive) in steps, computed in whole centimeters."""
    max_relevant_distance = min(float(max_relevant_distance), 25.0)
    step = max(float(step), 0.01)
    max_centimeters = max(int(round(max_relevant_distance * 100)), 1)
    step_centimeters = max(int(round(step * 100)), 1)
    distances = [
        round(k / 100, 2) for k in range(0, max_centimeters + 1, step_centimeters)
    ]
    rounded_max_distance = round(max_relevant_distance, 2)
    if distances[-1] != rounded_max_distance:
        distances.append(rounded_max_distance)
    return distances


def _reference_loader(params: RequestParams, aligner: Aligner) -> Any:
    loader = _param(params, "reference_loader")
    if loader == "wfs":
        return WFSReferenceLoader(
            url=params.reference_url,
            id_property=params.reference_id_property,
            typename=params.reference_typename,
            aligner=aligner,
            partition=_param(params, "reference_partition"),
            limit=_param(params, "reference_limit"),
        )
    if loader == "ogc_feature_api":
        return OGCFeatureAPIReferenceLoader(
            url=_normalize_ogc_feature_api_url(params.reference_url),
            id_property=params.reference_id_property,
            collection=params.reference_collection,
            aligner=aligner,
            partition=_param(params, "reference_partition"),
            limit=_param(params, "reference_limit"),
        )
    return GRBActualLoader(
        grb_type=_param(params, "grb_type"), partition=GRB_PARTITION, aligner=aligner
    )


def calculate_alignment_geojson(
    request_body: RequestBody,
    result_type: AlignerResultType = AlignerResultType.EVALUATED_PREDICTIONS,
    include_metadata: bool = False,
) -> dict[str, Any]:
    params = request_body.params or RequestParams()

    relevant_distances = _relevant_distances(
        _param(params, "max_relevant_distance"),
        _param(params, "relevant_distance_step"),
    )

    data_dict = {}
    data_dict_properties = {}
    for f in request_body.featurecollection.features:
        data_dict[f.id] = shape(f.geometry.model_dump())
        data_dict_properties[f.id] = _normalize_request_properties(f.properties)

    processor_config = ProcessorConfig()
    processor_config.od_strategy = _param(params, "od_strategy")
    processor_config.snap_strategy = _param(params, "snap_strategy")
    processor_config.threshold_overlap_percentage = THRESHOLD_OVERLAP_PERCENTAGE
    processor_config.area_limit = AREA_LIMIT

    processor_class = PROCESSORS.get(
        _param(params, "processor"), AlignerGeometryProcessor
    )
    aligner_config = AlignerConfig()
    if include_metadata:
        aligner_config.log_metadata = True
        aligner_config.add_observations = True
    aligner = Aligner(
        crs=_param(params, "crs"),
        processor=processor_class(config=processor_config),
        config=aligner_config,
    )

    aligner.load_thematic_data(
        DictLoader(data_dict=data_dict, data_dict_properties=data_dict_properties)
    )
    aligner.load_reference_data(_reference_loader(params, aligner))

    aligner_result = aligner.evaluate(
        relevant_distances=relevant_distances,
        full_reference_strategy=_param(params, "full_reference_strategy"),
    )

    return aligner_result.get_results_as_geojson(
        result_type=result_type,
        aligner=aligner,
        add_metadata=True,
    )


def _result_type_from_mode(
    result_mode: Literal["all", "predictions"],
) -> AlignerResultType:
    if result_mode == "all":
        return AlignerResultType.PROCESSRESULTS
    return AlignerResultType.EVALUATED_PREDICTIONS


def _normalize_ogc_feature_api_url(url: Optional[str]) -> Optional[str]:
    if not url:
        return url
    normalized = url.rstrip("/")
    if normalized.endswith("/collections"):
        return normalized[: -len("/collections")]
    return normalized


def _normalize_request_properties(properties: Any) -> dict[str, Any]:
    if properties is None:
        return {}
    if hasattr(properties, "model_dump"):
        record = properties.model_dump(exclude_none=True)
    elif isinstance(properties, dict):
        record = {key: value for key, value in properties.items() if value is not None}
    else:
        return {}

    metadata = record.get("metadata")
    brdr_metadata = record.get("brdr_metadata")
    merged_metadata: dict[str, Any] = {}
    if isinstance(metadata, dict):
        merged_metadata.update(metadata)
    if isinstance(brdr_metadata, dict):
        merged_metadata.update(brdr_metadata)

    for key in ("actuation", "observations", "reference_version"):
        value = record.get(key)
        if value is not None:
            merged_metadata.setdefault(key, value)

    if merged_metadata:
        record["metadata"] = merged_metadata
        record["brdr_metadata"] = merged_metadata

    return record


T = TypeVar("T")


def _handle_alignment_errors(route: str, run: Callable[[], T]) -> T:
    """Run an alignment request and map failures to HTTP errors."""
    try:
        return run()
    except HTTPException:
        raise
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except requests.exceptions.RequestException as exc:
        logger.exception("Upstream reference service unavailable")
        raise HTTPException(
            status_code=503, detail="Upstream reference service unavailable"
        ) from exc
    except Exception as exc:
        logger.exception("Unexpected error while processing %s", route)
        raise HTTPException(status_code=500, detail="Internal server error") from exc


@app.post("/aligner", response_model=ViewerResponse, response_model_exclude_none=True)
def aligner_endpoint(
    request_body: RequestBody,
    feature_id: Optional[str] = Query(
        default=None,
        description="Optional feature id when request contains multiple features",
    ),
    result_mode: Literal["all", "predictions"] = Query(
        default="all",
        description="all = full process steps, predictions = evaluated prediction output",
    ),
    include_metadata: bool = Query(
        default=False,
        description="Include BRDR metadata from the raw result in the viewer response",
    ),
):
    """
    Returns viewer-oriented BRDR alignment output for a set of features.

    - **featurecollection**: a geojson featurecollection with the features to align
    - **params**: optional: CRS, reference loader params, and alignment settings
    """

    def run() -> dict[str, Any]:
        process_results = calculate_alignment_geojson(
            request_body,
            result_type=_result_type_from_mode(result_mode),
            include_metadata=include_metadata,
        )
        return build_viewer_response(
            process_results,
            feature_id=feature_id,
            include_metadata=include_metadata,
        )

    return _handle_alignment_errors("/aligner", run)


@app.post("/aligner/bulk", response_model=BulkViewerResponse, response_model_exclude_none=True)
def aligner_bulk_endpoint(
    request_body: RequestBody,
    result_mode: Literal["all", "predictions"] = Query(
        default="all",
        description="all = full process steps, predictions = evaluated prediction output",
    ),
    include_metadata: bool = Query(
        default=False,
        description="Include BRDR metadata from the raw result in the viewer response",
    ),
):
    """Align all features in one request and return one viewer result per feature ID."""

    def run() -> dict[str, Any]:
        process_results = calculate_alignment_geojson(
            request_body,
            result_type=_result_type_from_mode(result_mode),
            include_metadata=include_metadata,
        )
        results: dict[str, dict[str, Any]] = {}
        errors: dict[str, str] = {}
        for feature in request_body.featurecollection.features:
            feature_id = str(feature.id)
            try:
                results[feature_id] = build_viewer_response(
                    process_results,
                    feature_id=feature_id,
                    include_metadata=include_metadata,
                )
            except ValueError as exc:
                errors[feature_id] = str(exc)

        if not results and errors:
            raise ValueError("No feature results available")

        return {
            "results": results,
            "errors": errors,
            "summary": BulkViewerSummary(
                total=len(request_body.featurecollection.features),
                processed=len(results),
                errors=len(errors),
            ),
        }

    return _handle_alignment_errors("/aligner/bulk", run)


@app.get("/aligner")
def aligner_help():
    return {
        "message": "Use POST /aligner for BRDR alignment.",
        "bulk_message": "Use POST /aligner/bulk to align all features in one request.",
        "docs": "/docs",
        "example_query": "/aligner?feature_id=2&result_mode=all",
        "example_body": {
            "featurecollection": {
                "type": "FeatureCollection",
                "features": [
                    {
                        "type": "Feature",
                        "id": "2",
                        "properties": {},
                        "geometry": {
                            "type": "Polygon",
                            "coordinates": [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]],
                        },
                    }
                ],
            },
            "params": {
                "crs": "EPSG:31370",
                "reference_loader": "grb",
                "grb_type": "GRB - ADP - administratief perceel",
                "max_relevant_distance": 10.0,
                "relevant_distance_step": 0.2,
            },
        },
    }


@app.get("/adpf/collections", response_model=AdpfCollectionsResponse)
def adpf_collections():
    try:
        response = requests.get(
            ADPF_COLLECTIONS_URL,
            params={"f": "application/json"},
            timeout=30,
        )
        response.raise_for_status()
        payload = response.json()
    except requests.exceptions.RequestException as exc:
        logger.exception("Upstream Adpf collections service unavailable")
        raise HTTPException(
            status_code=503,
            detail="Upstream Adpf collections service unavailable",
        ) from exc

    raw_collections = payload.get("collections", []) if isinstance(payload, dict) else []
    parsed: list[AdpfCollectionSummary] = []
    for item in raw_collections:
        if not isinstance(item, dict):
            continue
        collection_id = item.get("id")
        if not isinstance(collection_id, str) or not collection_id:
            continue

        version_date = item.get("itemTypeDate") or item.get("updated") or item.get(
            "versionDate"
        )
        year = None
        for token in (collection_id, item.get("title")):
            if not isinstance(token, str):
                continue
            match = re.search(r"(20\d{2}|19\d{2})", token)
            if match:
                year = int(match.group(1))
                break

        parsed.append(
            AdpfCollectionSummary(
                id=collection_id,
                title=item.get("title") if isinstance(item.get("title"), str) else collection_id,
                version_date=str(version_date) if version_date is not None else None,
                year=year,
            )
        )

    parsed.sort(key=lambda item: ((item.year or 0), item.id))
    return {"collections": parsed}


@app.get("/")
def home():
    if viewer_static_dir:
        return FileResponse(_viewer_html_file("index.html"))
    return {
        "name": "brdr-aligner webservice",
        "version": APP_VERSION,
        "links": [
            {"label": "grb viewer", "href": "/grb-viewer"},
            {"label": "brk viewer (wfs example)", "href": "/brk-viewer"},
            {"label": "geolifecycle manager", "href": "/geolifecyclemanager"},
            {"label": "grb compact alignment mfe", "href": "/alignment-mfe-simple.html"},
            {"label": "brk compact alignment mfe", "href": "/alignment-mfe-wfs-simple.html"},
            {"label": "aligner api", "href": "/aligner"},
            {"label": "adpf collections api", "href": "/adpf/collections"},
            {"label": "version", "href": "/version"},
            {"label": "swagger docs", "href": "/docs"},
            {"label": "redoc", "href": "/redoc"},
            {"label": "openapi", "href": "/openapi.json"},
        ],
    }


# Built viewer pages (from apps/brdr-viewers) and the URL paths that serve them.
VIEWER_PAGES: dict[str, tuple[str, ...]] = {
    "index.html": ("/index.html",),
    "grb-viewer.html": ("/grb-viewer", "/grb-viewer.html"),
    "brk-viewer.html": ("/brk-viewer", "/brk-viewer.html"),
    "geolifecyclemanager.html": ("/geolifecyclemanager", "/geolifecyclemanager.html"),
    "line-lifecycle.html": ("/line-lifecycle", "/line-lifecycle.html"),
    "erfgoed-lifecycle.html": ("/erfgoed-lifecycle", "/erfgoed-lifecycle.html"),
    "crs-viewer.html": ("/crs-viewer.html",),
    "business-home.html": ("/business-home.html",),
    "bulk-dossiers.html": ("/bulk-dossiers.html",),
    "alignment-mfe.html": ("/alignment-mfe.html",),
    "alignment-mfe-wfs.html": ("/alignment-mfe-wfs.html",),
    "alignment-mfe-simple.html": ("/alignment-mfe-simple.html",),
    "alignment-mfe-wfs-simple.html": ("/alignment-mfe-wfs-simple.html",),
}
VIEWER_UNAVAILABLE_DETAIL = (
    "Viewer assets not found. Run the frontend dev server on "
    "http://127.0.0.1:5173 or build the viewer (`npm run build` in "
    "`apps/brdr-viewers`) or use the Docker image that bundles the viewer."
)


def _register_viewer_page(filename: str, paths: tuple[str, ...]) -> None:
    if viewer_static_dir:
        def serve_page():
            return FileResponse(_viewer_html_file(filename))
    else:
        def serve_page():
            return {"detail": VIEWER_UNAVAILABLE_DETAIL}

    name = filename.removesuffix(".html").replace("-", "_")
    for path in paths:
        app.get(path, name=name)(serve_page)


for _filename, _paths in VIEWER_PAGES.items():
    _register_viewer_page(_filename, _paths)


@app.get("/dossiers.geojson")
def dossiers_dataset():
    return FileResponse(
        _viewer_html_file("dossiers.geojson"),
        media_type="application/geo+json",
    )


@app.get("/viewer")
def viewer_redirect_root():
    return RedirectResponse(url="/grb-viewer", status_code=307)


@app.get("/viewer/{path:path}")
def viewer_redirect_path(path: str):
    return RedirectResponse(url="/grb-viewer", status_code=307)


def start_server():
    print(f"Starting brdr-webservice {APP_VERSION} on http://{host}:{port}")
    uvicorn.run(app, host=host, port=port)


if __name__ == "__main__":
    start_server()

