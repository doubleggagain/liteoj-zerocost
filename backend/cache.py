import hashlib
import json
import os
import shutil
import time
import zlib
from typing import Dict, List, Optional

from .config import settings
from .db import execute, fetch_one


def save_compressed_testcases(problem_id: str, testcases: List[Dict[str, str]]) -> Dict[str, int]:
    """Compress all .in/.out pairs for a problem using zlib level 6 into a single Neon BYTEA row."""
    normalized = [
        {"in": str(tc.get("in", "")), "out": str(tc.get("out", ""))}
        for tc in testcases
    ]
    raw_json = json.dumps(normalized, ensure_ascii=False).encode("utf-8")
    raw_bytes = len(raw_json)
    compressed = zlib.compress(raw_json, level=6)
    comp_bytes = len(compressed)
    sha256 = hashlib.sha256(compressed).hexdigest()

    existing = fetch_one(
        "SELECT problem_id FROM problem_testcases WHERE problem_id = %s",
        (problem_id,),
    )
    if existing:
        execute(
            """
            UPDATE problem_testcases
            SET tc_count = %s,
                raw_bytes = %s,
                compressed_bytes = %s,
                sha256 = %s,
                payload = %s,
                updated_at = NOW()
            WHERE problem_id = %s
            """,
            (len(normalized), raw_bytes, comp_bytes, sha256, compressed, problem_id),
        )
    else:
        execute(
            """
            INSERT INTO problem_testcases
            (problem_id, tc_count, raw_bytes, compressed_bytes, sha256, payload)
            VALUES (%s, %s, %s, %s, %s, %s)
            """,
            (problem_id, len(normalized), raw_bytes, comp_bytes, sha256, compressed),
        )

    return {
        "tc_count": len(normalized),
        "raw_bytes": raw_bytes,
        "compressed_bytes": comp_bytes,
    }


def _evict_lru_if_needed() -> None:
    os.makedirs(settings.tc_cache_dir, exist_ok=True)
    max_bytes = settings.tc_cache_max_mb * 1024 * 1024
    entries = []
    total = 0
    for name in os.listdir(settings.tc_cache_dir):
        p = os.path.join(settings.tc_cache_dir, name)
        if os.path.isfile(p):
            st = os.stat(p)
            total += st.st_size
            entries.append((st.st_mtime, st.st_size, p))
    if total <= max_bytes:
        return
    entries.sort(key=lambda x: x[0])
    for _, sz, p in entries:
        try:
            os.remove(p)
            total -= sz
        except OSError:
            pass
        if total <= int(max_bytes * 0.8):
            break


def load_testcases_cached(problem_id: str) -> List[Dict[str, str]]:
    """
    Check 32-byte sha256 in Neon first; if present in Render /tmp/oj_tc_cache,
    skip downloading BYTEA payload completely (0 Neon testcase egress on repeat submissions).
    """
    meta = fetch_one(
        "SELECT sha256, tc_count FROM problem_testcases WHERE problem_id = %s",
        (problem_id,),
    )
    if not meta or int(meta["tc_count"]) == 0:
        return []

    sha = meta["sha256"]
    os.makedirs(settings.tc_cache_dir, exist_ok=True)
    safe_pid = "".join(c if c.isalnum() or c in ("-", "_") else "_" for c in problem_id)
    cache_file = os.path.join(settings.tc_cache_dir, f"{safe_pid}_{sha[:16]}.json")

    if os.path.exists(cache_file):
        try:
            os.utime(cache_file, None)
            with open(cache_file, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            pass

    row = fetch_one(
        "SELECT payload FROM problem_testcases WHERE problem_id = %s",
        (problem_id,),
    )
    if not row or row.get("payload") is None:
        return []

    payload_bytes = bytes(row["payload"])
    raw_json = zlib.decompress(payload_bytes).decode("utf-8")
    data = json.loads(raw_json)

    tmp_file = f"{cache_file}.tmp.{int(time.time() * 1000)}"
    try:
        with open(tmp_file, "w", encoding="utf-8") as f:
            f.write(raw_json)
        os.replace(tmp_file, cache_file)
        _evict_lru_if_needed()
    except Exception:
        if os.path.exists(tmp_file):
            os.remove(tmp_file)

    return data


def invalidate_problem_cache(problem_id: str) -> None:
    if not os.path.exists(settings.tc_cache_dir):
        return
    safe_pid = "".join(c if c.isalnum() or c in ("-", "_") else "_" for c in problem_id)
    prefix = f"{safe_pid}_"
    for name in os.listdir(settings.tc_cache_dir):
        if name.startswith(prefix):
            try:
                os.remove(os.path.join(settings.tc_cache_dir, name))
            except OSError:
                pass
