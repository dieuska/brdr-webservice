"""Simple access control for the webservice and the demo viewers.

Configured with environment variables (all optional):

* ``BRDR_AUTH_USERS``: comma-separated ``user:password`` pairs for HTTP Basic
  authentication, e.g. ``demo:s3cret,karel:other``. Browsers show a login
  prompt once and then send the credentials with every same-origin request,
  so the demo pages and their API calls work without changes.
* ``BRDR_API_KEYS``: comma-separated API keys for other applications. Send one
  as ``X-API-Key: <key>`` or ``Authorization: Bearer <key>``.

When neither is set, access is open (local development) and a warning is logged.
Paths in ``PUBLIC_PATHS`` (the health probe) and CORS preflight requests are
always allowed.
"""

import base64
import binascii
import logging
import os
import secrets
from collections.abc import Mapping

logger = logging.getLogger(__name__)

PUBLIC_PATHS = frozenset({"/health"})
REALM = "brdr-webservice"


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
    return secrets.compare_digest(candidate.encode("utf-8"), secret.encode("utf-8"))


class AuthMiddleware:
    """ASGI middleware requiring Basic credentials or an API key on every request."""

    def __init__(
        self,
        app,
        users: Mapping[str, str] | None = None,
        api_keys: list[str] | None = None,
    ):
        self.app = app
        self.users = dict(
            users if users is not None else parse_users(os.environ.get("BRDR_AUTH_USERS"))
        )
        self.api_keys = list(
            api_keys if api_keys is not None else parse_api_keys(os.environ.get("BRDR_API_KEYS"))
        )
        self.enabled = bool(self.users or self.api_keys)
        if not self.enabled:
            logger.warning(
                "Authentication is disabled: set BRDR_AUTH_USERS and/or BRDR_API_KEYS "
                "to protect the webservice and demo."
            )

    async def __call__(self, scope, receive, send):
        if (
            not self.enabled
            or scope["type"] != "http"
            or scope["method"] == "OPTIONS"
            or scope["path"] in PUBLIC_PATHS
            or self._is_authorized(scope)
        ):
            await self.app(scope, receive, send)
            return

        headers = [(b"content-type", b"application/json")]
        if self.users:
            headers.append(
                (b"www-authenticate", f'Basic realm="{REALM}", charset="UTF-8"'.encode())
            )
        await send({"type": "http.response.start", "status": 401, "headers": headers})
        await send({"type": "http.response.body", "body": b'{"detail":"Authentication required"}'})

    def _is_authorized(self, scope) -> bool:
        headers = {
            name.decode("latin-1").lower(): value.decode("latin-1")
            for name, value in scope.get("headers", [])
        }
        api_key = headers.get("x-api-key")
        authorization = headers.get("authorization", "")
        scheme, _, credentials = authorization.partition(" ")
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
            expected = self.users.get(username)
            # Compare against a dummy for unknown users to keep timing uniform.
            return _matches(password, expected if expected is not None else secrets.token_hex(16)) and expected is not None
        return False
