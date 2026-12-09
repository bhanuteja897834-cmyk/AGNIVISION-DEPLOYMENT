"""Synthetic identities for authorization and existing API regression tests."""

from contextlib import contextmanager
import time
from unittest.mock import patch

from cryptography.hazmat.primitives.asymmetric import ec
import jwt

if __package__:
    from . import supabase_auth
    from .auth_dependencies import get_token_verifier
else:
    import supabase_auth
    from auth_dependencies import get_token_verifier


ISSUER = "https://agnivision-test.invalid/auth/v1"
KID = "route-test-key"


class SyntheticAuth:
    def __init__(self):
        self._private_key = ec.generate_private_key(ec.SECP256R1())
        self.verifier = supabase_auth.SupabaseTokenVerifier(ISSUER)
        self.public_key = jwt.PyJWK.from_dict(
            jwt.algorithms.ECAlgorithm.to_jwk(self._private_key.public_key(), as_dict=True),
            algorithm="ES256",
        )

    def headers(
        self,
        *permissions: str,
        aal: str = "aal1",
        subject: str = "618b71bb-1052-4942-86c5-bae2bcd63e04",
        issuer: str = ISSUER,
    ) -> dict[str, str]:
        now = int(time.time())
        token = jwt.encode(
            {
                "iss": issuer,
                "aud": "authenticated",
                "sub": subject,
                "exp": now + 900,
                "nbf": now - 30,
                "role": "authenticated",
                "is_anonymous": False,
                "agni_permissions": list(permissions),
                "aal": aal,
            },
            self._private_key,
            algorithm="ES256",
            headers={"kid": KID},
        )
        return {"Authorization": f"Bearer {token}"}


@contextmanager
def synthetic_auth(app):
    authorization = SyntheticAuth()

    def signing_keys(url):
        if url != f"{ISSUER}/.well-known/jwks.json":
            raise AssertionError("Unexpected issuer in offline route test")
        return {KID: authorization.public_key}

    with (
        patch.dict(app.dependency_overrides, {get_token_verifier: lambda: authorization.verifier}),
        patch.object(supabase_auth, "_load_signing_keys", side_effect=signing_keys),
    ):
        yield authorization
