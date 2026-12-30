import asyncio
import json
import os
import re
import secrets
from contextlib import asynccontextmanager
from typing import Any, Dict, List, Optional

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import worker
from .auth import (
    create_ops_session_token,
    create_user_token,
    get_optional_user,
    hash_password,
    require_ops,
    require_user,
    verify_password,
)
from .cache import invalidate_problem_cache, load_testcases_cached
from .config import settings
from .db import (
    close_db_pool,
    execute,
    fetch_all,
    fetch_one,
    get_storage_metrics,
    init_db_pool,
    insert_returning_id,
)
from .importer import import_hydro_or_standard_zip, upsert_problem_with_testcases
from .sandbox import run_custom_input_sync
from .schema import get_all_settings, run_migrations, set_setting
from .seed import ensure_seed_data


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db_pool()
    run_migrations()
    ensure_seed_data()
    worker.start_worker()
    try:
        yield
    finally:
        await worker.stop_worker()
        close_db_pool()


app = FastAPI(title="LiteOJ Zero-Cost Wasm-Judge API", version="2.0.0", lifespan=lifespan)

origins = (
    ["*"]
    if settings.cors_origins == "*"
    else [o.strip() for o in settings.cors_origins.split(",") if o.strip()]
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ------------------------- Pydantic Schemas -------------------------

class AuthRegisterReq(BaseModel):
    username: str = Field(..., min_length=3, max_length=32)
    nickname: str = Field(default="", max_length=32)
    password: str = Field(..., min_length=6, max_length=64)


class AuthLoginReq(BaseModel):
    username: str
    password: str


class RunCustomReq(BaseModel):
    lang: str = Field(..., pattern="^(cpp17|python3)$")
    code: str = Field(..., min_length=1, max_length=65536)
    custom_input: str = Field(default="", max_length=65536)


class SubmitReq(BaseModel):
    problem_id: str
    lang: str = Field(..., pattern="^(cpp17|python3)$")
    code: str = Field(..., min_length=1, max_length=65536)


class WasmCaseDetailReq(BaseModel):
    case: int = Field(..., ge=1, le=200)
    status: str = Field(..., pattern="^(AC|WA|TLE|MLE|RE|OLE|CE|SE)$")
    time_ms: int = Field(default=0, ge=0, le=300000)
    memory_kb: int = Field(default=0, ge=0, le=4194304)
    input: str = Field(default="")
    actual: str = Field(default="")
    expected: str = Field(default="")
    stderr: str = Field(default="")


class SubmitWasmReq(BaseModel):
    problem_id: str = Field(..., min_length=1, max_length=32)
    lang: str = Field(..., pattern="^(cpp17|python3)$")
    code: str = Field(..., min_length=1, max_length=65536)
    status: str = Field(..., pattern="^(AC|WA|TLE|MLE|RE|OLE|CE|SE)$")
    score: int = Field(..., ge=0, le=100)
    time_ms: int = Field(default=0, ge=0, le=300000)
    memory_kb: int = Field(default=0, ge=0, le=4194304)
    compile_msg: str = Field(default="", max_length=12000)
    details: List[WasmCaseDetailReq] = Field(default_factory=list, max_length=200)


class OpsLoginReq(BaseModel):
    ops_token: str


class OpsSettingsReq(BaseModel):
    site_name: Optional[str] = None
    announcement: Optional[str] = None
    allow_register: Optional[str] = None
    allow_guest: Optional[str] = None
    solution_after_ac_only: Optional[str] = None


class OpsCreateUserReq(BaseModel):
    username: str = Field(..., min_length=2, max_length=32)
    nickname: str = Field(default="", max_length=32)
    password: str = Field(..., min_length=4, max_length=64)
    role: str = Field(default="student", pattern="^(student|teacher)$")


class OpsBatchUsersReq(BaseModel):
    prefix: str = Field(..., min_length=1, max_length=20)
    count: int = Field(..., ge=1, le=100)
    start_num: int = Field(default=1, ge=1, le=9999)
    pad_width: int = Field(default=2, ge=1, le=4)
    uniform_password: str = Field(default="", max_length=64)
    nickname_prefix: str = Field(default="学员", max_length=20)


class OpsUpdateUserReq(BaseModel):
    nickname: Optional[str] = None
    new_password: Optional[str] = None
    disabled: Optional[int] = None
    role: Optional[str] = Field(default=None, pattern="^(student|teacher)$")


class TestcaseItem(BaseModel):
    in_data: str = Field(default="", alias="in")
    out_data: str = Field(default="", alias="out")

    model_config = {"populate_by_name": True}


class OpsProblemSaveReq(BaseModel):
    id: str = Field(..., min_length=1, max_length=32)
    title: str = Field(..., min_length=1, max_length=120)
    difficulty: str = Field(default="普及-")
    tags: str = Field(default="")
    time_limit_ms: int = Field(default=1000, ge=100, le=5000)
    memory_limit_mb: int = Field(default=128, ge=16, le=320)
    statement_md: str = Field(..., min_length=1)
    sample_in: str = Field(default="")
    sample_out: str = Field(default="")
    solution_md: str = Field(default="")
    is_public: int = Field(default=1)
    testcases: List[Dict[str, str]] = Field(default_factory=list)


class OpsProblemListSaveReq(BaseModel):
    id: str = Field(..., min_length=1, max_length=32)
    title: str = Field(..., min_length=1, max_length=120)
    category: str = Field(default="专题训练", max_length=40)
    description: str = Field(default="", max_length=500)
    sort_order: int = Field(default=0)
    is_public: int = Field(default=1)
    problem_ids: List[str] = Field(default_factory=list)


# ------------------------- Helper Utilities -------------------------

def _is_teacher_or_admin(user: Optional[Dict[str, Any]], x_ops_token: Optional[str] = None) -> bool:
    if user and user.get("role") in ("teacher", "admin"):
        return True
    if x_ops_token:
        try:
            return bool(require_ops(x_ops_token=x_ops_token))
        except HTTPException:
            return False
    return False


def _truncate_audit_text(text: str, limit: int = 4096) -> str:
    s = str(text or "")
    if len(s) <= limit:
        return s
    return s[:limit] + f"\n... [总长 {len(s)} 字符，仅归档前 {limit} 字符]"


def _get_user_problem_progress(user_id: int) -> Dict[str, Dict[str, Any]]:
    rows = fetch_all(
        """
        SELECT problem_id,
               MAX(CASE WHEN status = 'AC' THEN 1 ELSE 0 END) AS is_ac,
               MAX(score) AS best_score
        FROM submissions
        WHERE user_id = %s
        GROUP BY problem_id
        """,
        (user_id,),
    )
    out: Dict[str, Dict[str, Any]] = {}
    for r in rows:
        out[r["problem_id"]] = {
            "status": "AC" if int(r["is_ac"]) == 1 else "TRIED",
            "best_score": int(r["best_score"] or 0),
        }
    return out


# ------------------------- Public & Student APIs -------------------------

@app.get("/api/health")
def api_health():
    return {
        "ok": True,
        "mode": "browser-wasm",
        "engine": "postgres" if settings.is_postgres else "sqlite",
        "instance": settings.instance_id,
    }


@app.get("/api/bootstrap")
def api_bootstrap(user: Optional[Dict[str, Any]] = Depends(get_optional_user)):
    cfg = get_all_settings()
    return {
        "site_name": cfg.get("site_name", "LiteOJ"),
        "announcement": cfg.get("announcement", ""),
        "judge_mode": "browser_wasm",
        "auth_policy": {
            "allow_register": cfg.get("allow_register", "1") == "1",
            "allow_guest": cfg.get("allow_guest", "1") == "1",
            "solution_after_ac_only": cfg.get("solution_after_ac_only", "0") == "1",
        },
        "user": user,
    }


@app.post("/api/auth/register")
def api_register(req: AuthRegisterReq):
    cfg = get_all_settings()
    if cfg.get("allow_register", "1") != "1":
        raise HTTPException(status_code=403, detail="当前已关闭公开注册，请联系老师分配账号")
    uname = req.username.strip()
    if not re.match(r"^[A-Za-z0-9_.-]+$", uname):
        raise HTTPException(status_code=400, detail="用户名仅支持字母、数字、下划线与短横线")
    if fetch_one("SELECT id FROM users WHERE username = %s", (uname,)):
        raise HTTPException(status_code=409, detail="该用户名已被注册")

    nick = (req.nickname or uname).strip()
    pw_hash = hash_password(req.password)
    uid = insert_returning_id(
        "INSERT INTO users (username, nickname, password_hash, role, is_guest) VALUES (%s, %s, %s, 'student', 0)",
        (uname, nick, pw_hash),
    )
    token = create_user_token(uid, uname, 1)
    user = fetch_one(
        "SELECT id, username, nickname, role, is_guest, solved_count, submit_count FROM users WHERE id = %s",
        (uid,),
    )
    return {"token": token, "user": user}


@app.post("/api/auth/login")
def api_login(req: AuthLoginReq):
    row = fetch_one(
        "SELECT id, username, nickname, password_hash, role, is_guest, disabled, token_version, solved_count, submit_count FROM users WHERE username = %s",
        (req.username.strip(),),
    )
    if not row or not verify_password(req.password, row["password_hash"]):
        raise HTTPException(status_code=401, detail="用户名或密码错误")
    if int(row["disabled"]) == 1:
        raise HTTPException(status_code=403, detail="该账号已被停用，请联系管理员")

    token = create_user_token(int(row["id"]), row["username"], int(row["token_version"]))
    row.pop("password_hash", None)
    return {"token": token, "user": row}


@app.post("/api/auth/guest")
def api_guest():
    cfg = get_all_settings()
    if cfg.get("allow_guest", "1") != "1":
        raise HTTPException(status_code=403, detail="当前未开启游客体验，请使用正式账号登录")

    suffix = secrets.token_hex(3)
    uname = f"guest_{suffix}"
    nick = f"访客_{suffix.upper()}"
    pw_hash = hash_password(secrets.token_hex(12))
    uid = insert_returning_id(
        "INSERT INTO users (username, nickname, password_hash, role, is_guest) VALUES (%s, %s, %s, 'guest', 1)",
        (uname, nick, pw_hash),
    )
    token = create_user_token(uid, uname, 1, ttl_days=7)
    user = fetch_one(
        "SELECT id, username, nickname, role, is_guest, solved_count, submit_count FROM users WHERE id = %s",
        (uid,),
    )
    return {"token": token, "user": user}


@app.get("/api/problems")
def api_list_problems(
    q: str = "",
    difficulty: str = "",
    tag: str = "",
    user: Optional[Dict[str, Any]] = Depends(get_optional_user),
):
    rows = fetch_all(
        """
        SELECT id, title, difficulty, tags, time_limit_ms, memory_limit_mb, accepted_count, submit_count
        FROM problems
        WHERE is_public = 1
        ORDER BY id ASC
        """
    )
    q_low = q.strip().lower()
    tag_low = tag.strip().lower()
    diff = difficulty.strip()

    progress = _get_user_problem_progress(int(user["id"])) if user else {}
    out = []
    for r in rows:
        if diff and r["difficulty"] != diff:
            continue
        if tag_low and tag_low not in r["tags"].lower():
            continue
        if q_low and (q_low not in r["id"].lower() and q_low not in r["title"].lower() and q_low not in r["tags"].lower()):
            continue
        up = progress.get(r["id"], {})
        r["user_status"] = up.get("status", "")
        r["user_best_score"] = up.get("best_score", 0)
        out.append(r)
    return {"problems": out}


@app.get("/api/problems/{problem_id}")
def api_get_problem(
    problem_id: str,
    user: Optional[Dict[str, Any]] = Depends(get_optional_user),
    x_ops_token: Optional[str] = Header(default=None),
):
    row = fetch_one(
        """
        SELECT id, title, difficulty, tags, time_limit_ms, memory_limit_mb,
               statement_md, sample_in, sample_out, solution_md, accepted_count, submit_count
        FROM problems
        WHERE id = %s AND is_public = 1
        """,
        (problem_id,),
    )
    if not row:
        raise HTTPException(status_code=404, detail="题目不存在或未公开")

    cfg = get_all_settings()
    ac_only = cfg.get("solution_after_ac_only", "0") == "1"
    is_teacher = _is_teacher_or_admin(user, x_ops_token)
    user_status = ""
    user_best_score = 0
    if user:
        prog = _get_user_problem_progress(int(user["id"])).get(problem_id, {})
        user_status = prog.get("status", "")
        user_best_score = prog.get("best_score", 0)

    solution_locked = False
    if ac_only and user_status != "AC" and not is_teacher:
        solution_locked = True
        row["solution_md"] = ""

    row["user_status"] = user_status
    row["user_best_score"] = user_best_score
    row["solution_locked"] = solution_locked
    return row


@app.get("/api/problems/{problem_id}/testcases")
def api_get_problem_testcases_for_wasm(
    problem_id: str,
    have_sha256: str = "",
):
    """Silent preload endpoint for browser-side WebAssembly local judging (with SHA-256 conditional cache check)."""
    prob = fetch_one(
        "SELECT id, time_limit_ms, memory_limit_mb FROM problems WHERE id = %s AND is_public = 1",
        (problem_id,),
    )
    if not prob:
        raise HTTPException(status_code=404, detail="题目不存在或未公开")

    meta = fetch_one(
        "SELECT sha256, tc_count FROM problem_testcases WHERE problem_id = %s",
        (problem_id,),
    )
    sha = meta["sha256"] if meta else ""
    tc_count = int(meta["tc_count"]) if meta else 0

    if sha and have_sha256.strip() and have_sha256.strip() == sha:
        return {
            "problem_id": problem_id,
            "sha256": sha,
            "not_modified": True,
            "tc_count": tc_count,
            "time_limit_ms": int(prob["time_limit_ms"]),
            "memory_limit_mb": int(prob["memory_limit_mb"]),
        }

    testcases = load_testcases_cached(problem_id)
    return {
        "problem_id": problem_id,
        "sha256": sha,
        "not_modified": False,
        "tc_count": len(testcases),
        "time_limit_ms": int(prob["time_limit_ms"]),
        "memory_limit_mb": int(prob["memory_limit_mb"]),
        "testcases": testcases,
    }


# ------------------------- Problem Lists (题单) APIs -------------------------

@app.get("/api/lists")
def api_list_problem_lists(user: Optional[Dict[str, Any]] = Depends(get_optional_user)):
    lists = fetch_all(
        """
        SELECT id, title, category, description, sort_order, created_at
        FROM problem_lists
        WHERE is_public = 1
        ORDER BY sort_order ASC, id ASC
        """
    )
    items = fetch_all(
        """
        SELECT pli.list_id, pli.problem_id, pli.item_order
        FROM problem_list_items pli
        JOIN problems p ON p.id = pli.problem_id
        WHERE p.is_public = 1
        ORDER BY pli.list_id ASC, pli.item_order ASC
        """
    )
    progress = _get_user_problem_progress(int(user["id"])) if user else {}
    by_list: Dict[str, List[str]] = {}
    for it in items:
        by_list.setdefault(it["list_id"], []).append(it["problem_id"])

    result = []
    for pl in lists:
        pids = by_list.get(pl["id"], [])
        total = len(pids)
        solved = sum(1 for pid in pids if progress.get(pid, {}).get("status") == "AC")
        pct = int(round((solved * 100.0) / total)) if total > 0 else 0
        result.append(
            {
                **pl,
                "problem_ids": pids,
                "problem_count": total,
                "user_solved_count": solved,
                "progress_pct": pct,
            }
        )
    return {"lists": result}


@app.get("/api/lists/{list_id}")
def api_get_problem_list_detail(
    list_id: str,
    user: Optional[Dict[str, Any]] = Depends(get_optional_user),
):
    pl = fetch_one(
        "SELECT id, title, category, description, sort_order FROM problem_lists WHERE id = %s AND is_public = 1",
        (list_id,),
    )
    if not pl:
        raise HTTPException(status_code=404, detail="题单不存在或未公开")

    problems = fetch_all(
        """
        SELECT p.id, p.title, p.difficulty, p.tags, p.time_limit_ms, p.memory_limit_mb,
               p.accepted_count, p.submit_count, pli.item_order
        FROM problem_list_items pli
        JOIN problems p ON p.id = pli.problem_id
        WHERE pli.list_id = %s AND p.is_public = 1
        ORDER BY pli.item_order ASC, p.id ASC
        """,
        (list_id,),
    )
    progress = _get_user_problem_progress(int(user["id"])) if user else {}
    solved_cnt = 0
    for p in problems:
        up = progress.get(p["id"], {})
        p["user_status"] = up.get("status", "")
        p["user_best_score"] = up.get("best_score", 0)
        if p["user_status"] == "AC":
            solved_cnt += 1

    board_rows = fetch_all(
        """
        SELECT u.id AS user_id,
               u.username,
               u.nickname,
               s.problem_id,
               MAX(CASE WHEN s.status = 'AC' THEN 1 ELSE 0 END) AS is_ac,
               MAX(s.score) AS best_score
        FROM submissions s
        JOIN problem_list_items pli ON pli.problem_id = s.problem_id AND pli.list_id = %s
        JOIN users u ON u.id = s.user_id
        WHERE u.disabled = 0
        GROUP BY u.id, u.username, u.nickname, s.problem_id
        """,
        (list_id,),
    )
    by_user: Dict[int, Dict[str, Any]] = {}
    for r in board_rows:
        uid = int(r["user_id"])
        entry = by_user.setdefault(
            uid,
            {
                "username": r["username"],
                "nickname": r["nickname"],
                "ac_count": 0,
                "total_score": 0,
                "per_problem": {},
            },
        )
        is_ac = int(r["is_ac"]) == 1
        bscore = int(r["best_score"] or 0)
        if is_ac:
            entry["ac_count"] += 1
        entry["total_score"] += bscore
        entry["per_problem"][r["problem_id"]] = {
            "status": "AC" if is_ac else "TRIED",
            "score": bscore,
        }

    leaderboard = sorted(
        by_user.values(),
        key=lambda x: (-x["ac_count"], -x["total_score"], x["username"]),
    )[:50]

    total = len(problems)
    return {
        "list": {
            **pl,
            "problem_count": total,
            "user_solved_count": solved_cnt,
            "progress_pct": int(round((solved_cnt * 100.0) / total)) if total > 0 else 0,
        },
        "problems": problems,
        "leaderboard": leaderboard,
    }


# ------------------------- Browser Wasm Submit & Legacy Fallback APIs -------------------------

@app.post("/api/submit-wasm")
def api_submit_wasm(req: SubmitWasmReq, user: Dict[str, Any] = Depends(require_user)):
    """Store browser-executed WebAssembly judge verdict, student source code, and per-testcase IO audit trail."""
    if len(req.code.encode("utf-8")) > settings.max_source_bytes:
        raise HTTPException(status_code=400, detail="代码长度超出 64 KB 限制")
    prob = fetch_one(
        "SELECT id, solution_md FROM problems WHERE id = %s AND is_public = 1",
        (req.problem_id,),
    )
    if not prob:
        raise HTTPException(status_code=404, detail="题目不存在")

    sanitized_details = []
    for item in req.details:
        entry: Dict[str, Any] = {
            "case": int(item.case),
            "status": item.status,
            "time_ms": int(item.time_ms),
            "memory_kb": int(item.memory_kb),
            "input": _truncate_audit_text(item.input, 4096),
            "actual": _truncate_audit_text(item.actual, 4096),
            "expected": _truncate_audit_text(item.expected, 4096),
        }
        if item.stderr:
            entry["stderr"] = _truncate_audit_text(item.stderr, 1024)
        sanitized_details.append(entry)

    sub_id = insert_returning_id(
        """
        INSERT INTO submissions
        (user_id, username, problem_id, lang, code, status, score, time_ms, memory_kb, compile_msg, details_json)
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
        """,
        (
            int(user["id"]),
            user["username"],
            req.problem_id,
            req.lang,
            req.code,
            req.status,
            int(req.score),
            int(req.time_ms),
            int(req.memory_kb),
            _truncate_audit_text(req.compile_msg, 8000),
            json.dumps(sanitized_details, ensure_ascii=False),
        ),
    )

    worker._refresh_stats(int(user["id"]), req.problem_id)
    updated_user = fetch_one(
        "SELECT id, username, nickname, role, is_guest, solved_count, submit_count FROM users WHERE id = %s",
        (int(user["id"]),),
    )
    updated_prob = fetch_one(
        "SELECT accepted_count, submit_count FROM problems WHERE id = %s",
        (req.problem_id,),
    )
    return {
        "ok": True,
        "submission_id": sub_id,
        "status": req.status,
        "score": req.score,
        "user": updated_user,
        "problem_stats": updated_prob,
        "unlocked_solution_md": prob["solution_md"] if req.status == "AC" else "",
    }


@app.post("/api/run")
async def api_run_custom(req: RunCustomReq, user: Dict[str, Any] = Depends(require_user)):
    if len(req.code.encode("utf-8")) > settings.max_source_bytes:
        raise HTTPException(status_code=400, detail="代码长度超出 64 KB 限制")
    assert worker.judge_semaphore is not None
    async with worker.judge_semaphore:
        res = await asyncio.to_thread(
            run_custom_input_sync,
            req.lang,
            req.code,
            req.custom_input,
        )
    return res


@app.post("/api/submit")
def api_submit(req: SubmitReq, user: Dict[str, Any] = Depends(require_user)):
    if len(req.code.encode("utf-8")) > settings.max_source_bytes:
        raise HTTPException(status_code=400, detail="代码长度超出 64 KB 限制")
    prob = fetch_one("SELECT id FROM problems WHERE id = %s AND is_public = 1", (req.problem_id,))
    if not prob:
        raise HTTPException(status_code=404, detail="题目不存在")

    sub_id = insert_returning_id(
        """
        INSERT INTO submissions (user_id, username, problem_id, lang, code, status)
        VALUES (%s, %s, %s, %s, %s, 'PENDING')
        """,
        (int(user["id"]), user["username"], req.problem_id, req.lang, req.code),
    )
    worker.notify_new_submission()
    return {"submission_id": sub_id, "status": "PENDING"}


@app.get("/api/submissions")
def api_list_submissions(
    problem_id: str = "",
    username: str = "",
    status: str = "",
    mine: int = 0,
    limit: int = Query(default=60, ge=1, le=200),
    user: Optional[Dict[str, Any]] = Depends(get_optional_user),
):
    clauses = ["1=1"]
    params: List[Any] = []
    if problem_id.strip():
        clauses.append("s.problem_id = %s")
        params.append(problem_id.strip())
    if username.strip():
        pat = f"%{username.strip()}%"
        clauses.append("(s.username LIKE %s OR COALESCE(u.nickname, '') LIKE %s)")
        params.extend([pat, pat])
    if status.strip():
        clauses.append("s.status = %s")
        params.append(status.strip())
    if mine == 1:
        if not user:
            return {"submissions": []}
        clauses.append("s.user_id = %s")
        params.append(int(user["id"]))

    params.append(limit)
    where_sql = " AND ".join(clauses)
    rows = fetch_all(
        f"""
        SELECT s.id, s.user_id, s.username, u.nickname, COALESCE(u.role, 'student') AS user_role,
               COALESCE(u.is_guest, 0) AS is_guest, s.problem_id, p.title AS problem_title,
               s.lang, s.status, s.score, s.time_ms, s.memory_kb, s.created_at
        FROM submissions s
        LEFT JOIN users u ON u.id = s.user_id
        LEFT JOIN problems p ON p.id = s.problem_id
        WHERE {where_sql}
        ORDER BY s.id DESC
        LIMIT %s
        """,
        params,
    )
    return {"submissions": rows}


@app.get("/api/submissions/{sub_id}")
def api_get_submission(
    sub_id: int,
    user: Optional[Dict[str, Any]] = Depends(get_optional_user),
    x_ops_token: Optional[str] = Header(default=None),
):
    row = fetch_one(
        """
        SELECT s.id, s.user_id, s.username, COALESCE(u.nickname, s.username) AS nickname,
               s.problem_id, COALESCE(p.title, '') AS problem_title,
               s.lang, s.code, s.status, s.score,
               s.time_ms, s.memory_kb, s.compile_msg, s.details_json, s.created_at
        FROM submissions s
        LEFT JOIN users u ON u.id = s.user_id
        LEFT JOIN problems p ON p.id = s.problem_id
        WHERE s.id = %s
        """,
        (sub_id,),
    )
    if not row:
        raise HTTPException(status_code=404, detail="提交记录不存在")

    is_teacher = _is_teacher_or_admin(user, x_ops_token)
    is_owner = user is not None and int(user["id"]) == int(row["user_id"])
    can_view_code = is_teacher or is_owner
    can_view_case_io = is_teacher

    try:
        raw_details = json.loads(row.pop("details_json") or "[]")
    except Exception:
        raw_details = []

    if can_view_case_io:
        details = raw_details
    else:
        details = [
            {
                "case": d.get("case"),
                "status": d.get("status"),
                "time_ms": d.get("time_ms", 0),
                "memory_kb": d.get("memory_kb", 0),
            }
            for d in raw_details
        ]

    row["details"] = details
    if not can_view_code:
        row["code"] = ""
        row["compile_msg"] = ""
    row["can_view_code"] = can_view_code
    row["can_view_case_io"] = can_view_case_io
    return row


@app.get("/api/leaderboard")
def api_leaderboard():
    rows = fetch_all(
        """
        SELECT username, nickname, role, is_guest, solved_count, submit_count
        FROM users
        WHERE disabled = 0 AND (solved_count > 0 OR submit_count > 0)
        ORDER BY solved_count DESC, submit_count ASC, id ASC
        LIMIT 100
        """
    )
    return {"leaderboard": rows}


# ------------------------- Teaching & Operations (/ops/api/*) -------------------------

@app.post("/ops/api/login")
def ops_login(req: OpsLoginReq):
    require_ops(x_ops_token=req.ops_token)
    return {"ops_session_token": create_ops_session_token()}


@app.get("/ops/api/overview")
def ops_overview(_: bool = Depends(require_ops)):
    return {
        "storage": get_storage_metrics(),
        "settings": get_all_settings(),
    }


@app.post("/ops/api/settings")
def ops_update_settings(req: OpsSettingsReq, _: bool = Depends(require_ops)):
    for field in ("site_name", "announcement", "allow_register", "allow_guest", "solution_after_ac_only"):
        val = getattr(req, field)
        if val is not None:
            set_setting(field, str(val))
    return {"ok": True, "settings": get_all_settings()}


@app.post("/ops/api/purge-guests")
def ops_purge_guests(_: bool = Depends(require_ops)):
    deleted = execute("DELETE FROM users WHERE is_guest = 1")
    return {"ok": True, "deleted_guests": deleted, "storage": get_storage_metrics()}


@app.post("/ops/api/compact-submissions")
def ops_compact_submissions(_: bool = Depends(require_ops)):
    """Trim bulky per-testcase IO strings on older non-AC records to reclaim Neon space if needed."""
    trimmed = execute(
        """
        UPDATE submissions
        SET compile_msg = '', details_json = '[]'
        WHERE status != 'AC' AND status != 'PENDING' AND status != 'JUDGING'
        """
    )
    return {"ok": True, "compacted_rows": trimmed, "storage": get_storage_metrics()}


@app.get("/ops/api/users")
def ops_list_users(
    q: str = "",
    kind: str = "all",
    _: bool = Depends(require_ops),
):
    clauses = ["1=1"]
    params: List[Any] = []
    if kind == "teacher":
        clauses.append("role IN ('teacher', 'admin') AND disabled = 0")
    elif kind == "formal":
        clauses.append("is_guest = 0 AND role = 'student' AND disabled = 0")
    elif kind == "guest":
        clauses.append("is_guest = 1")
    elif kind == "disabled":
        clauses.append("disabled = 1")
    if q.strip():
        clauses.append("(username LIKE %s OR nickname LIKE %s)")
        pat = f"%{q.strip()}%"
        params.extend([pat, pat])

    rows = fetch_all(
        f"""
        SELECT id, username, nickname, role, is_guest, disabled, solved_count, submit_count, created_at
        FROM users
        WHERE {' AND '.join(clauses)}
        ORDER BY CASE WHEN role IN ('teacher', 'admin') THEN 0 ELSE 1 END ASC, id DESC
        LIMIT 300
        """,
        params,
    )
    return {"users": rows}


@app.post("/ops/api/users/create")
def ops_create_user(req: OpsCreateUserReq, _: bool = Depends(require_ops)):
    uname = req.username.strip()
    if fetch_one("SELECT id FROM users WHERE username = %s", (uname,)):
        raise HTTPException(status_code=409, detail=f"账号 {uname} 已存在")
    nick = (req.nickname or uname).strip()
    role = req.role if req.role in ("student", "teacher") else "student"
    uid = insert_returning_id(
        "INSERT INTO users (username, nickname, password_hash, role, is_guest) VALUES (%s, %s, %s, %s, 0)",
        (uname, nick, hash_password(req.password), role),
    )
    return {
        "ok": True,
        "user": {"id": uid, "username": uname, "nickname": nick, "role": role, "password": req.password},
    }


@app.post("/ops/api/users/batch")
def ops_batch_create_users(req: OpsBatchUsersReq, _: bool = Depends(require_ops)):
    created = []
    num = req.start_num
    alphabet = "abcdefghjkmnpqrstuvwxyz23456789"
    while len(created) < req.count and num < req.start_num + 5000:
        num_str = str(num).zfill(req.pad_width)
        uname = f"{req.prefix.strip()}{num_str}"
        num += 1
        if fetch_one("SELECT id FROM users WHERE username = %s", (uname,)):
            continue
        pwd = req.uniform_password.strip() or "".join(secrets.choice(alphabet) for _ in range(8))
        nick = f"{req.nickname_prefix.strip()}{num_str}"
        uid = insert_returning_id(
            "INSERT INTO users (username, nickname, password_hash, role, is_guest) VALUES (%s, %s, %s, 'student', 0)",
            (uname, nick, hash_password(pwd)),
        )
        created.append({"id": uid, "username": uname, "nickname": nick, "password": pwd})
    return {"ok": True, "created": created}


@app.post("/ops/api/users/{user_id}/update")
def ops_update_user(user_id: int, req: OpsUpdateUserReq, _: bool = Depends(require_ops)):
    user = fetch_one("SELECT id FROM users WHERE id = %s", (user_id,))
    if not user:
        raise HTTPException(status_code=404, detail="账号不存在")
    if req.nickname is not None:
        execute("UPDATE users SET nickname = %s WHERE id = %s", (req.nickname.strip(), user_id))
    if req.disabled is not None:
        execute("UPDATE users SET disabled = %s WHERE id = %s", (1 if req.disabled else 0, user_id))
    if req.role is not None:
        execute("UPDATE users SET role = %s, is_guest = 0 WHERE id = %s", (req.role, user_id))
    if req.new_password:
        execute(
            "UPDATE users SET password_hash = %s, token_version = token_version + 1 WHERE id = %s",
            (hash_password(req.new_password), user_id),
        )
    return {"ok": True}


@app.delete("/ops/api/users/{user_id}")
def ops_delete_user(user_id: int, _: bool = Depends(require_ops)):
    execute("DELETE FROM users WHERE id = %s", (user_id,))
    return {"ok": True}


@app.get("/ops/api/problems")
def ops_list_problems(_: bool = Depends(require_ops)):
    rows = fetch_all(
        """
        SELECT p.id, p.title, p.difficulty, p.tags, p.time_limit_ms, p.memory_limit_mb,
               p.is_public, p.accepted_count, p.submit_count,
               COALESCE(tc.tc_count, 0) AS tc_count,
               COALESCE(tc.compressed_bytes, 0) AS compressed_bytes
        FROM problems p
        LEFT JOIN problem_testcases tc ON tc.problem_id = p.id
        ORDER BY p.id ASC
        """
    )
    return {"problems": rows}


@app.get("/ops/api/problems/{problem_id}")
def ops_get_problem(problem_id: str, _: bool = Depends(require_ops)):
    row = fetch_one("SELECT * FROM problems WHERE id = %s", (problem_id,))
    if not row:
        raise HTTPException(status_code=404, detail="题目不存在")
    row["testcases"] = load_testcases_cached(problem_id)
    return row


@app.post("/ops/api/problems")
def ops_save_problem(req: OpsProblemSaveReq, _: bool = Depends(require_ops)):
    if not req.testcases:
        raise HTTPException(status_code=400, detail="请至少配置 1 组测试数据 (.in / .out)")
    info = upsert_problem_with_testcases(
        pid=req.id,
        title=req.title,
        statement_md=req.statement_md,
        testcases=req.testcases,
        difficulty=req.difficulty,
        tags=req.tags,
        time_limit_ms=req.time_limit_ms,
        memory_limit_mb=req.memory_limit_mb,
        sample_in=req.sample_in,
        sample_out=req.sample_out,
        solution_md=req.solution_md,
        is_public=req.is_public,
    )
    return {"ok": True, "problem": info}


@app.delete("/ops/api/problems/{problem_id}")
def ops_delete_problem(problem_id: str, _: bool = Depends(require_ops)):
    execute("DELETE FROM problems WHERE id = %s", (problem_id,))
    invalidate_problem_cache(problem_id)
    return {"ok": True}


@app.get("/ops/api/lists")
def ops_get_lists(_: bool = Depends(require_ops)):
    lists = fetch_all(
        "SELECT id, title, category, description, sort_order, is_public, created_at FROM problem_lists ORDER BY sort_order ASC, id ASC"
    )
    items = fetch_all(
        "SELECT list_id, problem_id, item_order FROM problem_list_items ORDER BY list_id ASC, item_order ASC"
    )
    by_list: Dict[str, List[str]] = {}
    for it in items:
        by_list.setdefault(it["list_id"], []).append(it["problem_id"])
    for pl in lists:
        pl["problem_ids"] = by_list.get(pl["id"], [])
    return {"lists": lists}


@app.post("/ops/api/lists")
def ops_save_list(req: OpsProblemListSaveReq, _: bool = Depends(require_ops)):
    lid = req.id.strip()
    existing = fetch_one("SELECT id FROM problem_lists WHERE id = %s", (lid,))
    if existing:
        execute(
            """
            UPDATE problem_lists
            SET title = %s, category = %s, description = %s, sort_order = %s, is_public = %s, updated_at = NOW()
            WHERE id = %s
            """,
            (req.title.strip(), req.category.strip(), req.description.strip(), req.sort_order, req.is_public, lid),
        )
    else:
        execute(
            """
            INSERT INTO problem_lists (id, title, category, description, sort_order, is_public)
            VALUES (%s, %s, %s, %s, %s, %s)
            """,
            (lid, req.title.strip(), req.category.strip(), req.description.strip(), req.sort_order, req.is_public),
        )

    execute("DELETE FROM problem_list_items WHERE list_id = %s", (lid,))
    seen = set()
    order_idx = 1
    for pid in req.problem_ids:
        clean_pid = pid.strip()
        if not clean_pid or clean_pid in seen:
            continue
        if fetch_one("SELECT id FROM problems WHERE id = %s", (clean_pid,)):
            execute(
                "INSERT INTO problem_list_items (list_id, problem_id, item_order) VALUES (%s, %s, %s)",
                (lid, clean_pid, order_idx),
            )
            seen.add(clean_pid)
            order_idx += 1

    return {"ok": True, "id": lid, "problem_count": len(seen)}


@app.delete("/ops/api/lists/{list_id}")
def ops_delete_list(list_id: str, _: bool = Depends(require_ops)):
    execute("DELETE FROM problem_lists WHERE id = %s", (list_id,))
    return {"ok": True}


@app.post("/ops/api/import-zip")
async def ops_import_zip(
    file: UploadFile = File(...),
    list_id: str = Form(default=""),
    list_title: str = Form(default=""),
    _: bool = Depends(require_ops),
):
    raw = await file.read()
    if len(raw) > 60 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="单次导入压缩包请控制在 60 MB 以内")
    res = await asyncio.to_thread(
        import_hydro_or_standard_zip,
        raw,
        list_id.strip() or None,
        list_title.strip() or None,
    )
    return {"ok": True, **res}


# ------------------------- Optional Local / Standalone Static Hosting -------------------------

FRONTEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "frontend"))
if os.path.isdir(FRONTEND_DIR):
    @app.get("/ops")
    def serve_ops_html():
        return FileResponse(os.path.join(FRONTEND_DIR, "ops.html"))

    app.mount("/", StaticFiles(directory=FRONTEND_DIR, html=True), name="frontend")
