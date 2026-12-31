"""Firebase ID token verification for FastAPI."""

import json
import os
from typing import Optional

import firebase_admin
from firebase_admin import auth as firebase_auth, credentials

_initialized = False


def _ensure_init() -> bool:
    global _initialized
    if _initialized:
        return True
    sa_json = os.getenv("FIREBASE_SERVICE_ACCOUNT")
    if not sa_json:
        print("[Auth] FIREBASE_SERVICE_ACCOUNT not set — auth disabled", flush=True)
        return False
    try:
        sa_dict = json.loads(sa_json)
        cred = credentials.Certificate(sa_dict)
        firebase_admin.initialize_app(cred)
        _initialized = True
        print("[Auth] Firebase Admin initialized", flush=True)
        return True
    except Exception as e:
        print(f"[Auth] Firebase init failed: {e}", flush=True)
        return False


def verified_email(authorization: Optional[str]) -> Optional[str]:
    """The caller's email, only if Firebase has verified it.

    Anyone can sign up with an email and password under an address that is not theirs, so
    anything that grants a role by email must use this, not verify_token.
    """
    if not authorization or not authorization.startswith("Bearer ") or not _ensure_init():
        return None
    try:
        decoded = firebase_auth.verify_id_token(authorization[7:])
    except Exception as e:
        print(f"[Auth] Token verification failed: {e}", flush=True)
        return None
    return decoded.get("email") if decoded.get("email_verified") else None


def verify_token(authorization: Optional[str]) -> Optional[str]:
    """
    Verify a Firebase ID token from the Authorization header.
    Returns a user identifier on success, None on failure or missing token.
    For email users: returns email. For phone users: returns phone number.
    For anonymous users: returns 'anon:<uid>'.
    """
    if not authorization or not authorization.startswith("Bearer "):
        return None
    if not _ensure_init():
        return None
    token = authorization[7:]
    try:
        decoded = firebase_auth.verify_id_token(token)
        # Prefer email, fall back to phone, then anonymous uid
        email = decoded.get("email")
        if email:
            return email
        phone = decoded.get("phone_number")
        if phone:
            return phone
        uid = decoded.get("uid")
        if uid:
            return f"anon:{uid}"
        return None
    except Exception as e:
        print(f"[Auth] Token verification failed: {e}", flush=True)
        return None
