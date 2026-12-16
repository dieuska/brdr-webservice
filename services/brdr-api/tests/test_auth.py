import base64
import unittest

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.testclient import TestClient

from brdr_webservice import app as service_app
from brdr_webservice_auth import (
    SESSION_COOKIE,
    AuthMiddleware,
    parse_api_keys,
    parse_users,
    safe_next_path,
)

HTML = {"Accept": "text/html,application/xhtml+xml"}


def basic(username: str, password: str) -> dict[str, str]:
    token = base64.b64encode(f"{username}:{password}".encode()).decode()
    return {"Authorization": f"Basic {token}"}


def make_app(users=None, api_keys=None) -> FastAPI:
    app = FastAPI()
    app.add_middleware(
        AuthMiddleware, users=users or {}, api_keys=api_keys or [], session_secret="test"
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["https://host.example"],
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.get("/data")
    def data():
        return {"ok": True}

    @app.get("/page")
    def page():
        return {"page": True}

    @app.get("/health")
    def health():
        return {"status": "ok"}

    return app


def make_client(users=None, api_keys=None) -> TestClient:
    return TestClient(make_app(users, api_keys), follow_redirects=False)


class AuthMiddlewareTests(unittest.TestCase):
    def test_open_when_not_configured(self):
        client = make_client()
        self.assertEqual(client.get("/data").status_code, 200)
        self.assertEqual(client.get("/auth/session").json(), {"auth_enabled": False, "user": None})
        self.assertEqual(client.get("/login?next=/page").headers["location"], "/page")

    def test_api_request_gets_401_without_browser_popup(self):
        response = make_client(users={"demo": "secret"}).get("/data")
        self.assertEqual(response.status_code, 401)
        self.assertNotIn("www-authenticate", response.headers)

    def test_browser_navigation_redirects_to_login(self):
        response = make_client(users={"demo": "secret"}).get("/page?x=1", headers=HTML)
        self.assertEqual(response.status_code, 303)
        self.assertEqual(response.headers["location"], "/login?next=%2Fpage%3Fx%3D1")

    def test_login_page_and_session_flow(self):
        client = make_client(users={"demo": "secret"})
        page = client.get("/login?next=/page")
        self.assertEqual(page.status_code, 200)
        self.assertIn('name="next" value="/page"', page.text)

        wrong = client.post("/login", data={"username": "demo", "password": "x", "next": "/page"})
        self.assertEqual(wrong.status_code, 401)
        self.assertIn("Onjuiste gebruikersnaam", wrong.text)
        self.assertNotIn(SESSION_COOKIE, wrong.headers.get("set-cookie", ""))

        ok = client.post("/login", data={"username": "demo", "password": "secret", "next": "/page"})
        self.assertEqual(ok.status_code, 303)
        self.assertEqual(ok.headers["location"], "/page")
        cookie = ok.headers["set-cookie"]
        self.assertIn("HttpOnly", cookie)
        self.assertIn("SameSite=Lax", cookie)
        self.assertNotIn("Secure", cookie)  # plain HTTP test client

        self.assertEqual(client.get("/data").status_code, 200)
        self.assertEqual(client.get("/auth/session").json(), {"auth_enabled": True, "user": "demo"})
        # Already logged in: the login page forwards to the target.
        self.assertEqual(client.get("/login?next=/page").headers["location"], "/page")

        logout = client.get("/logout")
        self.assertEqual(logout.headers["location"], "/login")
        self.assertIn("Max-Age=0", logout.headers["set-cookie"])
        client.cookies.clear()
        self.assertEqual(client.get("/data").status_code, 401)

    def test_secure_cookie_behind_https_proxy(self):
        client = make_client(users={"demo": "secret"})
        ok = client.post(
            "/login",
            data={"username": "demo", "password": "secret"},
            headers={"X-Forwarded-Proto": "https"},
        )
        self.assertIn("Secure", ok.headers["set-cookie"])

    def test_session_tokens(self):
        middleware = AuthMiddleware(make_app(), users={"demo": "secret"}, session_secret="s", session_hours=1)
        token = middleware.create_session("demo", now=1000)
        self.assertEqual(middleware.session_user(token, now=1001), "demo")
        self.assertIsNone(middleware.session_user(token, now=1000 + 3601))  # expired
        self.assertIsNone(middleware.session_user(token[:-2] + "xx", now=1001))  # tampered
        self.assertIsNone(middleware.session_user("garbage", now=1001))
        other = AuthMiddleware(make_app(), users={"demo": "secret"}, session_secret="other")
        self.assertIsNone(other.session_user(token, now=1001))  # other key
        removed = AuthMiddleware(make_app(), users={"x": "y"}, session_secret="s")
        self.assertIsNone(removed.session_user(token, now=1001))  # user no longer exists

    def test_open_redirects_are_blocked(self):
        for value in ["https://evil.example", "//evil.example", "/\\evil", "", None, "javascript:x"]:
            self.assertEqual(safe_next_path(value), "/")
        self.assertEqual(safe_next_path("/grb-viewer?a=1"), "/grb-viewer?a=1")

    def test_basic_auth_still_works_for_scripts(self):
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
        # Without users there is no login page to send browsers to.
        self.assertEqual(client.get("/page", headers=HTML).status_code, 401)

    def test_health_and_preflight_are_public(self):
        client = make_client(users={"demo": "secret"})
        self.assertEqual(client.get("/health").status_code, 200)
        preflight = client.options(
            "/data",
            headers={"Origin": "https://host.example", "Access-Control-Request-Method": "POST"},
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
