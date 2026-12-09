"""FastAPI dependencies for authenticated AGNIVISION operations."""

from functools import lru_cache
import os
from typing import Annotated

from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

if __package__:
    from .supabase_auth import (
        InsufficientPermissions, InvalidAccessToken, Principal, SupabaseTokenVerifier, VerificationUnavailable,
    )
else:
    from supabase_auth import (
        InsufficientPermissions, InvalidAccessToken, Principal, SupabaseTokenVerifier, VerificationUnavailable,
    )


_bearer = HTTPBearer(auto_error=False)


def _unauthorized() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Valid bearer credentials required",
        headers={"WWW-Authenticate": "Bearer"},
    )


def _verification_unavailable() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail="Authentication temporarily unavailable",
    )


def _require_bearer(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)],
) -> str:
    if credentials is None or not credentials.credentials.strip():
        raise _unauthorized()
    return credentials.credentials


@lru_cache(maxsize=1)
def _verifier_for_issuer(issuer: str) -> SupabaseTokenVerifier:
    return SupabaseTokenVerifier(issuer)


def get_token_verifier() -> SupabaseTokenVerifier:
    """Construct the verifier lazily. Protected-route tests can override this dependency."""
    issuer = os.getenv("AGNI_SUPABASE_ISSUER", "").strip()
    try:
        return _verifier_for_issuer(issuer)
    except ValueError:
        raise _verification_unavailable() from None


def _authenticate(
    token: Annotated[str, Depends(_require_bearer)],
    verifier: Annotated[SupabaseTokenVerifier, Depends(get_token_verifier)],
) -> Principal:
    try:
        return verifier.verify(token)
    except InvalidAccessToken:
        raise _unauthorized() from None
    except VerificationUnavailable:
        raise _verification_unavailable() from None


def require_permission(permission: str, *, require_aal2: bool = False):
    def authorize(principal: Annotated[Principal, Depends(_authenticate)]) -> Principal:
        try:
            principal.require_permission(permission, require_aal2=require_aal2)
        except InsufficientPermissions:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Insufficient permissions or authentication assurance",
            ) from None
        return principal

    return authorize
