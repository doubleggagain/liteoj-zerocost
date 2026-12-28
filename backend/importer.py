"""Bulk importer supporting HydroOJ (.zip with problem.yaml, problem_zh.md, testdata/*.in/*.out) & JSON format."""

import io
import os
import re
import zipfile
from typing import Any, Dict, List, Optional, Tuple

from .cache import invalidate_problem_cache, save_compressed_testcases
from .db import execute, fetch_one


def _natural_key(s: str):
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r"(\d+)", s)]


def _parse_simple_yaml(text: str) -> Dict[str, Any]:
    """Zero-dependency parser for HydroOJ problem.yaml fields (pid, title, tag, time, memory)."""
    out: Dict[str, Any] = {}
    tags: List[str] = []
    in_tag_list = False
    for raw_line in text.splitlines():
        line = raw_line.rstrip()
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if in_tag_list:
            if stripped.startswith("- "):
                tags.append(stripped[2:].strip().strip("'\""))
                continue
            else:
                in_tag_list = False
        if ":" in stripped:
            k, v = stripped.split(":", 1)
            k = k.strip()
            v = v.strip()
            if k == "tag":
                if not v:
                    in_tag_list = True
                elif v.startswith("[") and v.endswith("]"):
                    tags.extend(
                        x.strip().strip("'\"")
                        for x in v[1:-1].split(",")
                        if x.strip()
                    )
                else:
                    tags.append(v.strip("'\""))
            else:
                out[k] = v.strip("'\"")
    if tags:
        out["tags"] = ",".join(tags)
    return out


def _extract_sample_from_md(md: str) -> Tuple[str, str]:
    in_match = re.search(r"```input\d*\s*\n(.*?)```", md, flags=re.S | re.I)
    out_match = re.search(r"```output\d*\s*\n(.*?)```", md, flags=re.S | re.I)
    if in_match and out_match:
        return in_match.group(1).strip("\r\n"), out_match.group(1).strip("\r\n")
    return "", ""


def upsert_problem_with_testcases(
    pid: str,
    title: str,
    statement_md: str,
    testcases: List[Dict[str, str]],
    difficulty: str = "普及-",
    tags: str = "",
    time_limit_ms: int = 1000,
    memory_limit_mb: int = 128,
    sample_in: str = "",
    sample_out: str = "",
    solution_md: str = "",
    is_public: int = 1,
) -> Dict[str, Any]:
    pid = pid.strip()
    if not sample_in and not sample_out:
        s_in, s_out = _extract_sample_from_md(statement_md)
        if s_in or s_out:
            sample_in, sample_out = s_in, s_out
        elif testcases:
            sample_in = testcases[0]["in"][:1024]
            sample_out = testcases[0]["out"][:1024]

    existing = fetch_one("SELECT id FROM problems WHERE id = %s", (pid,))
    if existing:
        execute(
            """
            UPDATE problems
            SET title = %s,
                difficulty = %s,
                tags = %s,
                time_limit_ms = %s,
                memory_limit_mb = %s,
                statement_md = %s,
                sample_in = %s,
                sample_out = %s,
                solution_md = %s,
                is_public = %s,
                updated_at = NOW()
            WHERE id = %s
            """,
            (
                title,
                difficulty,
                tags,
                time_limit_ms,
                memory_limit_mb,
                statement_md,
                sample_in,
                sample_out,
                solution_md,
                is_public,
                pid,
            ),
        )
    else:
        execute(
            """
            INSERT INTO problems
            (id, title, difficulty, tags, time_limit_ms, memory_limit_mb, statement_md, sample_in, sample_out, solution_md, is_public)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            """,
            (
                pid,
                title,
                difficulty,
                tags,
                time_limit_ms,
                memory_limit_mb,
                statement_md,
                sample_in,
                sample_out,
                solution_md,
                is_public,
            ),
        )

    tc_stats = save_compressed_testcases(pid, testcases)
    invalidate_problem_cache(pid)
    return {"id": pid, "title": title, **tc_stats}


def import_hydro_or_standard_zip(
    zip_bytes: bytes,
    target_list_id: Optional[str] = None,
    target_list_title: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Import single or multi-problem HydroOJ / Standard OJ .zip archive.
    Supports:
      - Multi-problem root: <pid>/problem.yaml, <pid>/problem_zh.md, <pid>/testdata/1.in, 1.out, <pid>/solution*.md
      - Single-problem root: problem.yaml, problem_zh.md, testdata/1.in, 1.out
    Optionally attaches all imported problems in order to target_list_id (creating the problem list if needed).
    """
    zf = zipfile.ZipFile(io.BytesIO(zip_bytes))
    names = [n for n in zf.namelist() if not n.endswith("/") and "__MACOSX" not in n]

    # Group files by problem folder prefix (detected by locating problem.yaml or problem_zh.md / problem.md)
    roots = set()
    for n in names:
        base = os.path.basename(n)
        if base in ("problem.yaml", "problem_zh.md", "problem.md"):
            roots.add(os.path.dirname(n))

    if not roots:
        # Fallback: treat top-level directory as a single problem with .in/.out files
        roots = {""}

    imported = []
    for root in sorted(roots, key=_natural_key):
        prefix = f"{root}/" if root else ""
        subfiles = {
            n[len(prefix) :]: n
            for n in names
            if (n.startswith(prefix) if prefix else True)
        }
        # Avoid capturing nested child problems if root == ""
        if root == "" and len(roots) > 1:
            continue

        yaml_meta: Dict[str, Any] = {}
        if "problem.yaml" in subfiles:
            yaml_meta = _parse_simple_yaml(
                zf.read(subfiles["problem.yaml"]).decode("utf-8", errors="replace")
            )

        folder_name = os.path.basename(root) if root else "P_IMPORT"
        pid = str(yaml_meta.get("pid") or folder_name or "P_IMPORT").strip()
        title = str(yaml_meta.get("title") or pid).strip()
        tags = str(yaml_meta.get("tags") or "").strip()

        time_limit_ms = 1000
        memory_limit_mb = 128
        # Also inspect testdata/config.yaml if present
        if "testdata/config.yaml" in subfiles:
            cfg_meta = _parse_simple_yaml(
                zf.read(subfiles["testdata/config.yaml"]).decode("utf-8", errors="replace")
            )
            t_str = str(cfg_meta.get("time", ""))
            m_str = str(cfg_meta.get("memory", ""))
            if t_str.endswith("ms") and t_str[:-2].isdigit():
                time_limit_ms = int(t_str[:-2])
            elif t_str.endswith("s") and t_str[:-1].isdigit():
                time_limit_ms = int(t_str[:-1]) * 1000
            if m_str.lower().endswith("m") and m_str[:-1].isdigit():
                memory_limit_mb = int(m_str[:-1])
            elif m_str.lower().endswith("mb") and m_str[:-2].isdigit():
                memory_limit_mb = int(m_str[:-2])

        statement_md = ""
        for cand in ("problem_zh.md", "problem.md", "statement.md"):
            if cand in subfiles:
                statement_md = zf.read(subfiles[cand]).decode("utf-8", errors="replace")
                break
        if not statement_md:
            statement_md = f"## {title}\n\n请根据输入输出样例完成本题代码实现。"

        solution_md = ""
        for rel, full_n in sorted(subfiles.items()):
            low = rel.lower()
            if low in ("solution.md", "solution_zh.md", "editorial.md") or low.startswith("additional_file/solution") or low.startswith("solutions/"):
                if low.endswith((".md", ".cpp", ".txt")):
                    content = zf.read(full_n).decode("utf-8", errors="replace")
                    if low.endswith(".cpp"):
                        solution_md += f"\n\n### 参考标程\n```cpp\n{content}\n```\n"
                    else:
                        solution_md += f"\n{content}\n"

        # Pair .in and .out/.ans files
        in_map: Dict[str, str] = {}
        out_map: Dict[str, str] = {}
        for rel, full_n in subfiles.items():
            bname = os.path.basename(rel)
            stem, ext = os.path.splitext(bname)
            ext_low = ext.lower()
            if ext_low == ".in":
                in_map[stem] = full_n
            elif ext_low in (".out", ".ans"):
                out_map[stem] = full_n

        testcases: List[Dict[str, str]] = []
        for stem in sorted(set(in_map.keys()) & set(out_map.keys()), key=_natural_key):
            tc_in = zf.read(in_map[stem]).decode("utf-8", errors="replace")
            tc_out = zf.read(out_map[stem]).decode("utf-8", errors="replace")
            testcases.append({"in": tc_in, "out": tc_out})

        if not testcases:
            continue

        info = upsert_problem_with_testcases(
            pid=pid,
            title=title,
            statement_md=statement_md.strip(),
            testcases=testcases,
            difficulty=str(yaml_meta.get("difficulty") or "普及-"),
            tags=tags,
            time_limit_ms=time_limit_ms,
            memory_limit_mb=memory_limit_mb,
            solution_md=solution_md.strip(),
        )
        imported.append(info)

    # Optionally bind imported problems directly to a Problem List (题单)
    bound_list_id = None
    if target_list_id and imported:
        lid = target_list_id.strip()
        existing_list = fetch_one("SELECT id FROM problem_lists WHERE id = %s", (lid,))
        if not existing_list:
            execute(
                "INSERT INTO problem_lists (id, title, category, description, sort_order, is_public) VALUES (%s, %s, %s, %s, %s, 1)",
                (
                    lid,
                    (target_list_title or f"导入题单 {lid}").strip(),
                    "导入专题",
                    f"批量导入自动关联题单（共 {len(imported)} 题）",
                    10,
                ),
            )
        max_row = fetch_one(
            "SELECT COALESCE(MAX(item_order), 0) AS mx FROM problem_list_items WHERE list_id = %s",
            (lid,),
        )
        next_order = int(max_row["mx"]) + 1 if max_row else 1
        for item in imported:
            exists_item = fetch_one(
                "SELECT problem_id FROM problem_list_items WHERE list_id = %s AND problem_id = %s",
                (lid, item["id"]),
            )
            if not exists_item:
                execute(
                    "INSERT INTO problem_list_items (list_id, problem_id, item_order) VALUES (%s, %s, %s)",
                    (lid, item["id"], next_order),
                )
                next_order += 1
        bound_list_id = lid

    return {
        "imported_count": len(imported),
        "problems": imported,
        "bound_list_id": bound_list_id,
    }
