"""Isolated single-threaded process runner using setrlimit + /proc stat + os.wait4 for exact child CPU time & RSS."""

import json
import os
import resource
import signal
import sys
import time

CLK_TCK = os.sysconf("SC_CLK_TCK") if hasattr(os, "sysconf") else 100


def _read_proc_cpu_ms(pid: int) -> int:
    try:
        with open(f"/proc/{pid}/stat", "r", encoding="ascii") as f:
            raw = f.read()
        rparen = raw.rfind(")")
        if rparen == -1:
            return 0
        fields = raw[rparen + 2 :].split()
        # fields[11] = utime, fields[12] = stime (after comm and state)
        ticks = int(fields[11]) + int(fields[12])
        return int((ticks * 1000) / CLK_TCK)
    except Exception:
        return 0


def main() -> None:
    cfg = json.loads(sys.argv[1])
    cmd = cfg["cmd"]
    cwd = cfg["cwd"]
    stdin_path = cfg["stdin_path"]
    stdout_path = cfg["stdout_path"]
    stderr_path = cfg["stderr_path"]
    metrics_path = cfg["metrics_path"]
    time_limit_ms = int(cfg["time_limit_ms"])
    cpu_limit_sec = int(cfg["cpu_limit_sec"])
    wall_limit_sec = float(cfg["wall_limit_sec"])
    as_limit_bytes = int(cfg["as_limit_bytes"])
    fsize_limit_bytes = int(cfg["fsize_limit_bytes"])
    nproc_limit = int(cfg.get("nproc_limit", 16))

    t0 = time.monotonic()
    pid = os.fork()
    if pid == 0:
        try:
            os.chdir(cwd)
            fd_in = os.open(stdin_path, os.O_RDONLY)
            fd_out = os.open(stdout_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            fd_err = os.open(stderr_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            os.dup2(fd_in, 0)
            os.dup2(fd_out, 1)
            os.dup2(fd_err, 2)
            for fd in (fd_in, fd_out, fd_err):
                if fd > 2:
                    os.close(fd)

            try:
                os.closerange(3, 256)
            except Exception:
                pass

            if os.geteuid() == 0:
                try:
                    os.setgroups([])
                    os.setgid(65534)
                    os.setuid(65534)
                except PermissionError:
                    pass

            resource.setrlimit(resource.RLIMIT_CPU, (cpu_limit_sec, cpu_limit_sec + 1))
            resource.setrlimit(resource.RLIMIT_AS, (as_limit_bytes, as_limit_bytes))
            resource.setrlimit(resource.RLIMIT_FSIZE, (fsize_limit_bytes, fsize_limit_bytes))
            resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
            try:
                resource.setrlimit(resource.RLIMIT_NOFILE, (32, 32))
            except Exception:
                pass
            if os.geteuid() == 65534:
                try:
                    resource.setrlimit(resource.RLIMIT_NPROC, (nproc_limit, nproc_limit))
                except Exception:
                    pass

            clean_env = {
                "PATH": "/usr/local/bin:/usr/bin:/bin",
                "LANG": "C.UTF-8",
                "HOME": cwd,
                "PYTHONIOENCODING": "utf-8",
            }
            os.execvpe(cmd[0], cmd, clean_env)
        except Exception as exc:
            os.write(2, f"sandbox exec error: {exc}\n".encode("utf-8"))
            os._exit(127)

    timed_out = False
    status = 0
    rusage = None
    deadline = t0 + wall_limit_sec
    cpu_kill_ms = time_limit_ms + 60
    while True:
        wpid, st, ru = os.wait4(pid, os.WNOHANG)
        if wpid == pid:
            status = st
            rusage = ru
            break
        if time.monotonic() >= deadline or _read_proc_cpu_ms(pid) > cpu_kill_ms:
            timed_out = True
            try:
                os.kill(pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            _, status, rusage = os.wait4(pid, 0)
            break
        time.sleep(0.015)

    wall_ms = int((time.monotonic() - t0) * 1000)
    cpu_ms = int(((rusage.ru_utime + rusage.ru_stime) if rusage else 0.0) * 1000)
    rss_kb = int(rusage.ru_maxrss) if rusage else 0

    if os.WIFSIGNALED(status):
        sig = os.WTERMSIG(status)
        exit_code = -sig
    elif os.WIFEXITED(status):
        sig = 0
        exit_code = os.WEXITSTATUS(status)
    else:
        sig = 0
        exit_code = -1

    with open(metrics_path, "w", encoding="utf-8") as mf:
        json.dump(
            {
                "cpu_ms": cpu_ms,
                "wall_ms": wall_ms,
                "rss_kb": rss_kb,
                "exit_code": exit_code,
                "signal": sig,
                "wall_timed_out": timed_out,
            },
            mf,
        )


if __name__ == "__main__":
    main()
