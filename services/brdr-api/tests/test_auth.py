import base64
import unittest

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.testclient import TestClient

from brdr_webservice import app as service_app
from brdr_webservice_auth import AuthMiddleware, parse_api_keys, parse_users


def basic(username: str, password: str) -> dict[str, str]:
    token = base64.b64encode(f"{username}:{password}".encode()).decode()
    return {"Authorization": f"Basic {token}"}


def make_client(users=None, api_keys=None) -> TestClient:
    app = FastAPI()
    app.add_middleware(AuthMiddleware, users=users or {}, api_keys=api_keys or [])
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["https://host.example"],
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.get("/data")
    def data():
        return {"ok": True}

    @app.get("/health")
    def health():
        return {"status": "ok"}

    return TestClient(app)


class AuthMiddlewareTests(unittest.TestCase):
    def test_open_when_not_configured(self):
        self.assertEqual(make_client().get("/data").status_code, 200)

    def test_requires_credentials_when_configured(self):
        response = make_client(users={"demo": "secret"}).get("/data")
        self.assertEqual(response.status_code, 401)
        self.assertIn("Basic", response.headers["www-authenticate"])

    def test_basic_auth(self):
        client = make_client(users={"demo": "secret"})
        self.assertEqual(client.get("/data", headers=basic("demo", "secret")).status_code, 200)
        self.assertEqual(client.get("/data", headers=basic("demo", "wrong")).status_code, 401)
        self.assertEqual(client.get("/data", headers=basic("other", "secret")).status_code, 401)
        self.assertEqual(
            client.get("/data", headers={"Authorization": "Basic !!notbase64"}).status_code, 401
        )

    def test_api_key(self):
        client = make_client(api_keys=["k1", "k2"])
        self.assertEqual(client.get("/data", headers={"X-API-Key": "k2"}).status_code, 200)
        self.assertEqual(client.get("/data", headers={"Authorization": "Bearer k1"}).status_code, 200)
        self.assertEqual(client.get("/data", headers={"X-API-Key": "nope"}).status_code, 401)
        # Without Basic users configured, no login prompt is triggered.
        self.assertNotIn("www-authenticate", client.get("/data").headers)

    def test_health_and_preflight_are_public(self):
        client = make_client(users={"demo": "secret"})
        self.assertEqual(client.get("/health").status_code, 200)
        preflight = client.options(
            "/data",
            headers={
                "Origin": "https://host.example",
                "Access-Control-Request-Method": "POST",
            },
        )
        self.assertEqual(preflight.status_code, 200)

    def test_unauthorized_response_keeps_cors_headers(self):
        client = make_client(users={"demo": "secret"})
        response = client.get("/data", headers={"Origin": "https://host.example"})
        self.assertEqual(response.status_code, 401)
        self.assertEqual(response.headers["access-control-allow-origin"], "https://host.example")

    def test_parsing(self):
        self.assertEqual(parse_users(" a:b , c:d:e "), {"a": "b", "c": "d:e"})
        self.assertEqual(parse_users(None), {})
        with self.assertRaises(ValueError):
            parse_users("missing-password")
        self.assertEqual(parse_api_keys("x, ,y"), ["x", "y"])

    def test_service_exposes_public_health(self):
        self.assertEqual(TestClient(service_app).get("/health").json(), {"status": "ok"})


if __name__ == "__main__":
    unittest.main()
