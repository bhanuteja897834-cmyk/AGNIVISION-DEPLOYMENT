"""Independently verify Supabase access tokens and check AGNIVISION permissions."""

from dataclasses import dataclass
import json
import threading
import time
from urllib.parse import urlsplit

import jwt
import requests


_ALGORITHM = "ES256"
_AUDIENCE = "authenticated"
_MAX_TOKEN_LENGTH = 16 * 1024
_MAX_JWKS_BYTES = 64 * 1024
_JWKS_TTL_SECONDS = 300
_JWKS_MIN_REFRESH_SECONDS = 30


class InvalidAccessToken(Exception):
    """The request does not carry a valid Supabase user access token."""


class InsufficientPermissions(Exception):
    """The authenticated principal lacks the required permission or assurance."""


class VerificationUnavailable(Exception):
    """The configured verifier has no usable signing keys."""


@dataclass(frozen=True)
class Principal:
    subject: str
    permissions: frozenset[str]
    assurance_level: str | None

    def require_permission(self, permission: str, *, require_aal2: bool = False) -> None:
        if permission not in self.permissions or (require_aal2 and self.assurance_level != "aal2"):
            raise InsufficientPermissions("Insufficient permissions or assurance")


def _load_signing_keys(url: str) -> dict[str, jwt.PyJWK]:
    """Fetch only public P-256 verification keys from the configured issuer."""
    try:
        with requests.get(url, timeout=(2, 3), allow_redirects=False, stream=True) as response:
            if response.status_code != 200:
                raise VerificationUnavailable("Supabase signing keys are unavailable")
            body = bytearray()
            for chunk in response.iter_content(chunk_size=8192):
                body.extend(chunk)
                if len(body) > _MAX_JWKS_BYTES:
                    raise VerificationUnavailable("Supabase signing keys are unavailable")
        document = json.loads(body)
    except (requests.RequestException, ValueError, RecursionError):
        raise VerificationUnavailable("Supabase signing keys are unavailable") from None

    if not isinstance(document, dict) or not isinstance(document.get("keys"), list):
        raise VerificationUnavailable("Supabase signing keys are unavailable")

    signing_keys = {}
    for key in document["keys"]:
        if not isinstance(key, dict):
            continue
        key_ops = key.get("key_ops", ["verify"])
        if (
            key.get("kty") != "EC" or key.get("crv") != "P-256"
            or key.get("alg", _ALGORITHM) != _ALGORITHM
            or key.get("use", "sig") != "sig" or "d" in key
            or not isinstance(key_ops, list) or "verify" not in key_ops
        ):
            continue
        kid = key.get("kid")
        if not isinstance(kid, str) or not kid:
            continue
        if kid in signing_keys:
            raise VerificationUnavailable("Supabase signing keys are ambiguous")
        try:
            signing_keys[kid] = jwt.PyJWK.from_dict(key, algorithm=_ALGORITHM)
        except (jwt.PyJWTError, ValueError, TypeError):
            raise VerificationUnavailable("Supabase published an invalid signing key") from None

    if not signing_keys:
        raise VerificationUnavailable("Supabase did not publish ES256 signing keys")
    return signing_keys


class SupabaseTokenVerifier:
    """Validate bearer tokens for one explicitly configured Supabase project."""

    def __init__(self, issuer: str):
        parsed = urlsplit(issuer)
        if (
            not parsed.hostname or parsed.scheme != "https" or parsed.path != "/auth/v1"
            or parsed.username is not None or parsed.password is not None
            or "?" in issuer or "#" in issuer or any(char.isspace() for char in issuer)
        ):
            raise ValueError("Expected an HTTPS Supabase issuer ending in /auth/v1")

        self._issuer = issuer
        self._jwks_url = f"{issuer}/.well-known/jwks.json"
        self._keys: dict[str, jwt.PyJWK] = {}
        self._expires_at = 0.0
        self._refresh_after = 0.0
        self._refresh_failed = False
        self._lock = threading.Lock()

    def _get_signing_key(self, kid: str) -> jwt.PyJWK:
        with self._lock:
            now = time.monotonic()
            if now < self._expires_at and kid in self._keys:
                return self._keys[kid]

            # Limit refreshes across all key IDs, including IDs supplied by untrusted callers.
            if now >= self._refresh_after:
                self._refresh_after = now + _JWKS_MIN_REFRESH_SECONDS
                try:
                    self._keys = _load_signing_keys(self._jwks_url)
                except VerificationUnavailable:
                    self._refresh_failed = True
                    raise
                self._refresh_failed = False
                self._expires_at = time.monotonic() + _JWKS_TTL_SECONDS

            if self._refresh_failed or now >= self._expires_at:
                raise VerificationUnavailable("Supabase signing keys are unavailable")
            if kid not in self._keys:
                raise InvalidAccessToken("Invalid access token")
            return self._keys[kid]

    def verify(self, token: str | None) -> Principal:
        if not isinstance(token, str) or not token or len(token) > _MAX_TOKEN_LENGTH:
            raise InvalidAccessToken("Missing or invalid access token")

        try:
            header = jwt.get_unverified_header(token)
            kid = header.get("kid")
            if header.get("alg") != _ALGORITHM or "crit" in header or not isinstance(kid, str) or not kid:
                raise InvalidAccessToken("Invalid access token")

            claims = jwt.decode(
                token,
                self._get_signing_key(kid),
                algorithms=[_ALGORITHM],
                issuer=self._issuer,
                audience=_AUDIENCE,
                options={"require": ["iss", "aud", "exp", "sub", "role"], "strict_aud": True},
            )
        except (jwt.InvalidTokenError, TypeError, ValueError, OverflowError, RecursionError):
            raise InvalidAccessToken("Invalid access token") from None

        subject = claims["sub"]
        permissions = claims.get("agni_permissions", [])
        assurance_level = claims.get("aal")
        if (
            not isinstance(subject, str) or not subject.strip()
            or claims["role"] != "authenticated"
            or claims.get("is_anonymous", False) is not False
            or any(type(claims[claim]) is not int for claim in ("exp", "nbf", "iat") if claim in claims)
            or not isinstance(permissions, list)
            or any(not isinstance(permission, str) or not permission for permission in permissions)
            or assurance_level not in (None, "aal1", "aal2")
        ):
            raise InvalidAccessToken("Invalid access token")

        return Principal(subject, frozenset(permissions), assurance_level)
