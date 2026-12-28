import base64
import hashlib
import hmac
import json
import secrets
import time
from typing import Any, Dict, Optional

from fastapi import Header, HTTPException

from .config import settings
from .db import fetch_one


def hash_password(password: str, salt: Optional[str] = None) -> str:
    s = salt or secrets.token_hex(12)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), s.encode("utf-8"), 120_000)
    return f"pbkdf2${s}${dk.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        algo, salt, _ = stored_hash.split("$", 2)
        if algo != "pbkdf2":
            return False
        expected = hash_password(password, salt)
        return hmac.compare_digest(expected, stored_hash)
    except Exception:
        return False


def _sign_payload(payload: Dict[str, Any], scope: str) -> str:
    body = base64.urlsafe_b64encode(
        json.dumps(payload, separators=(",", ":")).encode("utf-8")
    ).decode("ascii").rstrip("=")
    key = f"{settings.secret_key}::{scope}".encode("utf-8")
    sig = hmac.new(key, body.encode("ascii"), hashlib.sha256).hexdigest()
    return f"{body}.{sig}"


def _verify_payload(token: str, scope: str) -> Optional[Dict[str, Any]]:
    if not token or "." not in token:
        return None
    body, sig = token.rsplit(".", 1)
    key = f"{settings.secret_key}::{scope}".encode("utf-8")
    expected_sig = hmac.new(key, body.encode("ascii"), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig, expected_sig):
        return None
    pad = "=" * (-len(body) % 4)
    try:
        data = json.loads(base64.urlsafe_b64decode(body + pad).decode("utf-8"))
        if data.get("exp", 0) < int(time.time()):
            return None
        return data
    except Exception:
        return None


def create_user_token(user_id: int, username: str, token_version: int, ttl_days: int = 30) -> str:
    return _sign_payload(
        {
            "uid": user_id,
            "u": username,
            "tv": token_version,
            "exp": int(time.time()) + ttl_days * 86400,
        },
        scope="user",
    )


def create_ops_session_token(ttl_hours: int = 72) -> str:
    return _sign_payload(
        {"ops": True, "exp": int(time.time()) + ttl_hours * 3600},
        scope="ops",
    )


def get_optional_user(authorization: Optional[str] = Header(default=None)) -> Optional[Dict[str, Any]]:
    if not authorization:
        return None
    token = authorization.replace("Bearer ", "").strip()
    data = _verify_payload(token, scope="user")
    if not data:
        return None
    user = fetch_one(
        "SELECT id, username, nickname, role, is_guest, disabled, token_version, solved_count, submit_count FROM users WHERE id = %s",
        (data["uid"],),
    )
    if not user or int(user["disabled"]) == 1:
        return None
    if int(user["token_version"]) != int(data.get("tv", 1)):
        return None
    return user


def require_user(authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    user = get_optional_user(authorization)
    if not user:
        raise HTTPException(status_code=401, detail="请先登录账号或开启游客体验")
    return user


def require_ops(x_ops_token: Optional[str] = Header(default=None), authorization: Optional[str] = Header(default=None)) -> bool:
    raw = (x_ops_token or "").strip()
    if not raw and authorization:
        raw = authorization.replace("Bearer ", "").strip()
    if not raw:
        raise HTTPException(status_code=401, detail="缺少管理端凭证")
    if hmac.compare_digest(raw, settings.ops_token):
        return True
    if _verify_payload(raw, scope="ops"):
        return True
    raise HTTPException(status_code=403, detail="OPS_TOKEN 无效或会话已过期")
