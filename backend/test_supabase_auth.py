"""Offline Supabase token verification with synthetic ES256 signing keys."""

import io
import json
import os
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from cryptography.hazmat.primitives.asymmetric import ec
import jwt
import requests

from backend import supabase_auth as auth
from backend.auth_dependencies import _verifier_for_issuer, get_token_verifier


ISSUER = "https://agnivision-test.invalid/auth/v1"
SUBJECT = "618b71bb-1052-4942-86c5-bae2bcd63e04"
FIRST_KID = "test-key-1"
SECOND_KID = "test-key-2"


class TestSupabaseTokenVerifier(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.first_key = ec.generate_private_key(ec.SECP256R1())
        cls.second_key = ec.generate_private_key(ec.SECP256R1())
        cls.first_jwk = cls.public_jwk(cls.first_key, FIRST_KID)
        cls.second_jwk = cls.public_jwk(cls.second_key, SECOND_KID)

    @staticmethod
    def public_jwk(key, kid):
        jwk = jwt.algorithms.ECAlgorithm.to_jwk(key.public_key(), as_dict=True)
        return dict(jwk, kid=kid, alg="ES256", use="sig", key_ops=["verify"])

    def setUp(self):
        self.now = int(time.time())
        self.claims = {
            "iss": ISSUER,
            "aud": "authenticated",
            "sub": SUBJECT,
            "iat": self.now - 60,
            "nbf": self.now - 60,
            "exp": self.now + 600,
            "role": "authenticated",
            "is_anonymous": False,
            "agni_permissions": ["verification:read", "firms:sync"],
            "aal": "aal1",
        }
        self.published_keys = [self.first_jwk]
        self.clock = Mock(return_value=1000.0)
        self.enterContext(patch.object(auth, "time", SimpleNamespace(monotonic=self.clock)))
        self.fetch_jwks = self.enterContext(patch.object(auth.requests, "get", side_effect=self.jwks_response))
        self.verifier = auth.SupabaseTokenVerifier(ISSUER)

    def jwks_response(self, url, **kwargs):
        self.assertEqual(url, ISSUER + "/.well-known/jwks.json")
        response = requests.Response()
        response.status_code = 200
        response.raw = io.BytesIO(json.dumps({"keys": self.published_keys}).encode("utf-8"))
        return response

    def token(self, *, key=None, kid=FIRST_KID, omit=(), **claims):
        payload = dict(self.claims, **claims)
        for name in omit:
            del payload[name]
        headers = {"kid": kid} if kid is not None else None
        return jwt.encode(payload, key if key is not None else self.first_key, algorithm="ES256", headers=headers)

    def test_accepts_valid_es256_signature_and_supabase_claims(self):
        principal = self.verifier.verify(self.token())
        self.assertEqual(principal.subject, SUBJECT)
        self.assertEqual(principal.permissions, frozenset({"verification:read", "firms:sync"}))
        self.assertEqual(principal.assurance_level, "aal1")
        self.fetch_jwks.assert_called_once_with(
            ISSUER + "/.well-known/jwks.json", timeout=(2, 3), allow_redirects=False, stream=True
        )

    def test_rejects_wrong_signing_key_with_known_kid(self):
        with self.assertRaises(auth.InvalidAccessToken):
            self.verifier.verify(self.token(key=self.second_key))

    def test_rejects_wrong_issuer(self):
        with self.assertRaises(auth.InvalidAccessToken):
            self.verifier.verify(self.token(iss="https://other-project.invalid/auth/v1"))

    def test_uses_configured_development_issuer_and_its_jwks_endpoint(self):
        issuer = "https://lfpcpwazmjotprbtgrsn.supabase.co/auth/v1"
        self.fetch_jwks.side_effect = None
        self.fetch_jwks.return_value = self.jwks_response(ISSUER + "/.well-known/jwks.json")
        self.addCleanup(_verifier_for_issuer.cache_clear)
        with patch.dict(os.environ, {"AGNI_SUPABASE_ISSUER": issuer}):
            verifier = get_token_verifier()
            principal = verifier.verify(self.token(iss=issuer, agni_permissions=["verification:read"]))
            self.assertEqual(principal.permissions, frozenset({"verification:read"}))
            with self.assertRaises(auth.InvalidAccessToken):
                verifier.verify(self.token())
        self.fetch_jwks.assert_called_once_with(
            issuer + "/.well-known/jwks.json", timeout=(2, 3), allow_redirects=False, stream=True,
        )

    def test_rejects_wrong_audience(self):
        with self.assertRaises(auth.InvalidAccessToken):
            self.verifier.verify(self.token(aud="other-application"))

    def test_rejects_list_audience_even_if_it_includes_authenticated(self):
        with self.assertRaises(auth.InvalidAccessToken):
            self.verifier.verify(self.token(aud=["authenticated", "other-application"]))

    def test_rejects_expired_token(self):
        with self.assertRaises(auth.InvalidAccessToken):
            self.verifier.verify(self.token(exp=self.now - 30))

    def test_rejects_future_not_before(self):
        with self.assertRaises(auth.InvalidAccessToken):
            self.verifier.verify(self.token(nbf=self.now + 300))

    def test_rejects_missing_subject(self):
        with self.assertRaises(auth.InvalidAccessToken):
            self.verifier.verify(self.token(omit=("sub",)))

    def test_rejects_invalid_subject(self):
        for subject in (" ", 1234):
            with self.subTest(subject=subject), self.assertRaises(auth.InvalidAccessToken):
                self.verifier.verify(self.token(sub=subject))

    def test_rejects_wrong_role(self):
        with self.assertRaises(auth.InvalidAccessToken):
            self.verifier.verify(self.token(role="service_role"))

    def test_rejects_anonymous_authenticated_role_token(self):
        with self.assertRaises(auth.InvalidAccessToken):
            self.verifier.verify(self.token(is_anonymous=True))

    def test_rejects_unsupported_algorithm_before_fetching_keys(self):
        token = jwt.encode(self.claims, b"synthetic-hmac-key-for-testing-only", algorithm="HS256", headers={"kid": FIRST_KID})
        with self.assertRaises(auth.InvalidAccessToken):
            self.verifier.verify(token)
        self.fetch_jwks.assert_not_called()

    def test_rejects_missing_kid_before_fetching_keys(self):
        with self.assertRaises(auth.InvalidAccessToken):
            self.verifier.verify(self.token(kid=None))
        self.fetch_jwks.assert_not_called()

    def test_rejects_unknown_kid_and_throttles_refresh(self):
        for kid in ("unknown-key-1", "unknown-key-2"):
            with self.subTest(kid=kid), self.assertRaises(auth.InvalidAccessToken):
                self.verifier.verify(self.token(kid=kid))
        self.fetch_jwks.assert_called_once()

    def test_rejects_malformed_token(self):
        with self.assertRaises(auth.InvalidAccessToken):
            self.verifier.verify("not.a-jwt.!")
        self.fetch_jwks.assert_not_called()

    def test_rejects_insufficient_permissions(self):
        principal = self.verifier.verify(self.token())
        with self.assertRaises(auth.InsufficientPermissions):
            principal.require_permission("maintenance:backfill")

    def test_rejects_malformed_top_level_permissions(self):
        for permissions in ("verification:read", {"verification:read": True}, ["verification:read", 1]):
            with self.subTest(permissions=permissions), self.assertRaises(auth.InvalidAccessToken):
                self.verifier.verify(self.token(agni_permissions=permissions))

    def test_fails_closed_when_jwks_has_ambiguous_key_ids(self):
        self.published_keys = [self.first_jwk, {**self.second_jwk, "kid": FIRST_KID}]
        with self.assertRaises(auth.VerificationUnavailable):
            self.verifier.verify(self.token())

    def test_ignores_user_metadata_as_a_permission_source(self):
        token = self.token(omit=("agni_permissions",), user_metadata={"agni_permissions": ["firms:sync"]})
        principal = self.verifier.verify(token)
        self.assertEqual(principal.permissions, frozenset())
        with self.assertRaises(auth.InsufficientPermissions):
            principal.require_permission("firms:sync")

    def test_rejects_aal1_when_aal2_is_required(self):
        principal = self.verifier.verify(self.token())
        principal.require_permission("firms:sync")
        with self.assertRaises(auth.InsufficientPermissions):
            principal.require_permission("firms:sync", require_aal2=True)

    def test_accepts_aal2_with_permission(self):
        principal = self.verifier.verify(self.token(aal="aal2"))
        principal.require_permission("firms:sync", require_aal2=True)
        with self.assertRaises(auth.InsufficientPermissions):
            principal.require_permission("maintenance:backfill", require_aal2=True)

    def test_key_rotation_refreshes_jwks_and_drops_retired_key(self):
        original = self.token()
        rotated = self.token(key=self.second_key, kid=SECOND_KID)
        self.verifier.verify(original)

        self.published_keys = [self.first_jwk, self.second_jwk]
        self.clock.return_value += 31
        self.assertEqual(self.verifier.verify(rotated).subject, SUBJECT)
        self.assertEqual(self.fetch_jwks.call_count, 2)

        self.published_keys = [self.second_jwk]
        self.clock.return_value += 301
        with self.assertRaises(auth.InvalidAccessToken):
            self.verifier.verify(original)
        self.assertEqual(self.verifier.verify(rotated).subject, SUBJECT)
        self.assertEqual(self.fetch_jwks.call_count, 3)

    def test_jwks_outage_uses_fresh_cache_and_fails_closed_after_expiry(self):
        token = self.token()
        self.verifier.verify(token)
        self.fetch_jwks.side_effect = requests.Timeout("synthetic JWKS outage")
        self.clock.return_value += 100
        self.assertEqual(self.verifier.verify(token).subject, SUBJECT)
        self.fetch_jwks.assert_called_once()

        self.clock.return_value += 201
        for _ in range(2):
            with self.assertRaises(auth.VerificationUnavailable):
                self.verifier.verify(token)
        self.assertEqual(self.fetch_jwks.call_count, 2)
