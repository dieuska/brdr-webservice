"""Simple access control for the webservice and the demo viewers.

Configured with environment variables (all optional):

* ``BRDR_AUTH_USERS``: comma-separated ``user:password`` pairs. Browsers are sent
  to a login page (``/login``) and get a signed session cookie; scripts may also
  use HTTP Basic authentication with these credentials.
* ``BRDR_API_KEYS``: comma-separated API keys for other applications. Send one
  as ``X-API-Key: <key>`` or ``Authorization: Bearer <key>``.
* ``BRDR_SESSION_SECRET``: key to sign session cookies. Defaults to a value derived
  from the users and keys, so sessions survive restarts and end when a password
  changes.
* ``BRDR_SESSION_HOURS``: session lifetime, default 12 hours.

When neither users nor keys are set, access is open (local development) and a
warning is logged. ``/health``, the login page and CORS preflights are public.
"""

import asyncio
import base64
import binascii
import hashlib
import hmac
import html
import json
import logging
import os
import secrets
import time
from collections.abc import Mapping
from urllib.parse import parse_qs, quote

logger = logging.getLogger(__name__)

SESSION_COOKIE = "brdr_session"
LOGIN_PATH = "/login"
LOGOUT_PATH = "/logout"
SESSION_INFO_PATH = "/auth/session"
PUBLIC_PATHS = frozenset({"/health", LOGIN_PATH, LOGOUT_PATH, SESSION_INFO_PATH})
FAILED_LOGIN_DELAY_SECONDS = 1.0


def parse_users(raw: str | None) -> dict[str, str]:
    users: dict[str, str] = {}
    for entry in (raw or "").split(","):
        entry = entry.strip()
        if not entry:
            continue
        username, sep, password = entry.partition(":")
        if not sep or not username or not password:
            raise ValueError(
                "BRDR_AUTH_USERS must contain comma-separated 'user:password' pairs"
            )
        users[username] = password
    return users


def parse_api_keys(raw: str | None) -> list[str]:
    return [key.strip() for key in (raw or "").split(",") if key.strip()]


def _matches(candidate: str, secret: str) -> bool:
    return hmac.compare_digest(candidate.encode("utf-8"), secret.encode("utf-8"))


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def safe_next_path(value: str | None) -> str:
    """Only allow local redirect targets such as '/grb-viewer?x=1'."""
    if not value or not value.startswith("/") or value.startswith("//") or "\\" in value:
        return "/"
    return value


class AuthMiddleware:
    """ASGI middleware: login page + session cookie for browsers, API keys/Basic for scripts."""

    def __init__(
        self,
        app,
        users: Mapping[str, str] | None = None,
        api_keys: list[str] | None = None,
        session_secret: str | None = None,
        session_hours: float | None = None,
    ):
        self.app = app
        self.users = dict(
            users if users is not None else parse_users(os.environ.get("BRDR_AUTH_USERS"))
        )
        self.api_keys = list(
            api_keys if api_keys is not None else parse_api_keys(os.environ.get("BRDR_API_KEYS"))
        )
        self.enabled = bool(self.users or self.api_keys)
        secret = session_secret or os.environ.get("BRDR_SESSION_SECRET")
        if not secret:
            material = "\n".join(
                [*(f"{u}:{p}" for u, p in sorted(self.users.items())), *sorted(self.api_keys)]
            )
            secret = hashlib.sha256(f"brdr-session\n{material}".encode("utf-8")).hexdigest()
        self._secret = secret.encode("utf-8")
        self.session_seconds = int(
            3600 * (session_hours or float(os.environ.get("BRDR_SESSION_HOURS", "12")))
        )
        if not self.enabled:
            logger.warning(
                "Authentication is disabled: set BRDR_AUTH_USERS and/or BRDR_API_KEYS "
                "to protect the webservice and demo."
            )

    # --- session tokens -------------------------------------------------------
    def _sign(self, payload: str) -> str:
        return _b64(hmac.new(self._secret, payload.encode("utf-8"), hashlib.sha256).digest())

    def create_session(self, username: str, now: float | None = None) -> str:
        expires = int((now or time.time()) + self.session_seconds)
        payload = f"{_b64(username.encode('utf-8'))}.{expires}"
        return f"{payload}.{self._sign(payload)}"

    def session_user(self, token: str | None, now: float | None = None) -> str | None:
        if not token or token.count(".") != 2:
            return None
        user_part, expires, signature = token.split(".")
        payload = f"{user_part}.{expires}"
        if not hmac.compare_digest(signature, self._sign(payload)):
            return None
        try:
            username = _unb64(user_part).decode("utf-8")
            if int(expires) < (now or time.time()):
                return None
        except (ValueError, binascii.Error, UnicodeDecodeError):
            return None
        return username if username in self.users else None

    # --- request handling -----------------------------------------------------
    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path = scope["path"]
        headers = _headers(scope)

        if path == LOGIN_PATH:
            await self._login(scope, receive, send, headers)
            return
        if path == LOGOUT_PATH:
            await _redirect(send, LOGIN_PATH if self.users else "/", clear_cookie=True)
            return
        if path == SESSION_INFO_PATH:
            user = self.session_user(_cookie(headers, SESSION_COOKIE))
            body = (
                '{"auth_enabled":%s,"user":%s}'
                % ("true" if self.enabled else "false", _json_str(user))
            )
            await _respond(send, 200, body.encode("utf-8"), "application/json")
            return

        if (
            not self.enabled
            or scope["method"] == "OPTIONS"
            or path in PUBLIC_PATHS
            or self._is_authorized(headers)
        ):
            await self.app(scope, receive, send)
            return

        if self.users and _wants_html(scope, headers):
            target = path + (f"?{scope['query_string'].decode('latin-1')}" if scope.get("query_string") else "")
            await _redirect(send, f"{LOGIN_PATH}?next={quote(target, safe='')}")
            return
        # No WWW-Authenticate header: browsers must not show their own login popup.
        await _respond(send, 401, b'{"detail":"Authentication required"}', "application/json")

    def _is_authorized(self, headers: dict[str, str]) -> bool:
        if self.session_user(_cookie(headers, SESSION_COOKIE)):
            return True
        api_key = headers.get("x-api-key")
        scheme, _, credentials = headers.get("authorization", "").partition(" ")
        scheme = scheme.lower()
        if scheme == "bearer":
            api_key = api_key or credentials.strip()
        if api_key and any(_matches(api_key, key) for key in self.api_keys):
            return True
        if scheme == "basic" and self.users:
            try:
                decoded = base64.b64decode(credentials.strip(), validate=True).decode("utf-8")
            except (binascii.Error, UnicodeDecodeError):
                return False
            username, _, password = decoded.partition(":")
            return self.check_password(username, password)
        return False

    def check_password(self, username: str, password: str) -> bool:
        expected = self.users.get(username)
        # Compare against a dummy for unknown users to keep timing uniform.
        ok = _matches(password, expected if expected is not None else secrets.token_hex(16))
        return ok and expected is not None

    async def _login(self, scope, receive, send, headers):
        query = parse_qs(scope.get("query_string", b"").decode("latin-1"))
        next_path = safe_next_path((query.get("next") or ["/"])[0])
        if not self.users:
            await _redirect(send, next_path)
            return
        if scope["method"] == "POST":
            form = parse_qs((await _read_body(receive)).decode("utf-8", "replace"))
            username = (form.get("username") or [""])[0].strip()
            password = (form.get("password") or [""])[0]
            next_path = safe_next_path((form.get("next") or [next_path])[0])
            if self.check_password(username, password):
                secure = _is_https(scope, headers)
                cookie = (
                    f"{SESSION_COOKIE}={self.create_session(username)}; Path=/; HttpOnly; "
                    f"SameSite=Lax; Max-Age={self.session_seconds}" + ("; Secure" if secure else "")
                )
                await _redirect(send, next_path, set_cookie=cookie)
                return
            await asyncio.sleep(FAILED_LOGIN_DELAY_SECONDS)
            page = login_page(next_path, error="Onjuiste gebruikersnaam of wachtwoord.", username=username)
            await _respond(send, 401, page.encode("utf-8"), "text/html; charset=utf-8")
            return
        if self.session_user(_cookie(headers, SESSION_COOKIE)):
            await _redirect(send, next_path)
            return
        await _respond(send, 200, login_page(next_path).encode("utf-8"), "text/html; charset=utf-8")


# --- helpers -------------------------------------------------------------------
def _headers(scope) -> dict[str, str]:
    return {
        name.decode("latin-1").lower(): value.decode("latin-1")
        for name, value in scope.get("headers", [])
    }


def _cookie(headers: dict[str, str], name: str) -> str | None:
    for part in headers.get("cookie", "").split(";"):
        key, _, value = part.strip().partition("=")
        if key == name:
            return value
    return None


def _wants_html(scope, headers) -> bool:
    return scope["method"] in ("GET", "HEAD") and "text/html" in headers.get("accept", "")


def _is_https(scope, headers) -> bool:
    forwarded = headers.get("x-forwarded-proto", "").split(",")[0].strip().lower()
    return scope.get("scheme") == "https" or forwarded == "https"


def _json_str(value: str | None) -> str:
    return "null" if value is None else json.dumps(value)


async def _read_body(receive, limit: int = 16 * 1024) -> bytes:
    body = b""
    while True:
        message = await receive()
        body += message.get("body", b"")
        if len(body) > limit or not message.get("more_body"):
            return body[:limit]


async def _respond(send, status: int, body: bytes, content_type: str, extra=None):
    headers = [
        (b"content-type", content_type.encode("latin-1")),
        (b"cache-control", b"no-store"),
        *(extra or []),
    ]
    await send({"type": "http.response.start", "status": status, "headers": headers})
    await send({"type": "http.response.body", "body": body})


async def _redirect(send, location: str, set_cookie: str | None = None, clear_cookie: bool = False):
    extra = [(b"location", location.encode("latin-1"))]
    if set_cookie:
        extra.append((b"set-cookie", set_cookie.encode("latin-1")))
    if clear_cookie:
        extra.append(
            (b"set-cookie", f"{SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0".encode("latin-1"))
        )
    await _respond(send, 303, b"", "text/plain", extra)


def login_page(next_path: str, error: str | None = None, username: str = "") -> str:
    error_html = f'<p class="err" role="alert">{html.escape(error)}</p>' if error else ""
    return LOGIN_TEMPLATE.format(
        next=html.escape(next_path, quote=True),
        error=error_html,
        username=html.escape(username, quote=True),
        autofocus_user="" if username else " autofocus",
        autofocus_password=" autofocus" if username else "",
    )


LOGIN_TEMPLATE = """<!doctype html>
<html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>Aanmelden - BRDR demo</title>
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath fill='%234ea000' d='M16,8H0v16h16c4.42,0,8-3.58,8-8s-3.58-8-8-8Z'/%3E%3Cpath fill='%23c90606' d='M18.97,8.58c.01-.19.03-.38.03-.58C19,3.58,15.42,0,11,0H0v8h16c1.05,0,2.05.21,2.97.58Z'/%3E%3C/svg%3E">
<style>
  :root{{color-scheme:dark}}
  *{{box-sizing:border-box}}
  body{{margin:0;min-height:100vh;display:grid;place-items:center;padding:20px;background:#0f141b;
    background-image:radial-gradient(circle at 20% 10%,#f5c5181a,transparent 40%),radial-gradient(circle at 85% 90%,#38bdf814,transparent 45%);
    color:#e6edf3;font:15px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}}
  form{{background:#18202b;border:1px solid #2a3442;border-radius:14px;padding:30px 28px 22px;width:min(360px,100%);box-shadow:0 18px 50px #0009}}
  .brand{{display:flex;gap:10px;align-items:center;margin:0 0 4px;font-size:20px;font-weight:700;letter-spacing:-.01em}}
  .brand svg{{display:block;width:24px;height:24px}}
  p.sub{{margin:0 0 20px;color:#8b98a8;font-size:13.5px}}
  label{{display:block;font-size:13px;color:#aab6c4;margin:14px 0 5px}}
  input{{width:100%;padding:10px 12px;border-radius:8px;border:1px solid #334155;background:#0f141b;color:#e6edf3;font:inherit}}
  input:focus{{outline:2px solid #f5c51888;outline-offset:1px;border-color:#f5c518}}
  button{{margin-top:20px;width:100%;padding:11px;border:0;border-radius:8px;background:#f5c518;color:#111;font:inherit;font-weight:650;cursor:pointer}}
  button:hover{{background:#ffd43b}}
  .err{{background:#5c1d1d;border:1px solid #a33;color:#fdd;padding:9px 11px;border-radius:8px;font-size:13px;margin:0 0 6px}}
  small{{display:block;margin-top:16px;color:#6b7785;font-size:12px;text-align:center}}
</style></head>
<body><form method="post" action="/login">
  <h1 class="brand"><svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path fill="#4ea000" d="M16,8H0v16h16c4.42,0,8-3.58,8-8s-3.58-8-8-8Z"/><path fill="#c90606" d="M18.97,8.58c.01-.19.03-.38.03-.58C19,3.58,15.42,0,11,0H0v8h16c1.05,0,2.05.21,2.97.58Z"/></svg>BRDR demo</h1>
  <p class="sub">Geometrieën automatisch aligneren op referentiedata</p>
  {error}
  <input type="hidden" name="next" value="{next}">
  <label for="u">Gebruiker</label><input id="u" name="username" value="{username}" autocomplete="username" required{autofocus_user}>
  <label for="p">Wachtwoord</label><input id="p" name="password" type="password" autocomplete="current-password" required{autofocus_password}>
  <button type="submit">Aanmelden</button>
  <small>Toegang enkel voor genodigden.</small>
</form></body></html>
"""
