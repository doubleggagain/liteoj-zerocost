/* Persistent Browser WebAssembly Python 3 Worker (Pyodide v0.26.4 + CacheStorage) */

const PYODIDE_BASE = "https://cdn.jsdelivr.net/pyodide/v0.26.4/full/";
const PY_CACHE_NAME = "liteoj-pyodide-wasm-v1";

const origFetch = self.fetch.bind(self);
self.fetch = async function cachedFetch(input, init) {
  const url = typeof input === "string" ? input : (input && input.url) || "";
  if (
    typeof self.caches !== "undefined" &&
    url.startsWith("https://cdn.jsdelivr.net/pyodide/") &&
    (!init || !init.method || init.method === "GET")
  ) {
    try {
      const cache = await self.caches.open(PY_CACHE_NAME);
      const hit = await cache.match(url);
      if (hit) return hit.clone();
      const resp = await origFetch(input, init);
      if (resp && resp.ok && resp.status === 200) {
        cache.put(url, resp.clone()).catch(() => {});
      }
      return resp;
    } catch (_) {
      return origFetch(input, init);
    }
  }
  return origFetch(input, init);
};

let pyodideReadyPromise = null;
let pyodideInstance = null;

const PYTHON_BOOTSTRAP = `
import builtins
import io
import sys
import time
import traceback

def _liteoj_syntax_check(code_str: str):
    try:
        compile(code_str, "solution.py", "exec")
        return {"ok": True, "msg": ""}
    except SyntaxError as exc:
        return {"ok": False, "msg": "".join(traceback.format_exception_only(type(exc), exc))}
    except BaseException as exc:
        return {"ok": False, "msg": str(exc)}

def _liteoj_exec_case(code_str: str, stdin_str: str):
    compiled = compile(code_str, "solution.py", "exec")
    old_in, old_out, old_err, old_argv = sys.stdin, sys.stdout, sys.stderr, sys.argv
    raw_in = io.BytesIO((stdin_str or "").encode("utf-8"))
    raw_out = io.BytesIO()
    raw_err = io.BytesIO()
    in_wrap = io.TextIOWrapper(raw_in, encoding="utf-8")
    out_wrap = io.TextIOWrapper(raw_out, encoding="utf-8", write_through=True)
    err_wrap = io.TextIOWrapper(raw_err, encoding="utf-8", write_through=True)
    sys.stdin, sys.stdout, sys.stderr = in_wrap, out_wrap, err_wrap
    sys.argv = ["solution.py"]
    status = "OK"
    t0 = time.perf_counter()
    try:
        ns = {"__name__": "__main__", "__builtins__": builtins}
        exec(compiled, ns, ns)
    except SystemExit as exc:
        if exc.code not in (None, 0):
            status = "RE"
            err_wrap.write(f"\\nSystemExit: {exc.code}")
    except MemoryError:
        status = "MLE"
        err_wrap.write("\\nMemoryError")
    except BaseException:
        status = "RE"
        err_wrap.write(traceback.format_exc())
    finally:
        try:
            out_wrap.flush()
            err_wrap.flush()
        except BaseException:
            pass
        sys.stdin, sys.stdout, sys.stderr, sys.argv = old_in, old_out, old_err, old_argv

    elapsed_ms = max(1, int(round((time.perf_counter() - t0) * 1000)))
    out_bytes = raw_out.getvalue()
    if len(out_bytes) > 2 * 1024 * 1024:
        status = "OLE"
        out_bytes = out_bytes[:2 * 1024 * 1024]
    err_bytes = raw_err.getvalue()[:8192]
    return {
        "status": status,
        "time_ms": elapsed_ms,
        "memory_kb": 4096,
        "stdout": out_bytes.decode("utf-8", errors="replace"),
        "stderr": err_bytes.decode("utf-8", errors="replace"),
    }
`;

async function ensurePyodide() {
  if (pyodideInstance) return pyodideInstance;
  if (!pyodideReadyPromise) {
    pyodideReadyPromise = (async () => {
      self.postMessage({ type: "status", lang: "python3", phase: "loading", text: "正在加载本地 Python 3 Wasm 引擎..." });
      importScripts(PYODIDE_BASE + "pyodide.js");
      const py = await self.loadPyodide({ indexURL: PYODIDE_BASE });
      await py.runPythonAsync(PYTHON_BOOTSTRAP);
      pyodideInstance = py;
      self.postMessage({ type: "status", lang: "python3", phase: "ready", text: "本地 Python 3 Wasm 就绪" });
      return py;
    })().catch((err) => {
      pyodideReadyPromise = null;
      throw err;
    });
  }
  return pyodideReadyPromise;
}

self.onmessage = async (ev) => {
  const msg = ev.data || {};
  const reqId = msg.reqId;
  try {
    const py = await ensurePyodide();
    if (msg.type === "warmup") {
      self.postMessage({ type: "warmup_done", reqId, ok: true });
      return;
    }
    if (msg.type === "syntax_check") {
      const fn = py.globals.get("_liteoj_syntax_check");
      const proxy = fn(msg.code || "");
      const res = proxy.toJs({ dict_converter: Object.fromEntries });
      proxy.destroy();
      fn.destroy();
      self.postMessage({ type: "syntax_result", reqId, ok: Boolean(res.ok), compile_msg: res.msg || "" });
      return;
    }
    if (msg.type === "run_case") {
      const fn = py.globals.get("_liteoj_exec_case");
      const proxy = fn(msg.code || "", msg.stdin || "");
      const res = proxy.toJs({ dict_converter: Object.fromEntries });
      proxy.destroy();
      fn.destroy();
      self.postMessage({ type: "case_result", reqId, result: res });
      return;
    }
  } catch (err) {
    self.postMessage({
      type: "error",
      reqId,
      error: String((err && err.message) || err || "Python Wasm 执行异常"),
    });
  }
};
