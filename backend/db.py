import os
import re
import sqlite3
import threading
from contextlib import contextmanager
from typing import Any, Dict, List, Optional, Sequence

from .config import settings

_pool = None
_sqlite_lock = threading.RLock()


def init_db_pool() -> None:
    global _pool
    if settings.is_postgres:
        from psycopg.rows import dict_row
        from psycopg_pool import ConnectionPool

        # min_size=0 + max_idle=60s lets Neon Free scale to zero after 5 minutes of inactivity.
        # prepare_threshold=None ensures full compatibility with Neon PgBouncer (-pooler) endpoints.
        _pool = ConnectionPool(
            conninfo=settings.database_url,
            min_size=0,
            max_size=4,
            max_idle=60.0,
            timeout=30.0,
            check=ConnectionPool.check_connection,
            kwargs={
                "autocommit": True,
                "row_factory": dict_row,
                "prepare_threshold": None,
            },
        )
    else:
        os.makedirs(os.path.dirname(settings.sqlite_path) or ".", exist_ok=True)


def close_db_pool() -> None:
    global _pool
    if _pool is not None:
        _pool.close()
        _pool = None


def _sqlite_adapt_sql(sql: str) -> str:
    adapted = sql.replace("%s", "?")
    adapted = re.sub(r"\bFOR\s+UPDATE\s+SKIP\s+LOCKED\b", "", adapted, flags=re.I)
    adapted = re.sub(r"\bTIMESTAMPTZ\b", "TEXT", adapted, flags=re.I)
    adapted = re.sub(r"\bBYTEA\b", "BLOB", adapted, flags=re.I)
    adapted = re.sub(r"\bBIGSERIAL\s+PRIMARY\s+KEY\b", "INTEGER PRIMARY KEY AUTOINCREMENT", adapted, flags=re.I)
    adapted = re.sub(r"\bSERIAL\s+PRIMARY\s+KEY\b", "INTEGER PRIMARY KEY AUTOINCREMENT", adapted, flags=re.I)
    adapted = re.sub(r"\bNOW\(\)", "CURRENT_TIMESTAMP", adapted, flags=re.I)
    return adapted


@contextmanager
def get_conn():
    if settings.is_postgres:
        if _pool is None:
            init_db_pool()
        with _pool.connection() as conn:
            yield conn
    else:
        with _sqlite_lock:
            conn = sqlite3.connect(settings.sqlite_path, timeout=30.0)
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.execute("PRAGMA foreign_keys=ON;")
            try:
                yield conn
                conn.commit()
            finally:
                conn.close()


def execute(sql: str, params: Sequence[Any] = ()) -> int:
    with get_conn() as conn:
        if settings.is_postgres:
            with conn.cursor() as cur:
                cur.execute(sql, params)
                return cur.rowcount
        else:
            cur = conn.execute(_sqlite_adapt_sql(sql), tuple(params))
            conn.commit()
            return cur.rowcount


def fetch_one(sql: str, params: Sequence[Any] = ()) -> Optional[Dict[str, Any]]:
    with get_conn() as conn:
        if settings.is_postgres:
            with conn.cursor() as cur:
                cur.execute(sql, params)
                row = cur.fetchone()
                return dict(row) if row is not None else None
        else:
            cur = conn.execute(_sqlite_adapt_sql(sql), tuple(params))
            row = cur.fetchone()
            return dict(row) if row is not None else None


def fetch_all(sql: str, params: Sequence[Any] = ()) -> List[Dict[str, Any]]:
    with get_conn() as conn:
        if settings.is_postgres:
            with conn.cursor() as cur:
                cur.execute(sql, params)
                return [dict(r) for r in cur.fetchall()]
        else:
            cur = conn.execute(_sqlite_adapt_sql(sql), tuple(params))
            return [dict(r) for r in cur.fetchall()]


def insert_returning_id(sql: str, params: Sequence[Any] = ()) -> int:
    with get_conn() as conn:
        if settings.is_postgres:
            q = sql if "RETURNING" in sql.upper() else f"{sql.rstrip(';')} RETURNING id"
            with conn.cursor() as cur:
                cur.execute(q, params)
                row = cur.fetchone()
                return int(row["id"])
        else:
            clean_sql = re.sub(r"\s+RETURNING\s+id\s*;?\s*$", "", _sqlite_adapt_sql(sql), flags=re.I)
            cur = conn.execute(clean_sql, tuple(params))
            conn.commit()
            return int(cur.lastrowid)


def claim_next_pending_submission() -> Optional[Dict[str, Any]]:
    """Atomically claim one PENDING submission using FOR UPDATE SKIP LOCKED on Neon Postgres."""
    with get_conn() as conn:
        if settings.is_postgres:
            with conn.transaction():
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        SELECT id, user_id, username, problem_id, lang, code
                        FROM submissions
                        WHERE status = 'PENDING'
                        ORDER BY id ASC
                        LIMIT 1
                        FOR UPDATE SKIP LOCKED
                        """
                    )
                    row = cur.fetchone()
                    if not row:
                        return None
                    cur.execute(
                        "UPDATE submissions SET status = 'JUDGING', updated_at = NOW() WHERE id = %s",
                        (row["id"],),
                    )
                    return dict(row)
        else:
            conn.execute("BEGIN IMMEDIATE")
            cur = conn.execute(
                """
                SELECT id, user_id, username, problem_id, lang, code
                FROM submissions
                WHERE status = 'PENDING'
                ORDER BY id ASC
                LIMIT 1
                """
            )
            row = cur.fetchone()
            if not row:
                conn.commit()
                return None
            conn.execute(
                "UPDATE submissions SET status = 'JUDGING', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (row["id"],),
            )
            conn.commit()
            return dict(row)


def get_storage_metrics() -> Dict[str, Any]:
    """Return exact DB footprint so /ops can monitor Neon's 1 GB (1024 MiB) free tier limit."""
    if settings.is_postgres:
        row = fetch_one("SELECT pg_database_size(current_database()) AS db_bytes")
        db_bytes = int(row["db_bytes"]) if row and row.get("db_bytes") else 0
    else:
        db_bytes = (
            os.path.getsize(settings.sqlite_path)
            if os.path.exists(settings.sqlite_path)
            else 0
        )

    tc_row = fetch_one(
        """
        SELECT COALESCE(SUM(raw_bytes), 0) AS raw_b,
               COALESCE(SUM(compressed_bytes), 0) AS comp_b,
               COALESCE(SUM(tc_count), 0) AS total_tc
        FROM problem_testcases
        """
    ) or {}
    counts = fetch_one(
        """
        SELECT
          (SELECT COUNT(*) FROM problems) AS problems_count,
          (SELECT COUNT(*) FROM users) AS users_count,
          (SELECT COUNT(*) FROM submissions) AS submissions_count
        """
    ) or {}

    return {
        "engine": "Neon PostgreSQL" if settings.is_postgres else "SQLite (Local)",
        "db_bytes": db_bytes,
        "db_mib": round(db_bytes / (1024 * 1024), 2),
        "neon_free_limit_mib": 1024,
        "usage_percent": round((db_bytes / (1024 * 1024 * 1024)) * 100, 2),
        "testcases_raw_mib": round(int(tc_row.get("raw_b", 0)) / (1024 * 1024), 2),
        "testcases_compressed_mib": round(int(tc_row.get("comp_b", 0)) / (1024 * 1024), 2),
        "total_testcases": int(tc_row.get("total_tc", 0)),
        "problems_count": int(counts.get("problems_count", 0)),
        "users_count": int(counts.get("users_count", 0)),
        "submissions_count": int(counts.get("submissions_count", 0)),
    }
