import json
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient
from pydantic import ValidationError

from brdr_webservice import (
    _normalize_ogc_feature_api_url,
    app,
    build_viewer_response,
    calculate_alignment_geojson,
)
from brdr_webservice_typings import RequestBody, RequestParams
from brdr.be.grb.enums import GRBType
from brdr.enums import AlignerResultType, OpenDomainStrategy


def make_feature(feature_id):
    feature = {
        "type": "Feature",
        "properties": {},
        "geometry": {
            "type": "Polygon",
            "coordinates": [
                [
                    [174111.0, 179153.0],
                    [174112.0, 179153.0],
                    [174112.0, 179154.0],
                    [174111.0, 179154.0],
                    [174111.0, 179153.0],
                ]
            ],
        },
    }
    if feature_id is not None:
        feature["id"] = feature_id
    return feature


def make_point_feature(feature_id):
    feature = {
        "type": "Feature",
        "properties": {},
        "geometry": {
            "type": "Point",
            "coordinates": [174111.0, 179153.0],
        },
    }
    if feature_id is not None:
        feature["id"] = feature_id
    return feature


def make_line_feature(feature_id):
    feature = {
        "type": "Feature",
        "properties": {},
        "geometry": {
            "type": "LineString",
            "coordinates": [
                [174111.0, 179153.0],
                [174112.0, 179154.0],
            ],
        },
    }
    if feature_id is not None:
        feature["id"] = feature_id
    return feature


def make_request_body(features):
    return {
        "featurecollection": {
            "type": "FeatureCollection",
            "features": features,
        },
        "params": {},
    }


def make_polygon(offset: float):
    return {
        "type": "Polygon",
        "coordinates": [
            [
                [offset + 0.0, offset + 0.0],
                [offset + 1.0, offset + 0.0],
                [offset + 1.0, offset + 1.0],
                [offset + 0.0, offset + 1.0],
                [offset + 0.0, offset + 0.0],
            ]
        ],
    }


def make_linestring(offset: float):
    return {
        "type": "LineString",
        "coordinates": [
            [offset + 0.0, offset + 0.0],
            [offset + 3.0, offset + 4.0],
        ],
    }


def make_actualiser_result():
    return {
        "result": {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "id": "feat-1",
                    "geometry": make_polygon(0),
                    "properties": {
                        "brdr_relevant_distance": 0.0,
                        "brdr_diff_area": 0.0,
                        "brdr_id": "feat-1",
                        "brdr_metadata": '{"actuation":"created","observations":["first"]}',
                    },
                },
                {
                    "type": "Feature",
                    "id": "feat-1",
                    "geometry": make_polygon(1),
                    "properties": {
                        "brdr_relevant_distance": 0.1,
                        "brdr_diff_area": 12.5,
                        "brdr_id": "feat-1",
                        "brdr_metadata": '{"actuation":"updated","observations":["second"]}',
                    },
                },
            ],
        },
        "result_diff_min": {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "id": "feat-1",
                    "geometry": make_polygon(10),
                    "properties": {
                        "brdr_relevant_distance": 0.0,
                        "brdr_id": "feat-1",
                    },
                }
            ],
        },
        "result_diff_plus": {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "id": "feat-1",
                    "geometry": make_polygon(20),
                    "properties": {
                        "brdr_relevant_distance": 0.1,
                        "brdr_id": "feat-1",
                    },
                }
            ],
        },
    }


def make_actualiser_result_lines():
    return {
        "result": {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "id": "feat-1",
                    "geometry": make_linestring(0),
                    "properties": {
                        "brdr_relevant_distance": 0.0,
                        "brdr_diff_length": 5.0,
                        "brdr_id": "feat-1",
                    },
                }
            ],
        },
        "result_diff_min": {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "id": "feat-1",
                    "geometry": make_linestring(10),
                    "properties": {
                        "brdr_relevant_distance": 0.0,
                        "brdr_id": "feat-1",
                    },
                }
            ],
        },
        "result_diff_plus": {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "id": "feat-1",
                    "geometry": make_linestring(20),
                    "properties": {
                        "brdr_relevant_distance": 0.0,
                        "brdr_id": "feat-1",
                    },
                }
            ],
        },
    }


def make_bulk_actualiser_result():
    result = make_actualiser_result()
    for collection_name in ("result", "result_diff_min", "result_diff_plus"):
        source_features = result[collection_name]["features"]
        extra_feature = dict(source_features[-1])
        extra_feature["id"] = "feat-2"
        extra_feature["geometry"] = make_polygon(100)
        extra_properties = dict(extra_feature["properties"])
        extra_properties["brdr_id"] = "feat-2"
        extra_feature["properties"] = extra_properties
        source_features.append(extra_feature)
    return result


class ApiTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)

    def test_request_body_rejects_duplicate_feature_ids(self):
        body = make_request_body([make_feature("1"), make_feature("1")])
        with self.assertRaises(ValidationError):
            RequestBody.model_validate(body)

    def test_request_body_rejects_missing_feature_id(self):
        body = make_request_body([make_feature(None)])
        with self.assertRaises(ValidationError):
            RequestBody.model_validate(body)

    def test_home_endpoint_smoke(self):
        response = self.client.get("/")
        self.assertEqual(response.status_code, 200)
        self.assertIn("brdr-aligner frontend", response.text)

    def test_brdr_home_endpoint_smoke(self):
        response = self.client.get("/viewer", follow_redirects=False)
        self.assertEqual(response.status_code, 307)
        self.assertEqual(response.headers.get("location"), "/grb-viewer")

    def test_aligner_get_returns_help_instead_of_method_not_allowed(self):
        response = self.client.get("/aligner")
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertIn("Use POST /aligner", payload["message"])
        self.assertEqual(payload["docs"], "/docs")

    def test_request_body_accepts_legacy_grb_type_label(self):
        body = make_request_body([make_feature("1")])
        body["params"]["grb_type"] = "GRB - ADP - administratief perceel"
        parsed = RequestBody.model_validate(body)
        self.assertEqual(parsed.params.grb_type, GRBType.ADP)

    def test_request_body_accepts_grb_type_enum_name(self):
        body = make_request_body([make_feature("1")])
        body["params"]["grb_type"] = "GBG"
        parsed = RequestBody.model_validate(body)
        self.assertEqual(parsed.params.grb_type, GRBType.GBG)

    def test_request_body_accepts_open_domain_strategy(self):
        body = make_request_body([make_feature("1")])
        body["params"]["od_strategy"] = "SNAP_ALL_SIDE"
        parsed = RequestBody.model_validate(body)
        self.assertEqual(parsed.params.od_strategy, OpenDomainStrategy.SNAP_ALL_SIDE)

    def test_request_body_accepts_snap_strategy(self):
        body = make_request_body([make_feature("1")])
        body["params"]["snap_strategy"] = "ONLY_VERTICES"
        parsed = RequestBody.model_validate(body)
        self.assertEqual(parsed.params.snap_strategy.value, "only_vertices")

    def test_request_body_accepts_max_relevant_distance(self):
        body = make_request_body([make_feature("1")])
        body["params"]["max_relevant_distance"] = 8.5
        parsed = RequestBody.model_validate(body)
        self.assertEqual(parsed.params.max_relevant_distance, 8.5)

    def test_request_body_accepts_zero_max_relevant_distance(self):
        body = make_request_body([make_feature("1")])
        body["params"]["max_relevant_distance"] = 0
        parsed = RequestBody.model_validate(body)
        self.assertEqual(parsed.params.max_relevant_distance, 0)

    def test_request_body_rejects_max_relevant_distance_above_25(self):
        body = make_request_body([make_feature("1")])
        body["params"]["max_relevant_distance"] = 25.1
        with self.assertRaises(ValidationError):
            RequestBody.model_validate(body)

    def test_request_body_accepts_processor(self):
        body = make_request_body([make_feature("1")])
        body["params"]["processor"] = "AlignerGeometryProcessor"
        parsed = RequestBody.model_validate(body)
        self.assertEqual(parsed.params.processor, "AlignerGeometryProcessor")

    def test_request_body_accepts_nested_feature_metadata(self):
        body = make_request_body([make_feature("1")])
        body["featurecollection"]["features"][0]["properties"] = {
            "metadata": {
                "actuation": "created",
                "observations": ["first"],
            }
        }
        parsed = RequestBody.model_validate(body)
        self.assertEqual(parsed.featurecollection.features[0].properties.metadata["actuation"], "created")
        self.assertEqual(parsed.featurecollection.features[0].properties.metadata["observations"], ["first"])

    def test_request_body_accepts_flattened_feature_metadata(self):
        body = make_request_body([make_feature("1")])
        body["featurecollection"]["features"][0]["properties"] = {
            "actuation": "updated",
            "observations": ["second"],
            "reference_version": "2019-07-25",
        }
        parsed = RequestBody.model_validate(body)
        self.assertEqual(parsed.featurecollection.features[0].properties.actuation, "updated")
        self.assertEqual(parsed.featurecollection.features[0].properties.observations, ["second"])
        self.assertEqual(parsed.featurecollection.features[0].properties.reference_version, "2019-07-25")

    def test_request_body_accepts_brdr_feature_metadata(self):
        body = make_request_body([make_feature("1")])
        body["featurecollection"]["features"][0]["properties"] = {
            "brdr_metadata": {
                "actuation": "created",
                "observations": ["first"],
            }
        }
        parsed = RequestBody.model_validate(body)
        self.assertEqual(
            parsed.featurecollection.features[0].properties.brdr_metadata["actuation"],
            "created",
        )
        self.assertEqual(
            parsed.featurecollection.features[0].properties.brdr_metadata["observations"],
            ["first"],
        )

    def test_request_body_rejects_wfs_without_required_fields(self):
        body = make_request_body([make_feature("1")])
        body["params"]["reference_loader"] = "wfs"
        with self.assertRaises(ValidationError):
            RequestBody.model_validate(body)

    def test_request_body_rejects_ogc_feature_api_without_required_fields(self):
        body = make_request_body([make_feature("1")])
        body["params"]["reference_loader"] = "ogc_feature_api"
        with self.assertRaises(ValidationError):
            RequestBody.model_validate(body)

    def test_request_body_accepts_wfs_reference_params(self):
        body = make_request_body([make_feature("1")])
        body["params"] = {
            "reference_loader": "wfs",
            "reference_url": "https://example.test/geoserver/wfs",
            "reference_id_property": "id",
            "reference_typename": "ns:layer",
        }
        parsed = RequestBody.model_validate(body)
        self.assertEqual(parsed.params.reference_loader, "wfs")

    def test_request_body_accepts_ogc_feature_api_reference_params(self):
        body = make_request_body([make_feature("1")])
        body["params"] = {
            "reference_loader": "ogc_feature_api",
            "reference_url": "https://example.test/ogc/features/v1/collections",
            "reference_id_property": "id",
            "reference_collection": "my_collection",
        }
        parsed = RequestBody.model_validate(body)
        self.assertEqual(parsed.params.reference_loader, "ogc_feature_api")

    def test_request_body_accepts_point_geometry(self):
        body = make_request_body([make_point_feature("1")])
        parsed = RequestBody.model_validate(body)
        self.assertEqual(parsed.featurecollection.features[0].geometry.type, "Point")

    def test_request_body_accepts_linestring_geometry(self):
        body = make_request_body([make_line_feature("1")])
        parsed = RequestBody.model_validate(body)
        self.assertEqual(
            parsed.featurecollection.features[0].geometry.type, "LineString"
        )

    def test_build_viewer_response_from_actualiser_output(self):
        payload = make_actualiser_result()
        viewer = build_viewer_response(payload, feature_id="feat-1")

        self.assertEqual(sorted(viewer["series"].keys()), ["0.0", "0.1"])
        self.assertEqual(viewer["diff_metric"], "area")
        self.assertEqual(viewer["diffs"]["0.0"], 0.0)
        self.assertEqual(viewer["diffs"]["0.1"], 12.5)
        self.assertEqual(viewer["evaluations"]["0.0"], None)
        self.assertEqual(viewer["series"]["0.0"]["result"]["type"], "Polygon")
        self.assertEqual(viewer["series"]["0.1"]["result_diff_plus"]["type"], "Polygon")
        self.assertNotIn("metadata", viewer)

    def test_build_viewer_response_optionally_includes_metadata(self):
        payload = make_actualiser_result()
        viewer = build_viewer_response(
            payload, feature_id="feat-1", include_metadata=True
        )

        self.assertEqual(viewer["metadata"]["0.0"]["actuation"], "created")
        self.assertEqual(viewer["metadata"]["0.1"]["observations"], ["second"])

    def test_build_viewer_response_uses_length_for_line_geometries(self):
        payload = make_actualiser_result_lines()
        viewer = build_viewer_response(payload, feature_id="feat-1")
        self.assertEqual(viewer["diff_metric"], "length")
        self.assertEqual(viewer["diffs"]["0.0"], 5.0)

    def test_aligner_endpoint_uses_viewer_output_shape(self):
        payload = make_actualiser_result()
        request_body = make_request_body([make_feature("feat-1")])
        with patch("brdr_webservice.calculate_alignment_geojson", return_value=payload):
            response = self.client.post("/aligner", json=request_body)
        self.assertEqual(response.status_code, 200)
        parsed = response.json()
        self.assertIn("series", parsed)
        self.assertIn("diffs", parsed)
        self.assertIn("predictions", parsed)
        self.assertIn("evaluations", parsed)
        self.assertEqual(parsed["diffs"]["0.1"], 12.5)
        self.assertNotIn("metadata", parsed)

    def test_version_endpoint_and_header(self):
        response = self.client.get("/version")
        self.assertEqual(response.status_code, 200)
        info = response.json()
        self.assertEqual(info["service"], "brdr-webservice")
        self.assertRegex(info["version"], r"^\d+\.\d+\.\d+")
        self.assertTrue(info["brdr_version"])
        self.assertEqual(
            response.headers.get("x-brdr-webservice-version"), info["version"]
        )
        self.assertEqual(self.client.get("/openapi.json").json()["info"]["version"], info["version"])

    def test_frontend_package_version_matches_release_version(self):
        repo_root = Path(__file__).resolve().parents[3]
        release_version = (repo_root / "VERSION").read_text(encoding="utf-8").strip()
        package = json.loads(
            (repo_root / "apps" / "brdr-viewers" / "package.json").read_text(encoding="utf-8")
        )
        self.assertEqual(
            package["version"],
            release_version,
            "Bump apps/brdr-viewers/package.json together with VERSION",
        )

    def test_openapi_request_examples_are_valid(self):
        examples = RequestBody.model_config["json_schema_extra"]["examples"]
        params_examples = RequestParams.model_config["json_schema_extra"]["examples"]
        for example in examples:
            RequestBody.model_validate(example)
        for example in params_examples:
            RequestParams.model_validate(example)
        RequestBody.model_validate(self.client.get("/aligner").json()["example_body"])

    def test_aligner_endpoint_handles_empty_diff_geometries(self):
        # brdr returns empty diffs as empty geometries of various types.
        empty_geometries = [
            {"type": "GeometryCollection", "geometries": []},
            {"type": "Polygon", "coordinates": []},
            {"type": "LineString", "coordinates": []},
            {"type": "Point", "coordinates": []},
        ]
        cases = [
            (make_actualiser_result, make_feature, "Polygon"),
            (make_actualiser_result_lines, make_line_feature, "LineString"),
        ]
        for make_payload, make_input, expected_type in cases:
            for empty in empty_geometries:
                with self.subTest(input=expected_type, empty=empty["type"]):
                    payload = make_payload()
                    for key in ("result_diff_min", "result_diff_plus"):
                        for feature in payload[key]["features"]:
                            feature["geometry"] = dict(empty)
                    request_body = make_request_body([make_input("feat-1")])
                    with patch(
                        "brdr_webservice.calculate_alignment_geojson", return_value=payload
                    ):
                        response = self.client.post("/aligner", json=request_body)
                    self.assertEqual(response.status_code, 200)
                    for step in response.json()["series"].values():
                        self.assertEqual(step["result_diff_min"]["type"], expected_type)
                        self.assertEqual(step["result_diff_plus"]["type"], expected_type)

    def test_aligner_endpoint_optionally_returns_metadata(self):
        payload = make_actualiser_result()
        request_body = make_request_body([make_feature("feat-1")])
        with patch("brdr_webservice.calculate_alignment_geojson", return_value=payload):
            response = self.client.post(
                "/aligner?include_metadata=true", json=request_body
            )
        self.assertEqual(response.status_code, 200)
        parsed = response.json()
        self.assertEqual(parsed["metadata"]["0.0"]["actuation"], "created")
        self.assertEqual(parsed["metadata"]["0.1"]["observations"], ["second"])

    def test_bulk_aligner_endpoint_returns_results_per_feature(self):
        request_body = make_request_body([make_feature("feat-1"), make_feature("feat-2")])
        with patch("brdr_webservice.calculate_alignment_geojson", return_value=make_bulk_actualiser_result()):
            response = self.client.post("/aligner/bulk", json=request_body)

        self.assertEqual(response.status_code, 200)
        parsed = response.json()
        self.assertEqual(set(parsed["results"]), {"feat-1", "feat-2"})
        self.assertEqual(parsed["errors"], {})
        self.assertEqual(parsed["summary"], {"total": 2, "processed": 2, "errors": 0})
        self.assertIn("series", parsed["results"]["feat-2"])

    def test_adpf_collections_endpoint(self):
        payload = {
            "collections": [
                {
                    "id": "Adpf2023",
                    "title": "Administratieve percelen - fiscale toestand 01/01/2023",
                    "updated": "2023-01-01",
                },
                {
                    "id": "Adpf2021",
                    "title": "Administratieve percelen - fiscale toestand 01/01/2021",
                    "updated": "2021-01-01",
                },
                {"id": "Adpf", "title": "Administratieve percelen - recentste fiscale toestand", "updated": "2019-01-01"},
            ]
        }
        fake_response = MagicMock()
        fake_response.json.return_value = payload
        fake_response.raise_for_status.return_value = None

        with patch("brdr_webservice.requests.get", return_value=fake_response) as mocked:
            response = self.client.get("/adpf/collections")

        self.assertEqual(response.status_code, 200)
        mocked.assert_called_once()
        parsed = response.json()
        self.assertEqual(
            [item["id"] for item in parsed["collections"]],
            ["Adpf", "Adpf2021", "Adpf2023"],
        )
        self.assertEqual(parsed["collections"][1]["year"], 2021)

    def test_normalize_ogc_feature_api_url_strips_trailing_collections(self):
        self.assertEqual(
            _normalize_ogc_feature_api_url(
                "https://geo.api.vlaanderen.be/Adpf/ogc/features/v1/collections"
            ),
            "https://geo.api.vlaanderen.be/Adpf/ogc/features/v1",
        )
        self.assertEqual(
            _normalize_ogc_feature_api_url(
                "https://geo.api.vlaanderen.be/Adpf/ogc/features/v1"
            ),
            "https://geo.api.vlaanderen.be/Adpf/ogc/features/v1",
        )

    def test_build_viewer_response_uses_zero_area_when_diff_missing(self):
        payload = make_actualiser_result()
        for feature in payload["result"]["features"]:
            feature["properties"].pop("brdr_diff_area", None)
        viewer = build_viewer_response(payload, feature_id="feat-1")
        self.assertEqual(viewer["diffs"]["0.0"], 0.0)
        self.assertEqual(viewer["diffs"]["0.1"], 0.0)

    def test_build_viewer_response_prefers_brdr_internal_area_index(self):
        payload = make_actualiser_result()
        payload["result"]["features"][1]["properties"]["brdr_sym_diff_area_index"] = 3.25
        payload["result"]["features"][1]["properties"]["brdr_diff_area"] = 12.5
        viewer = build_viewer_response(payload, feature_id="feat-1")
        self.assertEqual(viewer["diffs"]["0.1"], 3.25)

    def test_aligner_result_mode_all_uses_processresults(self):
        payload = make_actualiser_result()
        request_body = make_request_body([make_feature("feat-1")])
        with patch("brdr_webservice.calculate_alignment_geojson", return_value=payload) as mocked:
            response = self.client.post("/aligner?result_mode=all", json=request_body)
        self.assertEqual(response.status_code, 200)
        mocked.assert_called_once()
        self.assertEqual(
            mocked.call_args.kwargs["result_type"],
            AlignerResultType.PROCESSRESULTS,
        )

    def test_aligner_result_mode_predictions(self):
        payload = make_actualiser_result()
        request_body = make_request_body([make_feature("feat-1")])
        with patch("brdr_webservice.calculate_alignment_geojson", return_value=payload) as mocked:
            response = self.client.post(
                "/aligner?result_mode=predictions",
                json=request_body,
            )
        self.assertEqual(response.status_code, 200)
        mocked.assert_called_once()
        self.assertEqual(
            mocked.call_args.kwargs["result_type"],
            AlignerResultType.EVALUATED_PREDICTIONS,
        )

    def test_calculate_alignment_uses_grb_loader_by_default(self):
        body = make_request_body([make_feature("feat-1")])
        request_model = RequestBody.model_validate(body)
        fake_aligner = MagicMock()
        fake_result = MagicMock()
        fake_result.get_results_as_geojson.return_value = {"status": "ok"}
        fake_aligner.evaluate.return_value = fake_result

        with (
            patch("brdr_webservice.Aligner", return_value=fake_aligner),
            patch("brdr_webservice.DictLoader", return_value=MagicMock()),
            patch("brdr_webservice.GRBActualLoader", return_value="grb_loader") as grb_loader_mock,
        ):
            result = calculate_alignment_geojson(request_model)

        self.assertEqual(result, {"status": "ok"})
        grb_loader_mock.assert_called_once()
        fake_aligner.load_reference_data.assert_called_once_with("grb_loader")

    def test_calculate_alignment_enables_metadata_flags_when_requested(self):
        body = make_request_body([make_feature("feat-1")])
        request_model = RequestBody.model_validate(body)
        fake_aligner = MagicMock()
        fake_result = MagicMock()
        fake_result.get_results_as_geojson.return_value = {"status": "ok"}
        fake_aligner.evaluate.return_value = fake_result

        with (
            patch("brdr_webservice.Aligner", return_value=fake_aligner) as aligner_mock,
            patch("brdr_webservice.DictLoader", return_value=MagicMock()),
            patch("brdr_webservice.GRBActualLoader", return_value="grb_loader"),
        ):
            result = calculate_alignment_geojson(
                request_model, include_metadata=True
            )

        self.assertEqual(result, {"status": "ok"})
        aligner_config = aligner_mock.call_args.kwargs["config"]
        self.assertTrue(aligner_config.log_metadata)
        self.assertTrue(aligner_config.add_observations)

    def test_calculate_alignment_passes_request_properties_to_dict_loader(self):
        body = make_request_body([make_feature("feat-1")])
        body["featurecollection"]["features"][0]["properties"] = {
            "metadata": {
                "actuation": "created",
                "observations": ["first"],
            }
        }
        request_model = RequestBody.model_validate(body)
        fake_aligner = MagicMock()
        fake_result = MagicMock()
        fake_result.get_results_as_geojson.return_value = {"status": "ok"}
        fake_aligner.evaluate.return_value = fake_result

        with (
            patch("brdr_webservice.Aligner", return_value=fake_aligner),
            patch("brdr_webservice.GRBActualLoader", return_value="grb_loader"),
            patch("brdr_webservice.DictLoader", return_value=MagicMock()) as dict_loader_mock,
        ):
            result = calculate_alignment_geojson(request_model)

        self.assertEqual(result, {"status": "ok"})
        dict_loader_mock.assert_called_once()
        loader_kwargs = dict_loader_mock.call_args.kwargs
        self.assertEqual(loader_kwargs["data_dict_properties"]["feat-1"]["metadata"]["actuation"], "created")
        self.assertEqual(loader_kwargs["data_dict_properties"]["feat-1"]["metadata"]["observations"], ["first"])

    def test_calculate_alignment_uses_wfs_loader(self):
        body = make_request_body([make_feature("feat-1")])
        body["params"] = {
            "reference_loader": "wfs",
            "reference_url": "https://example.test/geoserver/wfs",
            "reference_id_property": "id",
            "reference_typename": "ns:layer",
            "reference_partition": 777,
            "reference_limit": 8888,
        }
        request_model = RequestBody.model_validate(body)
        fake_aligner = MagicMock()
        fake_result = MagicMock()
        fake_result.get_results_as_geojson.return_value = {"status": "ok"}
        fake_aligner.evaluate.return_value = fake_result

        with (
            patch("brdr_webservice.Aligner", return_value=fake_aligner),
            patch("brdr_webservice.DictLoader", return_value=MagicMock()),
            patch("brdr_webservice.WFSReferenceLoader", return_value="wfs_loader") as wfs_loader_mock,
            patch("brdr_webservice.GRBActualLoader", return_value="grb_loader") as grb_loader_mock,
        ):
            result = calculate_alignment_geojson(request_model)

        self.assertEqual(result, {"status": "ok"})
        grb_loader_mock.assert_not_called()
        wfs_loader_mock.assert_called_once_with(
            url="https://example.test/geoserver/wfs",
            id_property="id",
            typename="ns:layer",
            aligner=fake_aligner,
            partition=777,
            limit=8888,
        )
        fake_aligner.load_reference_data.assert_called_once_with("wfs_loader")

    def test_calculate_alignment_uses_ogc_feature_api_loader(self):
        body = make_request_body([make_feature("feat-1")])
        body["params"] = {
            "reference_loader": "ogc_feature_api",
            "reference_url": "https://example.test/ogc/features/v1/collections",
            "reference_id_property": "id",
            "reference_collection": "my_collection",
            "reference_partition": 555,
            "reference_limit": 6666,
        }
        request_model = RequestBody.model_validate(body)
        fake_aligner = MagicMock()
        fake_result = MagicMock()
        fake_result.get_results_as_geojson.return_value = {"status": "ok"}
        fake_aligner.evaluate.return_value = fake_result

        with (
            patch("brdr_webservice.Aligner", return_value=fake_aligner),
            patch("brdr_webservice.DictLoader", return_value=MagicMock()),
            patch("brdr_webservice.OGCFeatureAPIReferenceLoader", return_value="ogc_loader") as ogc_loader_mock,
            patch("brdr_webservice.GRBActualLoader", return_value="grb_loader") as grb_loader_mock,
        ):
            result = calculate_alignment_geojson(request_model)

        self.assertEqual(result, {"status": "ok"})
        grb_loader_mock.assert_not_called()
        ogc_loader_mock.assert_called_once_with(
            url="https://example.test/ogc/features/v1",
            id_property="id",
            collection="my_collection",
            aligner=fake_aligner,
            partition=555,
            limit=6666,
        )
        fake_aligner.load_reference_data.assert_called_once_with("ogc_loader")


if __name__ == "__main__":
    unittest.main()


