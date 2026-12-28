import json
import math
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
from typing import Any, Dict, List, Tuple

from .config import settings

# Block compile-time local file inclusion / assembly file leaks (#include "/etc/passwd", .incbin)
FORBIDDEN_CPP_PATTERNS = [
    (re.compile(r'#\s*include\s*[<"]\s*/'), '禁止在 #include 中引用绝对路径'),
    (re.compile(r'#\s*include\s*[<"][^>"]*\.\.'), '禁止在 #include 中使用父目录跳转 (..)'),
    (re.compile(r'\.incbin\b'), '禁止使用内联汇编 .incbin 指令'),
    (re.compile(r'#\s*embed\b'), '禁止使用 #embed 预编译指令'),
]


def normalize_oj_output(text: str) -> str:
    """Standard OI output comparison: strip trailing whitespace on each line and trailing empty lines."""
    lines = [line.rstrip() for line in text.replace("\r\n", "\n").replace("\r", "\n").split("\n")]
    while lines and lines[-1] == "":
        lines.pop()
    return "\n".join(lines)


def check_cpp_source_safety(code: str) -> Tuple[bool, str]:
    for regex, reason in FORBIDDEN_CPP_PATTERNS:
        if regex.search(code):
            return False, f"Compile Security Policy Violation: {reason}"
    return True, ""


def compile_source(lang: str, code: str, workdir: str) -> Tuple[bool, List[str], str]:
    """Compile C++17 or syntax-check Python 3 inside an isolated temp directory."""
    if lang == "cpp17":
        ok, reason = check_cpp_source_safety(code)
        if not ok:
            return False, [], reason
        src_path = os.path.join(workdir, "main.cpp")
        bin_path = os.path.join(workdir, "main_bin")
        with open(src_path, "w", encoding="utf-8") as f:
            f.write(code)

        def _compile_limits() -> None:
            import resource

            as_bytes = 384 * 1024 * 1024
            fsize_bytes = 24 * 1024 * 1024
            resource.setrlimit(resource.RLIMIT_AS, (as_bytes, as_bytes))
            resource.setrlimit(resource.RLIMIT_FSIZE, (fsize_bytes, fsize_bytes))

        try:
            proc = subprocess.run(
                [
                    "g++",
                    "-O2",
                    "-std=c++17",
                    "-DONLINE_JUDGE",
                    "-fmax-errors=5",
                    "-fno-diagnostics-color",
                    src_path,
                    "-o",
                    bin_path,
                    "-lm",
                ],
                cwd=workdir,
                capture_output=True,
                text=True,
                timeout=settings.compile_timeout_sec,
                env={"PATH": "/usr/local/bin:/usr/bin:/bin", "LANG": "C.UTF-8", "TMPDIR": workdir},
                preexec_fn=_compile_limits,
            )
        except subprocess.TimeoutExpired:
            return False, [], "编译超时 (Compile Time Limit Exceeded: 禁止构造模板元编程编译炸弹)"

        if proc.returncode != 0 or not os.path.exists(bin_path):
            msg = (proc.stderr or proc.stdout or "Compilation failed")[:4000]
            return False, [], msg
        os.chmod(bin_path, 0o755)
        return True, [bin_path], ""

    elif lang == "python3":
        src_path = os.path.join(workdir, "solution.py")
        with open(src_path, "w", encoding="utf-8") as f:
            f.write(code)
        try:
            proc = subprocess.run(
                [sys.executable, "-I", "-B", "-m", "py_compile", src_path],
                cwd=workdir,
                capture_output=True,
                text=True,
                timeout=5.0,
                env={"PATH": "/usr/local/bin:/usr/bin:/bin", "LANG": "C.UTF-8"},
            )
        except subprocess.TimeoutExpired:
            return False, [], "Python 语法检查超时"
        if proc.returncode != 0:
            return False, [], (proc.stderr or proc.stdout or "SyntaxError")[:4000]
        os.chmod(src_path, 0o644)
        return True, [sys.executable, "-I", "-B", src_path], ""

    else:
        return False, [], f"不支持的编程语言: {lang}"


def run_single_case(
    cmd: List[str],
    input_data: str,
    time_limit_ms: int,
    memory_limit_mb: int,
    case_dir: str,
    lang: str,
) -> Dict[str, Any]:
    """Run one testcase through runner_wrapper and classify verdict."""
    os.makedirs(case_dir, mode=0o755, exist_ok=True)
    if os.geteuid() == 0:
        os.chmod(case_dir, 0o777)

    meta_dir = tempfile.mkdtemp(prefix="oj_meta_")
    try:
        stdin_path = os.path.join(meta_dir, "in.txt")
        stdout_path = os.path.join(meta_dir, "out.txt")
        stderr_path = os.path.join(meta_dir, "err.txt")
        metrics_path = os.path.join(meta_dir, "metrics.json")

        with open(stdin_path, "w", encoding="utf-8") as f:
            f.write(input_data)

        cpu_limit_sec = max(1, math.ceil(time_limit_ms / 1000.0) + 1)
        wall_limit_sec = max(5.0, (time_limit_ms / 1000.0) * 8.0)
        overhead_mb = 64 if lang == "python3" else 48
        as_limit_bytes = (memory_limit_mb + overhead_mb) * 1024 * 1024
        fsize_limit_bytes = 32 * 1024 * 1024

        wrapper_cfg = {
            "cmd": cmd,
            "cwd": case_dir,
            "stdin_path": stdin_path,
            "stdout_path": stdout_path,
            "stderr_path": stderr_path,
            "metrics_path": metrics_path,
            "time_limit_ms": time_limit_ms,
            "cpu_limit_sec": cpu_limit_sec,
            "wall_limit_sec": wall_limit_sec,
            "as_limit_bytes": as_limit_bytes,
            "fsize_limit_bytes": fsize_limit_bytes,
            "nproc_limit": 8,
        }

        wrapper_script = os.path.join(os.path.dirname(__file__), "runner_wrapper.py")
        subprocess.run(
            [sys.executable, wrapper_script, json.dumps(wrapper_cfg)],
            capture_output=True,
            text=True,
            timeout=wall_limit_sec + 4.0,
        )

        if not os.path.exists(metrics_path):
            return {
                "verdict": "RE",
                "time_ms": 0,
                "memory_kb": 0,
                "stdout": "",
                "stderr": "Sandbox execution failed to produce metrics",
            }

        with open(metrics_path, "r", encoding="utf-8") as mf:
            m = json.load(mf)

        out_text = ""
        if os.path.exists(stdout_path):
            with open(stdout_path, "r", encoding="utf-8", errors="replace") as of:
                out_text = of.read(2 * 1024 * 1024)

        err_text = ""
        if os.path.exists(stderr_path):
            with open(stderr_path, "r", encoding="utf-8", errors="replace") as ef:
                err_text = ef.read(4096)

        cpu_ms = int(m["cpu_ms"])
        rss_kb = int(m["rss_kb"])
        sig = int(m["signal"])
        exit_code = int(m["exit_code"])
        wall_timed_out = bool(m["wall_timed_out"])

        mem_limit_kb = memory_limit_mb * 1024
        effective_rss_kb = max(256, rss_kb - 9216) if lang == "python3" else rss_kb

        if effective_rss_kb > mem_limit_kb:
            verdict = "MLE"
        elif "MemoryError" in err_text or "bad_alloc" in err_text:
            verdict = "MLE"
        elif wall_timed_out or sig == signal.SIGXCPU or cpu_ms > time_limit_ms:
            verdict = "TLE"
            cpu_ms = max(cpu_ms, time_limit_ms)
        elif sig == signal.SIGXFSZ:
            verdict = "OLE"
        elif sig != 0 or exit_code != 0:
            if sig in (signal.SIGABRT, signal.SIGSEGV, signal.SIGKILL) and rss_kb >= int(mem_limit_kb * 0.85):
                verdict = "MLE"
            else:
                verdict = "RE"
        else:
            verdict = "OK"

        return {
            "verdict": verdict,
            "time_ms": cpu_ms,
            "memory_kb": effective_rss_kb,
            "stdout": out_text,
            "stderr": err_text,
        }
    finally:
        shutil.rmtree(meta_dir, ignore_errors=True)


def judge_submission_sync(
    lang: str,
    code: str,
    testcases: List[Dict[str, str]],
    time_limit_ms: int,
    memory_limit_mb: int,
) -> Dict[str, Any]:
    """
    Compile once and evaluate all testcases sequentially.
    Includes infinite-loop queue protection for Render 0.1 CPU: if 2 consecutive cases hit hard TLE,
    remaining larger cases short-circuit as TLE so one while(1) bug never stalls the class queue.
    """
    if not testcases:
        return {
            "status": "SE",
            "score": 0,
            "time_ms": 0,
            "memory_kb": 0,
            "compile_msg": "该题目尚未配置测试数据",
            "details": [],
        }

    workdir = tempfile.mkdtemp(prefix="oj_build_")
    if os.geteuid() == 0:
        os.chmod(workdir, 0o755)
    try:
        ok, cmd, compile_msg = compile_source(lang, code, workdir)
        if not ok:
            return {
                "status": "CE",
                "score": 0,
                "time_ms": 0,
                "memory_kb": 0,
                "compile_msg": compile_msg,
                "details": [],
            }

        details = []
        passed = 0
        max_time_ms = 0
        max_mem_kb = 0
        first_fail_status = None
        consecutive_tle = 0

        for idx, tc in enumerate(testcases, start=1):
            if consecutive_tle >= 2:
                details.append(
                    {
                        "case": idx,
                        "status": "TLE",
                        "time_ms": time_limit_ms,
                        "memory_kb": max_mem_kb,
                    }
                )
                continue

            case_dir = os.path.join(workdir, f"run_{idx}")
            res = run_single_case(
                cmd=cmd,
                input_data=tc["in"],
                time_limit_ms=time_limit_ms,
                memory_limit_mb=memory_limit_mb,
                case_dir=case_dir,
                lang=lang,
            )
            shutil.rmtree(case_dir, ignore_errors=True)

            max_time_ms = max(max_time_ms, res["time_ms"])
            max_mem_kb = max(max_mem_kb, res["memory_kb"])

            if res["verdict"] == "OK":
                consecutive_tle = 0
                if normalize_oj_output(res["stdout"]) == normalize_oj_output(tc["out"]):
                    case_status = "AC"
                    passed += 1
                else:
                    case_status = "WA"
            else:
                case_status = res["verdict"]
                if case_status == "TLE":
                    consecutive_tle += 1
                else:
                    consecutive_tle = 0

            if case_status != "AC" and first_fail_status is None:
                first_fail_status = case_status

            details.append(
                {
                    "case": idx,
                    "status": case_status,
                    "time_ms": res["time_ms"],
                    "memory_kb": res["memory_kb"],
                }
            )

        total = len(testcases)
        score = 100 if passed == total else int(round((passed * 100.0) / total))
        overall_status = "AC" if passed == total else (first_fail_status or "WA")

        return {
            "status": overall_status,
            "score": score,
            "time_ms": max_time_ms,
            "memory_kb": max_mem_kb,
            "compile_msg": "",
            "details": details,
        }
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


def run_custom_input_sync(
    lang: str,
    code: str,
    custom_input: str,
    time_limit_ms: int = 2000,
    memory_limit_mb: int = 128,
) -> Dict[str, Any]:
    """Compile and run custom input online ('自测运行') without touching submission history."""
    workdir = tempfile.mkdtemp(prefix="oj_custom_")
    if os.geteuid() == 0:
        os.chmod(workdir, 0o755)
    try:
        ok, cmd, compile_msg = compile_source(lang, code, workdir)
        if not ok:
            return {
                "status": "CE",
                "time_ms": 0,
                "memory_kb": 0,
                "output": "",
                "stderr": compile_msg,
            }
        case_dir = os.path.join(workdir, "run_custom")
        res = run_single_case(
            cmd=cmd,
            input_data=custom_input[:65536],
            time_limit_ms=min(time_limit_ms, 3000),
            memory_limit_mb=min(memory_limit_mb, 256),
            case_dir=case_dir,
            lang=lang,
        )
        return {
            "status": "OK" if res["verdict"] == "OK" else res["verdict"],
            "time_ms": res["time_ms"],
            "memory_kb": res["memory_kb"],
            "output": res["stdout"][:16384],
            "stderr": res["stderr"][:4096],
        }
    finally:
        shutil.rmtree(workdir, ignore_errors=True)
