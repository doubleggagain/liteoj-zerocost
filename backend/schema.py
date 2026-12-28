from typing import Dict

from .db import execute, fetch_all


SCHEMA_STATEMENTS = [
    """
    CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT NOW()
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        username TEXT NOT NULL UNIQUE,
        nickname TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'student',
        is_guest INTEGER NOT NULL DEFAULT 0,
        disabled INTEGER NOT NULL DEFAULT 0,
        token_version INTEGER NOT NULL DEFAULT 1,
        solved_count INTEGER NOT NULL DEFAULT 0,
        submit_count INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ DEFAULT NOW()
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS problems (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        difficulty TEXT NOT NULL DEFAULT '入门',
        tags TEXT NOT NULL DEFAULT '',
        time_limit_ms INTEGER NOT NULL DEFAULT 1000,
        memory_limit_mb INTEGER NOT NULL DEFAULT 128,
        statement_md TEXT NOT NULL,
        sample_in TEXT NOT NULL DEFAULT '',
        sample_out TEXT NOT NULL DEFAULT '',
        solution_md TEXT NOT NULL DEFAULT '',
        is_public INTEGER NOT NULL DEFAULT 1,
        accepted_count INTEGER NOT NULL DEFAULT 0,
        submit_count INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS problem_testcases (
        problem_id TEXT PRIMARY KEY REFERENCES problems(id) ON DELETE CASCADE,
        tc_count INTEGER NOT NULL DEFAULT 0,
        raw_bytes INTEGER NOT NULL DEFAULT 0,
        compressed_bytes INTEGER NOT NULL DEFAULT 0,
        sha256 TEXT NOT NULL,
        payload BYTEA NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT NOW()
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS problem_lists (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT '专题训练',
        description TEXT NOT NULL DEFAULT '',
        sort_order INTEGER NOT NULL DEFAULT 0,
        is_public INTEGER NOT NULL DEFAULT 1,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS problem_list_items (
        list_id TEXT NOT NULL REFERENCES problem_lists(id) ON DELETE CASCADE,
        problem_id TEXT NOT NULL REFERENCES problems(id) ON DELETE CASCADE,
        item_order INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (list_id, problem_id)
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS submissions (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        username TEXT NOT NULL,
        problem_id TEXT NOT NULL REFERENCES problems(id) ON DELETE CASCADE,
        lang TEXT NOT NULL,
        code TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING',
        score INTEGER NOT NULL DEFAULT 0,
        time_ms INTEGER NOT NULL DEFAULT 0,
        memory_kb INTEGER NOT NULL DEFAULT 0,
        compile_msg TEXT NOT NULL DEFAULT '',
        details_json TEXT NOT NULL DEFAULT '[]',
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_plist_items_order ON problem_list_items(list_id, item_order)",
    "CREATE INDEX IF NOT EXISTS idx_submissions_status_id ON submissions(status, id)",
    "CREATE INDEX IF NOT EXISTS idx_submissions_user_prob ON submissions(user_id, problem_id, status)",
    "CREATE INDEX IF NOT EXISTS idx_submissions_created ON submissions(id DESC)",
]

DEFAULT_SETTINGS: Dict[str, str] = {
    "site_name": "LiteOJ 零成本在线评测平台",
    "allow_register": "1",
    "allow_guest": "1",
    "solution_after_ac_only": "0",
    "announcement": "支持 C++17 (-O2) 与 Python 3 在线评测及专题题单闯关；若遇 Render 休眠唤醒约需 35 秒。",
}


def run_migrations() -> None:
    for stmt in SCHEMA_STATEMENTS:
        execute(stmt)
    existing = {r["key"]: r["value"] for r in fetch_all("SELECT key, value FROM settings")}
    for k, v in DEFAULT_SETTINGS.items():
        if k not in existing:
            execute("INSERT INTO settings (key, value) VALUES (%s, %s)", (k, v))


def get_all_settings() -> Dict[str, str]:
    rows = fetch_all("SELECT key, value FROM settings")
    merged = dict(DEFAULT_SETTINGS)
    for r in rows:
        merged[r["key"]] = r["value"]
    return merged


def set_setting(key: str, value: str) -> None:
    existing = fetch_all("SELECT key FROM settings WHERE key = %s", (key,))
    if existing:
        execute(
            "UPDATE settings SET value = %s, updated_at = NOW() WHERE key = %s",
            (value, key),
        )
    else:
        execute("INSERT INTO settings (key, value) VALUES (%s, %s)", (key, value))
