import json
import os
import time
import urllib.request
from typing import Any, Dict, Optional, Set, Tuple

try:
    import jwt
    from jwt import PyJWKClient
except Exception:  # pragma: no cover
    jwt = None
    PyJWKClient = None


class AuthError(Exception):
    def __init__(self, message: str, status_code: int = 401):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


_JWKS_CACHE: Dict[str, Tuple[float, Any]] = {}
_JWKS_TTL_SECONDS = 3600


def _csv_set(env_name: str, default: str = "") -> Set[str]:
    raw = os.environ.get(env_name, default) or ""
    return {item.strip().lower() for item in raw.split(",") if item.strip()}


def _get_jwk_client(tenant_id: str) -> Any:
    if PyJWKClient is None:
        raise AuthError("PyJWT non disponibile nell'ambiente Function.", status_code=500)
    now = time.time()
    cached = _JWKS_CACHE.get(tenant_id)
    if cached and (now - cached[0]) < _JWKS_TTL_SECONDS:
        return cached[1]
    jwks_uri = f"https://login.microsoftonline.com/{tenant_id}/discovery/v2.0/keys"
    client = PyJWKClient(jwks_uri, cache_keys=True)
    _JWKS_CACHE[tenant_id] = (now, client)
    return client


def _extract_bearer_token(auth_header: Optional[str]) -> str:
    if not auth_header:
        raise AuthError("Token Bearer mancante.", status_code=401)
    parts = auth_header.strip().split(" ", 1)
    if len(parts) != 2 or parts[0].lower() != "bearer" or not parts[1].strip():
        raise AuthError("Header Authorization non valido (atteso Bearer).", status_code=401)
    return parts[1].strip()


def _verify_unisa_claims(claims: Dict[str, Any]) -> None:
    allowed_tenants = _csv_set("ENTRA_ALLOWED_TENANTS")
    tid = str(claims.get("tid") or "").strip().lower()
    if allowed_tenants and tid not in allowed_tenants:
        raise AuthError("Tenant Microsoft non autorizzato per DiscOrbit (richiesto UNISA).", status_code=403)

    allowed_domains = _csv_set("ENTRA_ALLOWED_DOMAINS", "studenti.unisa.it,unisa.it")
    email_candidates = [
        str(claims.get("preferred_username") or "").strip().lower(),
        str(claims.get("upn") or "").strip().lower(),
        str(claims.get("email") or "").strip().lower(),
    ]
    emails = [e for e in email_candidates if "@" in e]
    if allowed_domains:
        if not emails:
            raise AuthError("Claim email/UPN mancante nel token.", status_code=403)
        if not any(e.rsplit("@", 1)[1] in allowed_domains for e in emails):
            raise AuthError("Dominio account non autorizzato (richiesto account UNISA).", status_code=403)


def verify_entra_bearer_token(auth_header: Optional[str]) -> Dict[str, Any]:
    if jwt is None:
        raise AuthError("Dipendenza PyJWT mancante.", status_code=500)

    audience = (os.environ.get("ENTRA_AUDIENCE") or os.environ.get("ENTRA_CLIENT_ID") or "").strip()
    if not audience:
        raise AuthError("Configurazione Entra ID incompleta (ENTRA_AUDIENCE mancante).", status_code=500)

    token = _extract_bearer_token(auth_header)

    try:
        unverified_header = jwt.get_unverified_header(token)
        unverified_claims = jwt.decode(
            token,
            options={
                "verify_signature": False,
                "verify_aud": False,
                "verify_iss": False,
                "verify_exp": False,
            },
        )
    except Exception as exc:
        raise AuthError(f"Token JWT malformato: {exc}", status_code=401)

    tid = str(unverified_claims.get("tid") or "").strip()
    if not tid:
        raise AuthError("Claim tid mancante nel token.", status_code=401)

    allowed_tenants = _csv_set("ENTRA_ALLOWED_TENANTS")
    if allowed_tenants and tid.lower() not in allowed_tenants:
        raise AuthError("Tenant Microsoft non autorizzato per DiscOrbit (richiesto UNISA).", status_code=403)

    alg = str(unverified_header.get("alg") or "").upper()
    if alg != "RS256":
        raise AuthError("Algoritmo JWT non consentito.", status_code=401)

    try:
        jwk_client = _get_jwk_client(tid)
        signing_key = jwk_client.get_signing_key_from_jwt(token)
        issuers = [
            f"https://login.microsoftonline.com/{tid}/v2.0",
            f"https://sts.windows.net/{tid}/",
        ]
        claims = jwt.decode(
            token,
            signing_key.key,
            algorithms=["RS256"],
            audience=audience,
            issuer=issuers,
            options={"require": ["exp", "aud", "iss"]},
        )
    except jwt.ExpiredSignatureError:
        raise AuthError("Token scaduto.", status_code=401)
    except jwt.InvalidAudienceError:
        raise AuthError("Audience token non valida.", status_code=401)
    except jwt.InvalidIssuerError:
        raise AuthError("Issuer token non valido.", status_code=401)
    except Exception as exc:
        raise AuthError(f"Verifica token fallita: {exc}", status_code=401)

    _verify_unisa_claims(claims)

    uid = str(claims.get("oid") or claims.get("sub") or "").strip()
    if not uid:
        raise AuthError("Identita utente (oid/sub) assente nel token.", status_code=401)

    return {
        "userId": uid,
        "oid": claims.get("oid"),
        "sub": claims.get("sub"),
        "tid": claims.get("tid"),
        "email": claims.get("preferred_username") or claims.get("upn") or claims.get("email"),
        "name": claims.get("name"),
    }


def resolve_authenticated_user_id(req: Any, requested_user_id: Optional[str] = None) -> Tuple[str, Dict[str, Any]]:
    headers = getattr(req, "headers", {}) or {}
    auth_header = headers.get("Authorization") or headers.get("authorization")
    identity = verify_entra_bearer_token(auth_header)
    token_uid = identity["userId"]

    if requested_user_id is not None:
        req_uid = str(requested_user_id).strip()
        if req_uid and req_uid != token_uid:
            raise AuthError("Accesso negato: userId non corrisponde all'utente autenticato.", status_code=403)

    return token_uid, identity
