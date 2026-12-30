/*
 * Browser-Side Local WebAssembly Judge Engine (C++17 Clang-Wasm + Python 3 Pyodide)
 * - Silently preloads & caches problem testcases in IndexedDB upon opening any problem.
 * - Executes self-test (自测) 100% locally with zero backend requests.
 * - Executes multi-testcase formal judge (正式评测) 100% locally with per-case TLE worker termination,
 *   capturing input / actual stdout / expected output for teacher audit on the backend.
 */

(function () {
  const WORKER_VER = "20261230a";
  const IDB_NAME = "liteoj_testdata_cache_v1";
  const IDB_STORE = "problem_testcases";

  /* ---------------- 1. IndexedDB + Memory Testdata Silent Preloader ---------------- */
  const memTestdataCache = new Map();
  const inflightPreloads = new Map();

  function openTestdataDb() {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") {
        resolve(null);
        return;
      }
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: "problem_id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    });
  }

  async function idbGetTestdata(problemId) {
    const db = await openTestdataDb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, "readonly");
        const req = tx.objectStore(IDB_STORE).get(problemId);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch (_) {
        resolve(null);
      }
    });
  }

  async function idbPutTestdata(record) {
    const db = await openTestdataDb();
    if (!db) return;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch (_) {
        resolve();
      }
    });
  }

  let onStatusChangeCb = null;
  let onTestdataStatusCb = null;

  function emitEngineStatus(stateObj) {
    if (typeof onStatusChangeCb === "function") {
      onStatusChangeCb(stateObj);
    }
  }

  function emitTestdataStatus(problemId, stateObj) {
    if (typeof onTestdataStatusCb === "function") {
      onTestdataStatusCb(problemId, stateObj);
    }
  }

  async function preloadProblemData(problemId) {
    if (!problemId) return null;
    if (memTestdataCache.has(problemId)) {
      const cached = memTestdataCache.get(problemId);
      emitTestdataStatus(problemId, {
        ready: true,
        count: (cached.testcases || []).length,
        text: `本地测试点已就绪 (${(cached.testcases || []).length} 组)`,
      });
      return cached;
    }
    if (inflightPreloads.has(problemId)) {
      return inflightPreloads.get(problemId);
    }

    const promise = (async () => {
      emitTestdataStatus(problemId, {
        ready: false,
        count: 0,
        text: "正在静默下载本题测试点...",
      });
      const localRec = await idbGetTestdata(problemId);
      const haveSha = localRec && localRec.sha256 ? localRec.sha256 : "";
      const url = `/api/problems/${encodeURIComponent(problemId)}/testcases${
        haveSha ? `?have_sha256=${encodeURIComponent(haveSha)}` : ""
      }`;

      try {
        const resp = await fetch(url);
        if (!resp.ok) {
          throw new Error(`测试点下载失败 (${resp.status})`);
        }
        const data = await resp.json();
        let finalRecord;
        if (data.not_modified && localRec && Array.isArray(localRec.testcases)) {
          finalRecord = {
            problem_id: problemId,
            sha256: data.sha256,
            time_limit_ms: data.time_limit_ms || localRec.time_limit_ms || 1000,
            memory_limit_mb: data.memory_limit_mb || localRec.memory_limit_mb || 128,
            testcases: localRec.testcases,
          };
        } else {
          finalRecord = {
            problem_id: problemId,
            sha256: data.sha256 || "",
            time_limit_ms: data.time_limit_ms || 1000,
            memory_limit_mb: data.memory_limit_mb || 128,
            testcases: data.testcases || [],
          };
          await idbPutTestdata(finalRecord);
        }
        memTestdataCache.set(problemId, finalRecord);
        emitTestdataStatus(problemId, {
          ready: true,
          count: finalRecord.testcases.length,
          text: `本地测试点已就绪 (${finalRecord.testcases.length} 组)`,
        });
        return finalRecord;
      } catch (err) {
        if (localRec && Array.isArray(localRec.testcases) && localRec.testcases.length) {
          memTestdataCache.set(problemId, localRec);
          emitTestdataStatus(problemId, {
            ready: true,
            count: localRec.testcases.length,
            text: `已使用离线缓存测试点 (${localRec.testcases.length} 组)`,
          });
          return localRec;
        }
        emitTestdataStatus(problemId, {
          ready: false,
          count: 0,
          text: `测试点待重试 (${err.message})`,
        });
        throw err;
      } finally {
        inflightPreloads.delete(problemId);
      }
    })();

    inflightPreloads.set(problemId, promise);
    return promise;
  }

  /* ---------------- 2. Persistent C++17 & Python 3 Wasm Workers ---------------- */
  let cppWorker = null;
  let pyWorker = null;
  let reqSeq = 1;
  const cppPending = new Map();
  const pyPending = new Map();

  function getCppWorker() {
    if (cppWorker) return cppWorker;
    cppWorker = new Worker(`/wasm_cpp_worker.js?v=${WORKER_VER}`);
    cppWorker.onmessage = (ev) => {
      const m = ev.data || {};
      if (m.type === "status") {
        emitEngineStatus({ ready: m.phase === "ready", text: m.text });
        return;
      }
      const entry = cppPending.get(m.reqId);
      if (!entry) return;
      cppPending.delete(m.reqId);
      if (m.type === "error") entry.reject(new Error(m.error));
      else entry.resolve(m);
    };
    cppWorker.onerror = (err) => {
      for (const [, entry] of cppPending) {
        entry.reject(new Error(err.message || "C++17 Wasm Worker 崩溃"));
      }
      cppPending.clear();
      cppWorker = null;
    };
    return cppWorker;
  }

  function callCppWorker(payload) {
    const w = getCppWorker();
    const reqId = reqSeq++;
    return new Promise((resolve, reject) => {
      cppPending.set(reqId, { resolve, reject });
      w.postMessage(Object.assign({}, payload, { reqId }));
    });
  }

  function getPyWorker() {
    if (pyWorker) return pyWorker;
    pyWorker = new Worker(`/wasm_py_worker.js?v=${WORKER_VER}`);
    pyWorker.onmessage = (ev) => {
      const m = ev.data || {};
      if (m.type === "status") {
        emitEngineStatus({ ready: m.phase === "ready", text: m.text });
        return;
      }
      const entry = pyPending.get(m.reqId);
      if (!entry) return;
      pyPending.delete(m.reqId);
      if (m.type === "error") entry.reject(new Error(m.error));
      else entry.resolve(m);
    };
    pyWorker.onerror = (err) => {
      for (const [, entry] of pyPending) {
        entry.reject(new Error(err.message || "Python 3 Wasm Worker 崩溃"));
      }
      pyPending.clear();
      pyWorker = null;
    };
    return pyWorker;
  }

  function killAndResetPyWorker() {
    if (pyWorker) {
      try {
        pyWorker.terminate();
      } catch (_) {}
      pyWorker = null;
    }
    pyPending.clear();
  }

  function callPyWorker(payload, timeoutMs = 0) {
    const w = getPyWorker();
    const reqId = reqSeq++;
    return new Promise((resolve, reject) => {
      let timer = null;
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          pyPending.delete(reqId);
          killAndResetPyWorker();
          // Silently re-warm Pyodide from local CacheStorage in background
          setTimeout(() => warmCompiler("python3"), 80);
          resolve({ timedOut: true });
        }, timeoutMs);
      }
      pyPending.set(reqId, {
        resolve: (val) => {
          if (timer) clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          if (timer) clearTimeout(timer);
          reject(err);
        },
      });
      w.postMessage(Object.assign({}, payload, { reqId }));
    });
  }

  function warmCompiler(lang = "cpp17") {
    if (lang === "python3") {
      callPyWorker({ type: "warmup" }).catch(() => {});
    } else {
      callCppWorker({ type: "warmup" }).catch(() => {});
    }
  }

  /* ---------------- 3. Terminable Lightweight WASI Preview1 Runner Worker ---------------- */
  const WASI_EXEC_WORKER_SOURCE = `
    let compiledModule = null;

    class WasiExit extends Error {
      constructor(code) { super("exit"); this.code = code; }
    }

    async function executeWasi(stdinStr, memLimitMb) {
      const enc = new TextEncoder();
      const dec = new TextDecoder("utf-8", { fatal: false });
      const stdinBytes = enc.encode(stdinStr || "");
      let stdinOffset = 0;
      const outChunks = [];
      const errChunks = [];
      let totalOutBytes = 0;
      const MAX_OUT = 2 * 1024 * 1024;
      const memLimitBytes = (memLimitMb + 32) * 1024 * 1024;
      let mem = null;
      let exitCode = 0;

      const view = () => new DataView(mem.buffer);
      const u8 = () => new Uint8Array(mem.buffer);
      const checkMem = () => {
        if (mem && mem.buffer.byteLength > memLimitBytes) {
          const e = new Error("MLE");
          e.isMle = true;
          throw e;
        }
      };

      const wasi = {
        args_sizes_get(argcPtr, argvBufSizePtr) {
          view().setUint32(argcPtr, 1, true);
          view().setUint32(argvBufSizePtr, 5, true);
          return 0;
        },
        args_get(argvPtr, argvBufPtr) {
          view().setUint32(argvPtr, argvBufPtr, true);
          u8().set([109, 97, 105, 110, 0], argvBufPtr);
          return 0;
        },
        environ_sizes_get(cPtr, bPtr) {
          view().setUint32(cPtr, 0, true);
          view().setUint32(bPtr, 0, true);
          return 0;
        },
        environ_get() { return 0; },
        clock_time_get(_id, _prec, timePtr) {
          const ns = BigInt(Math.round(performance.now() * 1e6));
          view().setBigUint64(timePtr, ns, true);
          return 0;
        },
        fd_fdstat_get(fd, bufPtr) {
          if (fd > 2) return 8;
          u8().fill(0, bufPtr, bufPtr + 24);
          view().setUint8(bufPtr, 4);
          return 0;
        },
        fd_fdstat_set_flags() { return 0; },
        fd_prestat_get() { return 8; },
        fd_prestat_dir_name() { return 8; },
        path_open() { return 44; },
        fd_close() { return 0; },
        fd_seek() { return 70; },
        fd_read(fd, iovsPtr, iovsLen, nreadPtr) {
          checkMem();
          if (fd !== 0) return 8;
          let total = 0;
          const dv = view();
          const memU8 = u8();
          for (let i = 0; i < iovsLen; i++) {
            const ptr = dv.getUint32(iovsPtr + i * 8, true);
            const len = dv.getUint32(iovsPtr + i * 8 + 4, true);
            const rem = stdinBytes.length - stdinOffset;
            if (rem <= 0) break;
            const n = Math.min(len, rem);
            memU8.set(stdinBytes.subarray(stdinOffset, stdinOffset + n), ptr);
            stdinOffset += n;
            total += n;
            if (n < len) break;
          }
          dv.setUint32(nreadPtr, total, true);
          return 0;
        },
        fd_write(fd, iovsPtr, iovsLen, nwrittenPtr) {
          checkMem();
          if (fd !== 1 && fd !== 2) return 8;
          let total = 0;
          const dv = view();
          const memU8 = u8();
          for (let i = 0; i < iovsLen; i++) {
            const ptr = dv.getUint32(iovsPtr + i * 8, true);
            const len = dv.getUint32(iovsPtr + i * 8 + 4, true);
            if (len > 0) {
              if (totalOutBytes + len > MAX_OUT) {
                const e = new Error("OLE");
                e.isOle = true;
                throw e;
              }
              const copy = memU8.slice(ptr, ptr + len);
              (fd === 1 ? outChunks : errChunks).push(copy);
              totalOutBytes += len;
              total += len;
            }
          }
          dv.setUint32(nwrittenPtr, total, true);
          return 0;
        },
        random_get(bufPtr, bufLen) {
          const s = u8().subarray(bufPtr, bufPtr + bufLen);
          for (let i = 0; i < s.length; i++) s[i] = (Math.random() * 256) | 0;
          return 0;
        },
        sched_yield() { return 0; },
        poll_oneoff() { return 52; },
        proc_exit(code) { throw new WasiExit(code); }
      };

      const t0 = performance.now();
      const inst = await WebAssembly.instantiate(compiledModule, { wasi_snapshot_preview1: wasi });
      mem = inst.exports.memory;
      let status = "OK";
      let errMsg = "";
      try {
        inst.exports._start();
        checkMem();
      } catch (e) {
        if (e instanceof WasiExit) {
          exitCode = e.code;
          if (exitCode !== 0) status = "RE";
        } else if (e && e.isMle) {
          status = "MLE";
        } else if (e && e.isOle) {
          status = "OLE";
        } else {
          try { checkMem(); } catch (me) { if (me && me.isMle) status = "MLE"; }
          if (status !== "MLE") {
            status = "RE";
            errMsg = String((e && e.message) || e);
          }
        }
      }
      const timeMs = Math.max(1, Math.round(performance.now() - t0));
      const rawKb = mem ? Math.round(mem.buffer.byteLength / 1024) : 1024;
      const memoryKb = Math.max(256, rawKb - 8192);
      if (status === "OK" && memoryKb > memLimitMb * 1024) {
        status = "MLE";
      }
      const concat = (arr) => {
        const len = arr.reduce((s, c) => s + c.length, 0);
        const res = new Uint8Array(len);
        let o = 0;
        for (const c of arr) { res.set(c, o); o += c.length; }
        return dec.decode(res);
      };
      return {
        status,
        time_ms: timeMs,
        memory_kb: memoryKb,
        stdout: concat(outChunks),
        stderr: (concat(errChunks) + (errMsg ? "\\n" + errMsg : "")).trim(),
      };
    }

    self.onmessage = async (ev) => {
      const m = ev.data || {};
      try {
        if (m.type === "load_wasm") {
          compiledModule = await WebAssembly.compile(m.wasmBytes);
          self.postMessage({ type: "loaded", ok: true });
          return;
        }
        if (m.type === "run_case") {
          const res = await executeWasi(m.stdin || "", m.memLimitMb || 128);
          self.postMessage({ type: "case_done", result: res });
        }
      } catch (err) {
        self.postMessage({ type: "exec_error", error: String((err && err.message) || err) });
      }
    };
  `;

  function createWasiRunnerSession(wasmBytes) {
    const blob = new Blob([WASI_EXEC_WORKER_SOURCE], { type: "application/javascript" });
    const url = URL.createObjectURL(blob);
    let worker = null;

    async function boot() {
      worker = new Worker(url);
      await new Promise((resolve, reject) => {
        worker.onmessage = (ev) => {
          if (ev.data && ev.data.type === "loaded") resolve();
          else reject(new Error((ev.data && ev.data.error) || "Wasm 模块装载失败"));
        };
        worker.onerror = (e) => reject(new Error(e.message || "WASI Runner 启动失败"));
        // Pass copy so we can respawn worker if an earlier testcase hits infinite-loop TLE
        worker.postMessage({ type: "load_wasm", wasmBytes: wasmBytes.slice(0) });
      });
    }

    async function runOneCase(stdinStr, timeLimitMs, memLimitMb) {
      if (!worker) await boot();
      // Give generous wall-clock headroom for low-power student laptops while killing real infinite loops
      const hardWallMs = Math.max(2200, Math.round(timeLimitMs * 2.4));
      return new Promise((resolve) => {
        let finished = false;
        const timer = setTimeout(() => {
          if (finished) return;
          finished = true;
          try {
            worker.terminate();
          } catch (_) {}
          worker = null;
          resolve({
            status: "TLE",
            time_ms: timeLimitMs,
            memory_kb: 1024,
            stdout: "",
            stderr: `运行超时 (> ${timeLimitMs} ms)`,
          });
        }, hardWallMs);

        worker.onmessage = (ev) => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          const d = ev.data || {};
          if (d.type === "case_done") {
            const r = d.result;
            if (r.status === "OK" && r.time_ms > timeLimitMs) {
              r.status = "TLE";
            }
            resolve(r);
          } else {
            resolve({
              status: "RE",
              time_ms: 1,
              memory_kb: 512,
              stdout: "",
              stderr: d.error || "WASI 运行异常",
            });
          }
        };

        worker.onerror = (err) => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          try {
            worker.terminate();
          } catch (_) {}
          worker = null;
          resolve({
            status: "RE",
            time_ms: 1,
            memory_kb: 512,
            stdout: "",
            stderr: err.message || "WASI 运行时崩溃",
          });
        };

        worker.postMessage({
          type: "run_case",
          stdin: stdinStr,
          memLimitMb,
        });
      });
    }

    function dispose() {
      if (worker) {
        try {
          worker.terminate();
        } catch (_) {}
        worker = null;
      }
      URL.revokeObjectURL(url);
    }

    return { runOneCase, dispose };
  }

  /* ---------------- 4. Standard OI Output Normalization ---------------- */
  function normalizeOjOutput(text) {
    const lines = String(text || "")
      .replace(/\r\n/g, "\n")
      .replace(/\r/g, "\n")
      .split("\n")
      .map((l) => l.replace(/\s+$/g, ""));
    while (lines.length && lines[lines.length - 1] === "") {
      lines.pop();
    }
    return lines.join("\n");
  }

  /* ---------------- 5. Public API: Local Self-Test & Local Formal Judge ---------------- */
  async function runCustom(lang, code, customInput, timeLimitMs = 2500, memLimitMb = 256) {
    if (lang === "python3") {
      const syn = await callPyWorker({ type: "syntax_check", code });
      if (!syn.ok) {
        return {
          status: "CE",
          time_ms: 0,
          memory_kb: 0,
          output: "",
          stderr: syn.compile_msg || "SyntaxError",
        };
      }
      const wallMs = Math.max(3000, Math.round(timeLimitMs * 2.5));
      const res = await callPyWorker({ type: "run_case", code, stdin: customInput || "" }, wallMs);
      if (res.timedOut) {
        return {
          status: "TLE",
          time_ms: timeLimitMs,
          memory_kb: 4096,
          output: "",
          stderr: `运行超时 (> ${timeLimitMs} ms，已本地终止死循环)`,
        };
      }
      const r = res.result;
      return {
        status: r.status === "OK" && r.time_ms > timeLimitMs ? "TLE" : r.status,
        time_ms: r.time_ms,
        memory_kb: r.memory_kb,
        output: r.stdout || "",
        stderr: r.stderr || "",
      };
    }

    // C++17 via Clang-Wasm + Terminable WASI Runner
    const comp = await callCppWorker({ type: "compile", code });
    if (!comp.ok) {
      return {
        status: "CE",
        time_ms: 0,
        memory_kb: 0,
        output: "",
        stderr: comp.compile_msg || "C++17 编译失败",
      };
    }
    const wasmBytes = new Uint8Array(comp.wasmBuffer);
    const session = createWasiRunnerSession(wasmBytes);
    try {
      const r = await session.runOneCase(customInput || "", timeLimitMs, memLimitMb);
      return {
        status: r.status,
        time_ms: r.time_ms,
        memory_kb: r.memory_kb,
        output: r.stdout || "",
        stderr: r.stderr || "",
      };
    } finally {
      session.dispose();
    }
  }

  async function judgeProblem(problem, lang, code, onProgress) {
    const notify = (info) => {
      if (typeof onProgress === "function") onProgress(info);
    };

    notify({ phase: "testdata", text: "正在读取本地预载测试点..." });
    const td = await preloadProblemData(problem.id);
    const testcases = (td && td.testcases) || [];
    if (!testcases.length) {
      throw new Error("本题暂无可用测试点数据");
    }

    const timeLimitMs = Number(problem.time_limit_ms || td.time_limit_ms || 1000);
    const memLimitMb = Number(problem.memory_limit_mb || td.memory_limit_mb || 128);

    notify({
      phase: "compiling",
      text: lang === "cpp17" ? "正在浏览器本地 Wasm 编译 C++17 代码..." : "正在本地校验 Python 3 语法...",
    });

    let wasiSession = null;
    if (lang === "python3") {
      const syn = await callPyWorker({ type: "syntax_check", code });
      if (!syn.ok) {
        return {
          status: "CE",
          score: 0,
          time_ms: 0,
          memory_kb: 0,
          compile_msg: syn.compile_msg || "SyntaxError",
          details: [],
        };
      }
    } else {
      const comp = await callCppWorker({ type: "compile", code });
      if (!comp.ok) {
        return {
          status: "CE",
          score: 0,
          time_ms: 0,
          memory_kb: 0,
          compile_msg: comp.compile_msg || "Compilation Error",
          details: [],
        };
      }
      wasiSession = createWasiRunnerSession(new Uint8Array(comp.wasmBuffer));
    }

    const details = [];
    let passed = 0;
    let maxTimeMs = 0;
    let maxMemKb = 0;
    let firstFailStatus = null;
    let consecutiveTle = 0;

    try {
      for (let i = 0; i < testcases.length; i++) {
        const tc = testcases[i];
        const caseNo = i + 1;
        notify({
          phase: "running",
          current: caseNo,
          total: testcases.length,
          details: details.slice(),
          text: `正在本地评测测试点 #${caseNo} / ${testcases.length}...`,
        });

        if (consecutiveTle >= 2) {
          if (!firstFailStatus) firstFailStatus = "TLE";
          details.push({
            case: caseNo,
            status: "TLE",
            time_ms: timeLimitMs,
            memory_kb: maxMemKb || 1024,
            input: tc.in || "",
            actual: "[前序测试点连续超时，已自动跳过]",
            expected: tc.out || "",
            stderr: "Time Limit Exceeded",
          });
          continue;
        }

        let r;
        if (lang === "python3") {
          const wallMs = Math.max(3000, Math.round(timeLimitMs * 2.5));
          const pyRes = await callPyWorker({ type: "run_case", code, stdin: tc.in || "" }, wallMs);
          if (pyRes.timedOut) {
            r = {
              status: "TLE",
              time_ms: timeLimitMs,
              memory_kb: 4096,
              stdout: "",
              stderr: `运行超时 (> ${timeLimitMs} ms)`,
            };
          } else {
            r = pyRes.result;
            if (r.status === "OK" && r.time_ms > timeLimitMs) {
              r.status = "TLE";
            }
          }
        } else {
          r = await wasiSession.runOneCase(tc.in || "", timeLimitMs, memLimitMb);
        }

        maxTimeMs = Math.max(maxTimeMs, r.time_ms || 0);
        maxMemKb = Math.max(maxMemKb, r.memory_kb || 0);

        let caseStatus;
        if (r.status === "OK") {
          consecutiveTle = 0;
          if (normalizeOjOutput(r.stdout) === normalizeOjOutput(tc.out)) {
            caseStatus = "AC";
            passed += 1;
          } else {
            caseStatus = "WA";
          }
        } else {
          caseStatus = r.status;
          if (caseStatus === "TLE") consecutiveTle += 1;
          else consecutiveTle = 0;
        }

        if (caseStatus !== "AC" && !firstFailStatus) {
          firstFailStatus = caseStatus;
        }

        details.push({
          case: caseNo,
          status: caseStatus,
          time_ms: r.time_ms || 0,
          memory_kb: r.memory_kb || 0,
          input: tc.in || "",
          actual: r.stdout || "",
          expected: tc.out || "",
          stderr: r.stderr || "",
        });
      }
    } finally {
      if (wasiSession) wasiSession.dispose();
    }

    const total = testcases.length;
    const score = passed === total ? 100 : Math.round((passed * 100) / total);
    const overallStatus = passed === total ? "AC" : firstFailStatus || "WA";

    return {
      status: overallStatus,
      score,
      time_ms: maxTimeMs,
      memory_kb: maxMemKb,
      compile_msg: "",
      details,
    };
  }

  window.WasmJudge = {
    onEngineStatus(fn) {
      onStatusChangeCb = fn;
    },
    onTestdataStatus(fn) {
      onTestdataStatusCb = fn;
    },
    preloadProblemData,
    warmCompiler,
    runCustom,
    judgeProblem,
  };
})();
